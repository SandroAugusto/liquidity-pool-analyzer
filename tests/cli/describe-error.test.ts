import { describe, expect, it } from 'vitest';

import { describeError, redactUrls } from '../../src/cli/describe-error.js';

// Fictitious credentials: none of these endpoints or tokens exists.
const TOKEN = 'tok3n-0000-fake';
const PATH_URL = `https://rpc.example.invalid/${TOKEN}`;
const QUERY_URL = `https://rpc.example.invalid/?api-key=${TOKEN}`;
const USERINFO_URL = `https://user:${TOKEN}@rpc.example.invalid/`;

describe('describeError', () => {
  it('replaces the configured endpoint by its variable name', () => {
    const error = new Error(`HTTP error (429) from ${PATH_URL}`);
    const text = describeError(error, { SOLANA_RPC_URL: PATH_URL });
    expect(text).toBe('Error: HTTP error (429) from <SOLANA_RPC_URL>');
    expect(text).not.toContain(TOKEN);
  });

  it('keeps only the origin of an endpoint that is not the configured one', () => {
    const error = new TypeError(`fetch failed: ${QUERY_URL}`);
    const text = describeError(error, {});
    expect(text).toBe('TypeError: fetch failed: https://rpc.example.invalid/…');
    expect(text).not.toContain(TOKEN);
  });

  it('drops credentials in the user info', () => {
    const text = describeError(new Error(`cannot reach ${USERINFO_URL}`), {});
    expect(text).toBe('Error: cannot reach https://rpc.example.invalid');
    expect(text).not.toContain(TOKEN);
  });

  it('redacts a path whatever characters it holds', () => {
    for (const message of [
      `cannot reach https://rpc.example.invalid/'${TOKEN}`,
      `at "https://rpc.example.invalid/v2/${TOKEN}" refused`,
      `see (https://rpc.example.invalid/x?api-key=${TOKEN})`,
    ]) {
      expect(describeError(new Error(message), {})).not.toContain(TOKEN);
    }
  });

  it('describes a value that is not an Error', () => {
    expect(describeError(`refused by ${PATH_URL}`, {})).toBe(
      'refused by https://rpc.example.invalid/…',
    );
  });

  it('leaves text without URLs unchanged and never prints the stack', () => {
    const error = new RangeError('price must be positive');
    expect(describeError(error, { SOLANA_RPC_URL: '' })).toBe('RangeError: price must be positive');
  });
});

describe('redactUrls', () => {
  it('replaces every occurrence of the configured endpoint', () => {
    expect(redactUrls(`${PATH_URL} and ${PATH_URL}`, PATH_URL)).toBe(
      '<SOLANA_RPC_URL> and <SOLANA_RPC_URL>',
    );
  });

  it('keeps a bare origin as it is', () => {
    expect(redactUrls('see https://api.mainnet-beta.solana.com for status')).toBe(
      'see https://api.mainnet-beta.solana.com for status',
    );
  });

  it('replaces a URL it cannot parse', () => {
    expect(redactUrls('bad http://[ host')).toBe('bad <url> host');
  });
});
