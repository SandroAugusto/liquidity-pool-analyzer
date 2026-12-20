/**
 * The RPC transport the reader uses (docs/design/web-ui.md, "RPC relay"): kit's
 * default transport for the current endpoint, paced so one reader stays under the
 * relay's per-IP limit, retried after a rate limit, and refreshed once when the
 * relay asks for a new session.
 */

import {
  SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR,
  createDefaultRpcTransport,
  isSolanaError,
} from '@solana/kit';
import type { RpcTransport } from '@solana/kit';

/** 4 requests a second: under the relay's 50 per 10 seconds per IP, and Helius's 10 a second. */
export const MIN_INTERVAL_MS = 250;
export const RATE_LIMIT_RETRIES = 3;

export interface PacedTransportOptions {
  /** The endpoint for the next request: a fixed URL, or the relay with a session. */
  readonly url: () => Promise<string>;
  /** Called once per request on HTTP 401, before it is sent again. */
  readonly onUnauthorized?: () => Promise<void>;
  readonly minIntervalMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
  /** Milliseconds. */
  readonly now?: () => number;
  readonly create?: (url: string) => RpcTransport;
}

function statusOf(error: unknown): number | undefined {
  return isSolanaError(error, SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR)
    ? error.context.statusCode
    : undefined;
}

const realSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

export function pacedTransport(options: PacedTransportOptions): RpcTransport {
  const {
    url,
    onUnauthorized,
    minIntervalMs = MIN_INTERVAL_MS,
    sleep = realSleep,
    now = (): number => Date.now(),
    create = (endpoint: string): RpcTransport => createDefaultRpcTransport({ url: endpoint }),
  } = options;
  const transports = new Map<string, RpcTransport>();
  let nextSlot = 0;

  const send = async <T>(request: Parameters<RpcTransport>[0]): Promise<T> => {
    let refreshed = false;
    for (let attempt = 0; ; attempt += 1) {
      const start = Math.max(now(), nextSlot);
      nextSlot = start + minIntervalMs;
      const wait = start - now();
      if (wait > 0) {
        await sleep(wait);
      }
      const endpoint = await url();
      const transport = transports.get(endpoint) ?? create(endpoint);
      transports.set(endpoint, transport);
      try {
        return await transport<T>(request);
      } catch (error) {
        const status = statusOf(error);
        if (status === 429 && attempt < RATE_LIMIT_RETRIES) {
          await sleep(1000 * 2 ** attempt);
          continue;
        }
        if (status === 401 && onUnauthorized !== undefined && !refreshed) {
          refreshed = true;
          await onUnauthorized();
          continue;
        }
        throw error;
      }
    }
  };
  return send;
}
