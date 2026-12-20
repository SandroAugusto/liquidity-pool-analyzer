import { describe, expect, it, vi } from 'vitest';

import { ALLOWED_METHODS, MAX_BODY_BYTES, onRequest, relay } from '../functions/rpc';

// Fictitious key: nothing here exists.
const ENV = { HELIUS_API_KEY: 'k3y-fake' };

function post(body: string): Request {
  return new Request('https://lp.example.invalid/rpc', { method: 'POST', body });
}

function upstreamReturning(status: number, body: unknown): ReturnType<typeof vi.fn<typeof fetch>> {
  return vi.fn<typeof fetch>(() => Promise.resolve(Response.json(body, { status })));
}

describe('relay', () => {
  it('forwards an allowed read to Helius with the key, and passes the answer through', async () => {
    const upstream = upstreamReturning(200, { jsonrpc: '2.0', id: '7', result: { value: [] } });
    const call = { jsonrpc: '2.0', id: '7', method: 'getTokenAccountsByOwner', params: ['w', {}] };
    const response = await relay(post(JSON.stringify(call)), ENV, upstream);

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ jsonrpc: '2.0', id: '7', result: { value: [] } });
    const [url, init] = upstream.mock.calls[0] ?? [];
    expect(url).toBe('https://mainnet.helius-rpc.com/?api-key=k3y-fake');
    expect(JSON.parse(init?.body as string)).toEqual(call);
  });

  it('passes an upstream error status through, such as a rate limit', async () => {
    const upstream = upstreamReturning(429, { error: 'slow down' });
    const call = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTransaction', params: ['s'] });
    expect((await relay(post(call), ENV, upstream)).status).toBe(429);
  });

  it('allows exactly the methods the reader calls', () => {
    expect([...ALLOWED_METHODS].sort()).toEqual([
      'getMultipleAccounts',
      'getSignaturesForAddress',
      'getTokenAccountsByOwner',
      'getTransaction',
    ]);
  });

  it.each([
    ['another method', JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'sendTransaction' }), 403],
    ['a method that is not a string', JSON.stringify({ jsonrpc: '2.0', id: 1, method: 3 }), 403],
    ['a batch', JSON.stringify([{ jsonrpc: '2.0', id: 1, method: 'getTransaction' }]), 400],
    ['a body that is not JSON', '{"jsonrpc":', 400],
    ['a large body', 'x'.repeat(MAX_BODY_BYTES + 1), 413],
  ])('refuses %s without calling Helius', async (_name, body, status) => {
    const upstream = upstreamReturning(200, {});
    const response = await relay(post(body), ENV, upstream);
    expect(response.status).toBe(status);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('refuses everything while the key is not set', async () => {
    const upstream = upstreamReturning(200, {});
    const call = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTransaction' });
    expect((await relay(post(call), {}, upstream)).status).toBe(503);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('answers 405 to any method but POST', () => {
    const response = onRequest();
    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('POST');
  });
});
