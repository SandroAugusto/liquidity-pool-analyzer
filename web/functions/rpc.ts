/**
 * The page's RPC relay (Cloudflare Pages Function at /rpc): forwards one JSON-RPC
 * read to Helius with the site's key, which never reaches the browser
 * (docs/design/web-ui.md, "RPC relay").
 *
 * Every read needs a session: the page solves a Turnstile challenge and sends its
 * token as the `lp_session` method; the relay checks it with Cloudflare and answers
 * a session that it signs with HMAC, valid for ten minutes from the caller's IP.
 * Reads carry the session in the `s` query parameter.
 *
 * Only the four read methods the reader uses pass, with their sizes capped;
 * anything else, a batch, a large body or another HTTP method is refused before
 * Helius is called. Nothing is stored or logged.
 */

export const UPSTREAM = 'https://mainnet.helius-rpc.com/';
export const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
export const SITE_HOSTNAME = 'lp.sandroaugusto.dev';
export const SESSION_METHOD = 'lp_session';
export const SESSION_SECONDS = 600;

/** The methods `readPositions` and `readPositionEvents` call, and no other. */
export const ALLOWED_METHODS: ReadonlySet<string> = new Set([
  'getTokenAccountsByOwner',
  'getMultipleAccounts',
  'getSignaturesForAddress',
  'getTransaction',
]);

/** RPC limits the reader stays within: a larger call is not one of its calls. */
export const MAX_ACCOUNTS = 100;
export const MAX_SIGNATURES = 1000;

/** A getMultipleAccounts call for 100 accounts is about 5 KB. */
export const MAX_BODY_BYTES = 32 * 1024;

export interface RelayEnv {
  readonly HELIUS_API_KEY?: string;
  readonly TURNSTILE_SECRET_KEY?: string;
}

export interface RelayDeps {
  readonly fetch: typeof fetch;
  /** Unix seconds. */
  readonly now: () => number;
}

const LIVE: RelayDeps = {
  fetch: (input, init) => fetch(input, init),
  now: () => Math.floor(Date.now() / 1000),
};

function refuse(status: number, message: string, id: unknown = null): Response {
  return Response.json({ jsonrpc: '2.0', id, error: { code: -32600, message } }, { status });
}

const encoder = new TextEncoder();

function toHex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function fromHex(hex: string): Uint8Array<ArrayBuffer> | null {
  if (!/^(?:[0-9a-f]{2})+$/.test(hex)) {
    return null;
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = parseInt(hex.slice(2 * i, 2 * i + 2), 16);
  }
  return bytes;
}

/** The session key: HMAC-SHA256 of a fixed label under the Turnstile secret. */
async function sessionKey(secret: string): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const derived = await crypto.subtle.sign('HMAC', base, encoder.encode('lp-session-v1'));
  return crypto.subtle.importKey('raw', derived, { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
    'verify',
  ]);
}

/** `<expiry>.<hex HMAC of expiry and IP>`: the IP is checked, never stored in it. */
export async function signSession(secret: string, ip: string, expiry: number): Promise<string> {
  const key = await sessionKey(secret);
  const mac = await crypto.subtle.sign('HMAC', key, encoder.encode(`${String(expiry)}.${ip}`));
  return `${String(expiry)}.${toHex(mac)}`;
}

export async function verifySession(
  secret: string,
  ip: string,
  session: string,
  now: number,
): Promise<boolean> {
  const [expiryText, macHex, extra] = session.split('.');
  const expiry = Number(expiryText);
  const mac = fromHex(macHex ?? '');
  if (extra !== undefined || !Number.isSafeInteger(expiry) || mac === null) {
    return false;
  }
  if (expiry <= now || expiry > now + SESSION_SECONDS) {
    return false;
  }
  const key = await sessionKey(secret);
  return crypto.subtle.verify('HMAC', key, mac, encoder.encode(`${String(expiry)}.${ip}`));
}

function paramsWithinLimits(method: string, params: unknown): boolean {
  if (!Array.isArray(params)) {
    return false;
  }
  if (method === 'getMultipleAccounts') {
    return Array.isArray(params[0]) && params[0].length <= MAX_ACCOUNTS;
  }
  if (method === 'getSignaturesForAddress') {
    const options: unknown = params[1];
    if (options === undefined) {
      return true;
    }
    if (typeof options !== 'object' || options === null) {
      return false;
    }
    const limit = (options as { limit?: unknown }).limit;
    return limit === undefined || (typeof limit === 'number' && limit <= MAX_SIGNATURES);
  }
  return true;
}

async function startSession(
  secret: string,
  ip: string,
  id: unknown,
  params: unknown,
  deps: RelayDeps,
): Promise<Response> {
  const token: unknown = Array.isArray(params) ? params[0] : undefined;
  if (typeof token !== 'string' || token === '' || token.length > 2048) {
    return refuse(400, 'A Turnstile token is required.', id);
  }
  const form = new FormData();
  form.append('secret', secret);
  form.append('response', token);
  form.append('remoteip', ip);
  const verdict = (await (await deps.fetch(SITEVERIFY, { method: 'POST', body: form })).json()) as {
    success?: unknown;
    hostname?: unknown;
  };
  if (verdict.success !== true || verdict.hostname !== SITE_HOSTNAME) {
    return refuse(403, 'The challenge was not passed.', id);
  }
  const session = await signSession(secret, ip, deps.now() + SESSION_SECONDS);
  return Response.json(
    { jsonrpc: '2.0', id, result: { session } },
    { headers: { 'cache-control': 'no-store' } },
  );
}

export async function relay(
  request: Request,
  env: RelayEnv,
  deps: RelayDeps = LIVE,
): Promise<Response> {
  const key = env.HELIUS_API_KEY;
  const secret = env.TURNSTILE_SECRET_KEY;
  if (key === undefined || key === '' || secret === undefined || secret === '') {
    return refuse(503, 'The relay is not configured.');
  }
  const text = await request.text();
  if (encoder.encode(text).length > MAX_BODY_BYTES) {
    return refuse(413, 'Request too large.');
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return refuse(400, 'Not JSON.');
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return refuse(400, 'One JSON-RPC request per call.');
  }
  const {
    id = null,
    method,
    params = [],
  } = body as {
    id?: unknown;
    method?: unknown;
    params?: unknown;
  };
  const ip = request.headers.get('cf-connecting-ip') ?? '';

  if (method === SESSION_METHOD) {
    return startSession(secret, ip, id, params, deps);
  }
  if (typeof method !== 'string' || !ALLOWED_METHODS.has(method)) {
    return refuse(403, 'Method not allowed by this relay.', id);
  }
  const session = new URL(request.url).searchParams.get('s') ?? '';
  if (!(await verifySession(secret, ip, session, deps.now()))) {
    return refuse(401, 'A valid session is required.', id);
  }
  if (!paramsWithinLimits(method, params)) {
    return refuse(400, 'Parameters outside what this relay serves.', id);
  }
  const upstream = await deps.fetch(`${UPSTREAM}?api-key=${encodeURIComponent(key)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  });
  return new Response(upstream.body, {
    status: upstream.status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

export const onRequestPost = ({
  request,
  env,
}: {
  request: Request;
  env: RelayEnv;
}): Promise<Response> => relay(request, env);

export const onRequest = (): Response =>
  new Response(null, { status: 405, headers: { allow: 'POST' } });
