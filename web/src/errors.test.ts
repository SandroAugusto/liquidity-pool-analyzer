import { SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR, SolanaError } from '@solana/kit';
import { describe, expect, it } from 'vitest';

import {
  AmbiguousQuoteError,
  InconsistentReadError,
  InvalidTransactionError,
  UnsupportedPositionError,
} from 'liquidity-pool-analyzer/positions';
import { EventMismatchError, UnsupportedHistoryError } from 'liquidity-pool-analyzer/report';

import { ENDPOINT_MESSAGE, FORBIDDEN_MESSAGE, messageFor } from './errors';

// Fictitious credential: nothing here exists.
const SECRET_URL = 'https://rpc.example.invalid/?api-key=tok3n-0000-fake';

describe('messageFor', () => {
  it('reports an HTTP error or no answer from the endpoint', () => {
    const http = new SolanaError(SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR, {
      headers: new Headers(),
      message: `Too Many Requests from ${SECRET_URL}`,
      statusCode: 429,
    });
    expect(messageFor(http)).toEqual({ message: ENDPOINT_MESSAGE, detail: 'HTTP 429' });
    for (const text of [
      'Failed to fetch',
      'NetworkError when attempting to fetch resource.',
      'Load failed',
      'fetch failed',
    ]) {
      expect(messageFor(new TypeError(text))).toEqual({
        message: ENDPOINT_MESSAGE,
        detail: 'no answer the browser could read',
      });
    }
  });

  it('says a 403 means the endpoint refuses this page', () => {
    const forbidden = new SolanaError(SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR, {
      headers: new Headers(),
      message: `Forbidden ${SECRET_URL}`,
      statusCode: 403,
    });
    expect(messageFor(forbidden)).toEqual({ message: FORBIDDEN_MESSAGE, detail: 'HTTP 403' });
  });

  it('does not take a TypeError from the page itself for an endpoint failure', () => {
    // A bug, not the network; its message may still carry the endpoint, so only the name shows.
    expect(
      messageFor(new TypeError(`Cannot read properties of undefined (${SECRET_URL})`)),
    ).toEqual({
      message: 'Unexpected error.',
      detail: 'TypeError',
    });
  });

  it.each([
    [
      new UnsupportedPositionError('p', 'pool has a Token-2022 mint'),
      'This position type is not supported yet.',
    ],
    [
      new AmbiguousQuoteError('a', 'b'),
      'A position is in a pair with no known quote token; not supported yet.',
    ],
    [
      new UnsupportedHistoryError('p', 'liquidity was withdrawn'),
      'Liquidity was withdrawn; not supported yet.',
    ],
    [
      new InvalidTransactionError('s', 'not returned by the RPC'),
      'The history could not be read completely, so no result is shown.',
    ],
    [
      new EventMismatchError('p', 'events are not oldest first'),
      'The position changed while it was being read. Read again.',
    ],
    [
      new InconsistentReadError('p', 3),
      'The position changed while it was being read. Read again.',
    ],
  ])('maps %s to a fixed text', (error, message) => {
    expect(messageFor(error)).toEqual({ message });
  });

  it('shows only the name of an unknown error, never its message', () => {
    const error = new RangeError(`bad value from ${SECRET_URL}`);
    const shown = messageFor(error);
    expect(shown).toEqual({ message: 'Unexpected error.', detail: 'RangeError' });
    expect(JSON.stringify(shown)).not.toContain('tok3n');
  });

  it('handles a thrown value that is not an Error', () => {
    expect(messageFor(SECRET_URL)).toEqual({ message: 'Unexpected error.', detail: 'unknown' });
  });

  it('reports a Turnstile check that could not be completed', () => {
    const error = new Error('The challenge could not be solved');
    error.name = 'ChallengeError';
    expect(messageFor(error)).toEqual({
      message: 'The anti-bot check could not be completed. Reload the page and try again.',
    });
  });
});
