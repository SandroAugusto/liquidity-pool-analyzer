import { SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR, SolanaError } from '@solana/kit';
import type { RpcTransport } from '@solana/kit';
import { describe, expect, it, vi } from 'vitest';

import { pacedTransport } from './transport';

function httpError(statusCode: number): SolanaError {
  return new SolanaError(SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR, {
    headers: new Headers(),
    message: '',
    statusCode,
  });
}

/** A transport that fails with the given statuses, then answers `ok`. */
function failingThen(statuses: number[], seen: string[], url: string): RpcTransport {
  return (() => {
    seen.push(url);
    const status = statuses.shift();
    return status === undefined ? Promise.resolve('ok') : Promise.reject(httpError(status));
  }) as unknown as RpcTransport;
}

const REQUEST = { payload: { method: 'getTransaction' } } as Parameters<RpcTransport>[0];

describe('pacedTransport', () => {
  it('spaces requests at least the minimum interval apart', async () => {
    let clock = 0;
    const sleeps: number[] = [];
    const transport = pacedTransport({
      url: () => Promise.resolve('https://rpc.example.invalid'),
      minIntervalMs: 250,
      now: () => clock,
      sleep: (ms) => {
        sleeps.push(ms);
        clock += ms;
        return Promise.resolve();
      },
      create: () => (() => Promise.resolve('ok')) as unknown as RpcTransport,
    });
    await transport(REQUEST);
    await transport(REQUEST);
    clock += 100;
    await transport(REQUEST);
    expect(sleeps).toEqual([250, 150]);
  });

  it('waits and retries after a rate limit, then gives up', async () => {
    const seen: string[] = [];
    const sleeps: number[] = [];
    const statuses = [429, 429];
    const transport = pacedTransport({
      url: () => Promise.resolve('u'),
      minIntervalMs: 0,
      sleep: (ms) => {
        sleeps.push(ms);
        return Promise.resolve();
      },
      create: (url) => failingThen(statuses, seen, url),
    });
    expect(await transport(REQUEST)).toBe('ok');
    expect(sleeps).toEqual([1000, 2000]);

    statuses.push(429, 429, 429, 429);
    await expect(transport(REQUEST)).rejects.toThrow(SolanaError);
  });

  it('starts a new session once on 401 and resends with its URL', async () => {
    const seen: string[] = [];
    let session = 'a';
    const refresh = vi.fn(() => {
      session = 'b';
      return Promise.resolve();
    });
    const statuses = [401];
    const transport = pacedTransport({
      url: () => Promise.resolve(`relay?s=${session}`),
      onUnauthorized: refresh,
      minIntervalMs: 0,
      create: (url) => failingThen(statuses, seen, url),
    });
    expect(await transport(REQUEST)).toBe('ok');
    expect(seen).toEqual(['relay?s=a', 'relay?s=b']);

    statuses.push(401, 401);
    await expect(transport(REQUEST)).rejects.toThrow(SolanaError);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('passes other errors through at once', async () => {
    const transport = pacedTransport({
      url: () => Promise.resolve('u'),
      minIntervalMs: 0,
      create: (url) => failingThen([403], [], url),
    });
    await expect(transport(REQUEST)).rejects.toThrow(SolanaError);
  });
});
