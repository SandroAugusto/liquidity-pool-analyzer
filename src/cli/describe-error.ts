/**
 * The text a command prints for an error that reached its top level.
 *
 * An RPC client's error can carry the endpoint URL, and `SOLANA_RPC_URL` may hold
 * a token in its path, query or user info (SECURITY.md). So the configured
 * endpoint is replaced by its variable name, and every other URL in the text
 * keeps only its origin.
 */

const URL_PATTERN = /\bhttps?:\/\/[^\s'"<>`]+/g;

/**
 * `name: message` for an `Error`, `String(value)` for anything else, with URLs
 * redacted. The stack is never included.
 */
export function describeError(
  error: unknown,
  env: Readonly<Record<string, string | undefined>>,
): string {
  const text = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return redactUrls(text, env.SOLANA_RPC_URL);
}

/** Replaces `configuredUrl` by its variable name and reduces other URLs to their origin. */
export function redactUrls(text: string, configuredUrl?: string): string {
  const withoutConfigured =
    configuredUrl === undefined || configuredUrl === ''
      ? text
      : text.split(configuredUrl).join('<SOLANA_RPC_URL>');
  return withoutConfigured.replace(URL_PATTERN, (match) => {
    let url: URL;
    try {
      url = new URL(match);
    } catch {
      return '<url>';
    }
    const hasMore = url.pathname !== '/' || url.search !== '' || url.hash !== '';
    return hasMore ? `${url.origin}/…` : url.origin;
  });
}
