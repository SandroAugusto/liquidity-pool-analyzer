import { isSolanaError } from '@solana/kit';
import { describe, expect, it, vi } from 'vitest';

import { relaySession } from './relay-session';

const RELAY = 'https://lp.example.invalid/rpc';

function answering(...bodies: [number, unknown][]): ReturnType<typeof vi.fn<typeof fetch>> {
  return vi.fn<typeof fetch>(() => {
    const [status, body] = bodies.shift() ?? [500, {}];
    return Promise.resolve(Response.json(body, { status }));
  });
}

describe('relaySession', () => {
  it('trades a token for a session once, and reuses it', async () => {
    const fetchFn = answering([200, { result: { session: '123.ab' } }]);
    const getToken = vi.fn(() => Promise.resolve('tok'));
    const session = relaySession({ relayUrl: RELAY, getToken, fetch: fetchFn });

    expect(await session.url()).toBe(`${RELAY}?s=123.ab`);
    expect(await session.url()).toBe(`${RELAY}?s=123.ab`);
    expect(getToken).toHaveBeenCalledTimes(1);
    const [, init] = fetchFn.mock.calls[0] ?? [];
    expect(JSON.parse(init?.body as string)).toEqual({
      jsonrpc: '2.0',
      id: 1,
      method: 'lp_session',
      params: ['tok'],
    });
  });

  it('starts a new session on refresh', async () => {
    const fetchFn = answering(
      [200, { result: { session: 'one' } }],
      [200, { result: { session: 'two' } }],
    );
    const session = relaySession({
      relayUrl: RELAY,
      getToken: () => Promise.resolve('t'),
      fetch: fetchFn,
    });
    await session.url();
    await session.refresh();
    expect(await session.url()).toBe(`${RELAY}?s=two`);
  });

  it('reports a refused challenge as an HTTP error, and tries again on the next read', async () => {
    const fetchFn = answering([403, {}], [200, { result: { session: 'ok' } }]);
    const session = relaySession({
      relayUrl: RELAY,
      getToken: () => Promise.resolve('t'),
      fetch: fetchFn,
    });
    const error: unknown = await session.url().catch((e: unknown) => e);
    expect(isSolanaError(error) && error.context).toMatchObject({ statusCode: 403 });
    expect(await session.url()).toBe(`${RELAY}?s=ok`);
  });

  it('refuses an answer without a session', async () => {
    const session = relaySession({
      relayUrl: RELAY,
      getToken: () => Promise.resolve('t'),
      fetch: answering([200, { result: {} }]),
    });
    await expect(session.url()).rejects.toThrow('The relay answered no session');
  });
});
