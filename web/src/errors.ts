/**
 * The fixed texts the page shows for an error (docs/design/web-ui.md,
 * "Errors"). A message is never built from an error's own message, which can
 * carry the RPC endpoint URL and its API key; unknown errors show their name.
 * Errors are told apart by name, which survives a library copy bundled twice.
 */

import { SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR, isSolanaError } from '@solana/kit';

export const ENDPOINT_MESSAGE =
  'The endpoint refused or did not answer. Try again, or use your own endpoint.';

/** The public Solana endpoints answer 403 to any request they take for a browser's. */
export const FORBIDDEN_MESSAGE =
  'The endpoint refused requests from this page. Public endpoints refuse browsers; use your own, or check its allowed domains.';

/**
 * What fetch throws, by browser, when a request gets no answer it may read: the
 * endpoint is down, or the browser blocked the response (CORS). These texts
 * carry no URL; matching them keeps a TypeError from the page's own code from
 * passing for an endpoint failure.
 */
const NETWORK_FAILURES =
  /^(Failed to fetch|NetworkError when attempting to fetch resource\.|Load failed|fetch failed)$/;

export function messageFor(error: unknown): { readonly message: string; readonly detail?: string } {
  if (isSolanaError(error, SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR)) {
    // The status code is a number: safe to show, and it tells 403 from 429.
    const status = error.context.statusCode;
    return {
      message: status === 403 ? FORBIDDEN_MESSAGE : ENDPOINT_MESSAGE,
      detail: `HTTP ${String(status)}`,
    };
  }
  if (error instanceof TypeError && NETWORK_FAILURES.test(error.message)) {
    return { message: ENDPOINT_MESSAGE, detail: 'no answer the browser could read' };
  }
  const name = error instanceof Error ? error.name : '';
  switch (name) {
    case 'UnsupportedPositionError':
      return { message: 'This position type is not supported yet.' };
    case 'AmbiguousQuoteError':
      return { message: 'A position is in a pair with no known quote token; not supported yet.' };
    case 'UnsupportedHistoryError': {
      const reason = (error as { reason?: unknown }).reason;
      return {
        message:
          typeof reason === 'string' && reason !== ''
            ? `${reason.charAt(0).toUpperCase()}${reason.slice(1)}; not supported yet.`
            : 'This position’s history is not supported yet.',
      };
    }
    case 'ChallengeError':
      return {
        message: 'The anti-bot check could not be completed. Reload the page and try again.',
      };
    case 'InvalidTransactionError':
      return { message: 'The history could not be read completely, so no result is shown.' };
    case 'EventMismatchError':
    case 'InconsistentReadError':
      return { message: 'The position changed while it was being read. Read again.' };
    default:
      return { message: 'Unexpected error.', detail: name === '' ? 'unknown' : name };
  }
}
