/**
 * The page's RPC relay (Cloudflare Pages Function at /rpc): forwards one JSON-RPC
 * read to Helius with the site's key, which never reaches the browser
 * (docs/design/web-ui.md, "RPC relay"). Only the four read methods the reader
 * uses pass; anything else, a batch, a large body or another HTTP method is
 * refused before Helius is called. Nothing is stored or logged.
 */

export const UPSTREAM = 'https://mainnet.helius-rpc.com/';

/** The methods `readPositions` and `readPositionEvents` call, and no other. */
export const ALLOWED_METHODS: ReadonlySet<string> = new Set([
  'getTokenAccountsByOwner',
  'getMultipleAccounts',
  'getSignaturesForAddress',
  'getTransaction',
]);

/** A getMultipleAccounts call for 100 accounts is about 5 KB. */
export const MAX_BODY_BYTES = 32 * 1024;

export interface RelayEnv {
  readonly HELIUS_API_KEY?: string;
}

function refuse(status: number, message: string, id: unknown = null): Response {
  return Response.json({ jsonrpc: '2.0', id, error: { code: -32600, message } }, { status });
}

export async function relay(
  request: Request,
  env: RelayEnv,
  fetchFn: typeof fetch = fetch,
): Promise<Response> {
  const key = env.HELIUS_API_KEY;
  if (key === undefined || key === '') {
    return refuse(503, 'The relay is not configured.');
  }
  const text = await request.text();
  if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) {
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
  const { id, method, params } = body as { id?: unknown; method?: unknown; params?: unknown };
  if (typeof method !== 'string' || !ALLOWED_METHODS.has(method)) {
    return refuse(403, 'Method not allowed by this relay.', id ?? null);
  }
  const upstream = await fetchFn(`${UPSTREAM}?api-key=${encodeURIComponent(key)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: id ?? null, method, params: params ?? [] }),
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
