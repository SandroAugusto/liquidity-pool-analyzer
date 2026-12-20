/**
 * A relay session (docs/design/web-ui.md, "RPC relay"): a Turnstile token traded
 * at /rpc for a signed session that the relay accepts for ten minutes. The session
 * travels in the request URL, on the page's own origin only.
 */

import { SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR, SolanaError } from '@solana/kit';

export interface RelaySessionDeps {
  /** The relay's URL, `https://<site>/rpc`. */
  readonly relayUrl: string;
  readonly getToken: () => Promise<string>;
  readonly fetch?: typeof fetch;
}

export interface RelaySession {
  /** The relay URL with a valid session, starting one if needed. */
  readonly url: () => Promise<string>;
  /** Starts a new session, after the relay answered 401. */
  readonly refresh: () => Promise<void>;
}

export function relaySession(deps: RelaySessionDeps): RelaySession {
  const fetchFn: typeof fetch =
    deps.fetch ?? ((input, init): Promise<Response> => fetch(input, init));
  let current: Promise<string> | null = null;

  const start = async (): Promise<string> => {
    const token = await deps.getToken();
    const response = await fetchFn(deps.relayUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'lp_session', params: [token] }),
    });
    if (!response.ok) {
      throw new SolanaError(SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR, {
        headers: response.headers,
        message: response.statusText,
        statusCode: response.status,
      });
    }
    const body = (await response.json()) as { result?: { session?: unknown } };
    const session = body.result?.session;
    if (typeof session !== 'string' || session === '') {
      throw new TypeError('The relay answered no session');
    }
    return session;
  };

  const begin = (): Promise<string> => {
    const started = start();
    current = started;
    started.catch(() => {
      if (current === started) {
        current = null;
      }
    });
    return started;
  };

  return {
    url: async (): Promise<string> => {
      const session = await (current ?? begin());
      return `${deps.relayUrl}?s=${encodeURIComponent(session)}`;
    },
    refresh: async (): Promise<void> => {
      await begin();
    },
  };
}
