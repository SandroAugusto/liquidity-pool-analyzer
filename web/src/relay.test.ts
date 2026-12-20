import { describe, expect, it, vi } from 'vitest';

import {
  ALLOWED_METHODS,
  MAX_BODY_BYTES,
  SESSION_SECONDS,
  onRequest,
  relay,
  signSession,
  verifySession,
} from '../functions/rpc';
import type { RelayDeps } from '../functions/rpc';

// Fictitious secrets: nothing here exists.
const ENV = { HELIUS_API_KEY: 'k3y-fake', TURNSTILE_SECRET_KEY: 'turnst1le-fake' };
const IP = '203.0.113.7';
const NOW = 1_800_000_000;

type Fetch = ReturnType<typeof vi.fn<typeof fetch>>;

function deps(fetchFn: Fetch, now = NOW): RelayDeps {
  return { fetch: fetchFn, now: () => now };
}

function answering(status: number, body: unknown): Fetch {
  return vi.fn<typeof fetch>(() => Promise.resolve(Response.json(body, { status })));
}

function post(body: unknown, session?: string, ip = IP): Request {
  const url = new URL('https://lp.sandroaugusto.dev/rpc');
  if (session !== undefined) {
    url.searchParams.set('s', session);
  }
  return new Request(url, {
    method: 'POST',
    headers: { 'cf-connecting-ip': ip },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

async function validSession(ip = IP): Promise<string> {
  return signSession(ENV.TURNSTILE_SECRET_KEY, ip, NOW + SESSION_SECONDS);
}

const READ = { jsonrpc: '2.0', id: '7', method: 'getTokenAccountsByOwner', params: ['w', {}] };

describe('relay sessions', () => {
  it('trades a Turnstile token that Cloudflare accepts for a signed session', async () => {
    const fetchFn = answering(200, { success: true, hostname: 'lp.sandroaugusto.dev' });
    const response = await relay(
      post({ jsonrpc: '2.0', id: 1, method: 'lp_session', params: ['tok'] }),
      ENV,
      deps(fetchFn),
    );
    const body = (await response.json()) as { result: { session: string } };

    expect(response.status).toBe(200);
    expect(body.result.session).toBe(await validSession());
    const [url, init] = fetchFn.mock.calls[0] ?? [];
    expect(url).toBe('https://challenges.cloudflare.com/turnstile/v0/siteverify');
    const form = init?.body as FormData;
    expect([form.get('secret'), form.get('response'), form.get('remoteip')]).toEqual([
      'turnst1le-fake',
      'tok',
      IP,
    ]);
  });

  it.each([
    ['a failed challenge', { success: false, hostname: 'lp.sandroaugusto.dev' }],
    ['a token issued for another hostname', { success: true, hostname: 'evil.example' }],
  ])('refuses a session for %s', async (_name, verdict) => {
    const response = await relay(
      post({ jsonrpc: '2.0', id: 1, method: 'lp_session', params: ['tok'] }),
      ENV,
      deps(answering(200, verdict)),
    );
    expect(response.status).toBe(403);
  });

  it('refuses a session request without a token, without asking Cloudflare', async () => {
    const fetchFn = answering(200, {});
    const response = await relay(
      post({ jsonrpc: '2.0', id: 1, method: 'lp_session', params: [] }),
      ENV,
      deps(fetchFn),
    );
    expect(response.status).toBe(400);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('accepts a session only from its IP, until it expires, and only as signed', async () => {
    const secret = ENV.TURNSTILE_SECRET_KEY;
    const session = await validSession();
    expect(await verifySession(secret, IP, session, NOW)).toBe(true);
    expect(await verifySession(secret, '198.51.100.1', session, NOW)).toBe(false);
    expect(await verifySession(secret, IP, session, NOW + SESSION_SECONDS)).toBe(false);
    expect(await verifySession('another-secret', IP, session, NOW)).toBe(false);
    // An expiry pushed beyond the session length, with the signature kept.
    const [, mac] = session.split('.');
    expect(await verifySession(secret, IP, `${String(NOW + 99_999)}.${mac ?? ''}`, NOW)).toBe(
      false,
    );
    for (const forged of ['', 'x', `${String(NOW + 60)}.zz`, `${session}.extra`]) {
      expect(await verifySession(secret, IP, forged, NOW)).toBe(false);
    }
  });
});

describe('relay reads', () => {
  it('forwards an allowed read with a session to Helius, and passes the answer through', async () => {
    const fetchFn = answering(200, { jsonrpc: '2.0', id: '7', result: { value: [] } });
    const response = await relay(post(READ, await validSession()), ENV, deps(fetchFn));

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ jsonrpc: '2.0', id: '7', result: { value: [] } });
    const [url, init] = fetchFn.mock.calls[0] ?? [];
    expect(url).toBe('https://mainnet.helius-rpc.com/?api-key=k3y-fake');
    expect(JSON.parse(init?.body as string)).toEqual(READ);
  });

  it('passes an upstream error status through, such as a rate limit', async () => {
    const call = { jsonrpc: '2.0', id: 1, method: 'getTransaction', params: ['s'] };
    const response = await relay(post(call, await validSession()), ENV, deps(answering(429, {})));
    expect(response.status).toBe(429);
  });

  it('allows exactly the methods the reader calls', () => {
    expect([...ALLOWED_METHODS].sort()).toEqual([
      'getMultipleAccounts',
      'getSignaturesForAddress',
      'getTokenAccountsByOwner',
      'getTransaction',
    ]);
  });

  it('accepts the largest calls the reader makes', async () => {
    const session = await validSession();
    const accounts = Array.from({ length: 100 }, (_, i) => `a${String(i)}`);
    for (const call of [
      { jsonrpc: '2.0', id: 1, method: 'getMultipleAccounts', params: [accounts, {}] },
      { jsonrpc: '2.0', id: 1, method: 'getSignaturesForAddress', params: ['p', { limit: 1000 }] },
      { jsonrpc: '2.0', id: 1, method: 'getSignaturesForAddress', params: ['p'] },
    ]) {
      expect((await relay(post(call, session), ENV, deps(answering(200, {})))).status).toBe(200);
    }
  });

  const refusals: [string, unknown, boolean, number][] = [
    ['a read without a session', READ, false, 401],
    ['another method', { jsonrpc: '2.0', id: 1, method: 'sendTransaction', params: [] }, true, 403],
    ['a method that is not a string', { jsonrpc: '2.0', id: 1, method: 3 }, true, 403],
    ['a batch', [READ], true, 400],
    ['a body that is not JSON', '{"jsonrpc":', true, 400],
    ['a large body', 'x'.repeat(MAX_BODY_BYTES + 1), true, 413],
    [
      'more accounts than the reader asks for',
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'getMultipleAccounts',
        params: [Array.from({ length: 101 }, () => 'a')],
      },
      true,
      400,
    ],
    [
      'more signatures than the reader asks for',
      { jsonrpc: '2.0', id: 1, method: 'getSignaturesForAddress', params: ['p', { limit: 1001 }] },
      true,
      400,
    ],
    [
      'params that are not a list',
      { jsonrpc: '2.0', id: 1, method: 'getTransaction', params: {} },
      true,
      400,
    ],
  ];
  it.each(refusals)(
    'refuses %s without calling Helius',
    async (_name, body, withSession, status) => {
      const fetchFn = answering(200, {});
      const session = withSession ? await validSession() : undefined;
      const response = await relay(post(body, session), ENV, deps(fetchFn));
      expect(response.status).toBe(status);
      expect(fetchFn).not.toHaveBeenCalled();
    },
  );

  it('refuses a session used from another IP', async () => {
    const fetchFn = answering(200, {});
    const response = await relay(
      post(READ, await validSession(), '198.51.100.1'),
      ENV,
      deps(fetchFn),
    );
    expect(response.status).toBe(401);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it.each([
    ['the Helius key', { TURNSTILE_SECRET_KEY: ENV.TURNSTILE_SECRET_KEY }],
    ['the Turnstile secret', { HELIUS_API_KEY: ENV.HELIUS_API_KEY }],
  ])('refuses everything while %s is not set', async (_name, env) => {
    const fetchFn = answering(200, {});
    expect((await relay(post(READ, await validSession()), env, deps(fetchFn))).status).toBe(503);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('answers 405 to any method but POST', () => {
    const response = onRequest();
    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('POST');
  });
});
