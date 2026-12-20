/**
 * Reads every open position of a wallet and its result against holding
 * (docs/design/web-ui.md). Positions are read first, in one go; then each
 * position's history, one at a time, paced by the transport.
 *
 * An error while finding positions fails the whole read. An error while
 * reading one position's history, or computing its result, fails that
 * position only.
 */

import type { RpcTransport } from '@solana/kit';
import {
  createRpcHistoryPortFromTransport,
  createRpcPortFromTransport,
  readPositionEvents,
  readPositions,
} from 'liquidity-pool-analyzer/orca';
import type { SolanaHistoryPort, SolanaReadPort } from 'liquidity-pool-analyzer/orca';
import type { PositionEvent, PositionReading } from 'liquidity-pool-analyzer/positions';
import { resultAgainstHold } from 'liquidity-pool-analyzer/report';
import type { ResultAgainstHold } from 'liquidity-pool-analyzer/report';

import { relaySession } from './relay-session';
import { pacedTransport } from './transport';
import { turnstileToken } from './turnstile';

export type PositionOutcome =
  | { readonly reading: PositionReading; readonly result: ResultAgainstHold }
  | { readonly reading: PositionReading; readonly error: unknown };

export interface Progress {
  readonly stage: 'positions' | 'history';
  /** Positions found so far; 0 while they are being found. */
  readonly positions: number;
  /** 1-based index of the position whose history is being read. */
  readonly current: number;
  /** Transactions of the current position read, and listed so far. */
  readonly transactionsRead: number;
  readonly transactionsListed: number;
}

/** Where the reads go: the site's relay, or the reader's own endpoint. */
export type Endpoint =
  | { readonly kind: 'relay'; readonly url: string; readonly challenge: () => HTMLElement }
  | { readonly kind: 'own'; readonly url: string };

export interface ReaderDeps {
  readonly transportFor: (endpoint: Endpoint) => RpcTransport;
  readonly createPort: (transport: RpcTransport) => SolanaReadPort;
  readonly createHistoryPort: (transport: RpcTransport) => SolanaHistoryPort;
  readonly readPositions: (
    port: SolanaReadPort,
    wallet: string,
  ) => Promise<readonly PositionReading[]>;
  readonly readPositionEvents: (
    port: SolanaHistoryPort,
    reading: PositionReading,
  ) => Promise<readonly PositionEvent[]>;
}

function liveTransport(endpoint: Endpoint): RpcTransport {
  if (endpoint.kind === 'own') {
    return pacedTransport({ url: () => Promise.resolve(endpoint.url) });
  }
  const session = relaySession({
    relayUrl: endpoint.url,
    getToken: () => turnstileToken(endpoint.challenge()),
  });
  return pacedTransport({ url: session.url, onUnauthorized: session.refresh });
}

export const LIVE_DEPS: ReaderDeps = {
  transportFor: liveTransport,
  createPort: createRpcPortFromTransport,
  createHistoryPort: createRpcHistoryPortFromTransport,
  readPositions: (port, wallet) => readPositions(port, wallet),
  readPositionEvents,
};

export interface ReadOptions {
  readonly onProgress?: (progress: Progress) => void;
  readonly signal?: AbortSignal;
}

/** Thrown once the read was cancelled; nothing read before it is kept. */
export class ReadCancelledError extends Error {
  constructor() {
    super('The read was cancelled');
    this.name = 'ReadCancelledError';
  }
}

export async function readWallet(
  wallet: string,
  endpoint: Endpoint,
  options: ReadOptions = {},
  deps: ReaderDeps = LIVE_DEPS,
): Promise<readonly PositionOutcome[]> {
  const { onProgress, signal } = options;
  const checkCancelled = (): void => {
    if (signal?.aborted === true) {
      throw new ReadCancelledError();
    }
  };

  onProgress?.({
    stage: 'positions',
    positions: 0,
    current: 0,
    transactionsRead: 0,
    transactionsListed: 0,
  });
  checkCancelled();
  const transport = deps.transportFor(endpoint);
  const readings = await deps.readPositions(deps.createPort(transport), wallet);
  checkCancelled();

  const history = deps.createHistoryPort(transport);
  const outcomes: PositionOutcome[] = [];
  for (const [index, reading] of readings.entries()) {
    let listed = 0;
    let read = 0;
    const report = (): void => {
      onProgress?.({
        stage: 'history',
        positions: readings.length,
        current: index + 1,
        transactionsRead: read,
        transactionsListed: listed,
      });
    };
    report();
    // Counts what the reader asks for, so progress needs nothing from it.
    const counted: SolanaHistoryPort = {
      getSignatures: async (address, before) => {
        checkCancelled();
        const page = await history.getSignatures(address, before);
        listed += page.filter((entry) => !entry.failed).length;
        report();
        return page;
      },
      getTransaction: async (signature) => {
        checkCancelled();
        const tx = await history.getTransaction(signature);
        read += 1;
        report();
        return tx;
      },
    };
    try {
      const events = await deps.readPositionEvents(counted, reading);
      outcomes.push({ reading, result: resultAgainstHold(reading, events) });
    } catch (error) {
      if (error instanceof ReadCancelledError) {
        throw error;
      }
      outcomes.push({ reading, error });
    }
  }
  checkCancelled();
  return outcomes;
}
