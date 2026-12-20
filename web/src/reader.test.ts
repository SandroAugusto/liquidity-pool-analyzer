import type { RpcTransport } from '@solana/kit';
import { describe, expect, it } from 'vitest';

import type { SolanaHistoryPort, SolanaReadPort } from 'liquidity-pool-analyzer/orca';
import { InvalidTransactionError } from 'liquidity-pool-analyzer/positions';
import type { PositionReading } from 'liquidity-pool-analyzer/positions';

import { deposit, reading } from './fixtures';
import { ReadCancelledError, readWallet } from './reader';
import type { Endpoint, Progress, ReaderDeps } from './reader';

const port = {} as SolanaReadPort;
const OWN: Endpoint = { kind: 'own', url: 'https://rpc.example.invalid' };
const transport = (() => Promise.resolve(null)) as unknown as RpcTransport;

/** A history with `n` transactions per position, read through the counting port. */
function historyOf(n: number): SolanaHistoryPort {
  return {
    getSignatures: () =>
      Promise.resolve(
        Array.from({ length: n }, (_, i) => ({
          signature: `sig-${String(i)}`,
          slot: BigInt(i + 1),
          unixTimeSeconds: null,
          failed: false,
        })),
      ),
    getTransaction: () => Promise.resolve(null),
  };
}

function deps(
  readings: readonly PositionReading[],
  events: ReaderDeps['readPositionEvents'],
  history = historyOf(2),
): ReaderDeps {
  return {
    transportFor: () => transport,
    createPort: () => port,
    createHistoryPort: () => history,
    readPositions: () => Promise.resolve(readings),
    readPositionEvents: events,
  };
}

describe('readWallet', () => {
  it('computes each position against hold, in order', async () => {
    const a = reading('a');
    const b = reading('b', 1100);
    const outcomes = await readWallet(
      'wallet',
      OWN,
      {},
      deps([a, b], (_, r) => Promise.resolve([deposit(r)])),
    );
    // a: position (0.5, 490) + owed 2 − hold (0.5, 500) at 1000 → 990 + 2 − 1000 = −8.
    expect(outcomes.map((o) => o.reading.source.position)).toEqual(['a', 'b']);
    const first = outcomes[0];
    expect(
      first !== undefined && 'result' in first ? first.result.resultInQuote : null,
    ).toBeCloseTo(-8, 9);
  });

  it('fails one position only when its history cannot be read', async () => {
    const outcomes = await readWallet(
      'wallet',
      OWN,
      {},
      deps([reading('a'), reading('b')], (_, r) =>
        r.source.position === 'a'
          ? Promise.reject(new InvalidTransactionError('sig', 'not returned by the RPC'))
          : Promise.resolve([deposit(r)]),
      ),
    );
    expect(outcomes[0] !== undefined && 'error' in outcomes[0]).toBe(true);
    expect(outcomes[1] !== undefined && 'result' in outcomes[1]).toBe(true);
  });

  it('fails the whole read when positions cannot be found', async () => {
    const failing: ReaderDeps = {
      ...deps([], () => Promise.resolve([])),
      readPositions: () => Promise.reject(new TypeError('fetch failed')),
    };
    await expect(readWallet('wallet', OWN, {}, failing)).rejects.toThrow(TypeError);
  });

  it('reports the transactions read out of those listed', async () => {
    const seen: Progress[] = [];
    await readWallet(
      'wallet',
      OWN,
      { onProgress: (p) => seen.push(p) },
      deps([reading('a')], async (history, r) => {
        const page = await history.getSignatures(r.source.position);
        for (const entry of page) {
          await history.getTransaction(entry.signature);
        }
        return [deposit(r)];
      }),
    );
    expect(seen[0]?.stage).toBe('positions');
    expect(seen.at(-1)).toEqual({
      stage: 'history',
      positions: 1,
      current: 1,
      transactionsRead: 2,
      transactionsListed: 2,
    });
  });

  it('stops at the next request once cancelled, and keeps nothing', async () => {
    const controller = new AbortController();
    const read = readWallet(
      'wallet',
      OWN,
      { signal: controller.signal },
      deps([reading('a'), reading('b')], async (history, r) => {
        controller.abort();
        await history.getSignatures(r.source.position);
        return [deposit(r)];
      }),
    );
    await expect(read).rejects.toThrow(ReadCancelledError);
  });

  it('builds one transport for the endpoint and gives it to both ports', async () => {
    const seen: unknown[] = [];
    const base = deps([reading('a')], (_, r) => Promise.resolve([deposit(r)]));
    await readWallet(
      'wallet',
      OWN,
      {},
      {
        ...base,
        transportFor: (endpoint) => {
          seen.push(endpoint);
          return transport;
        },
        createPort: (t) => {
          seen.push(t === transport ? 'port' : 'other');
          return port;
        },
        createHistoryPort: (t) => {
          seen.push(t === transport ? 'history' : 'other');
          return historyOf(1);
        },
      },
    );
    expect(seen).toEqual([OWN, 'port', 'history']);
  });
});
