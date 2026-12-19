/**
 * Is a position beating holding the tokens it was funded with?
 *
 * Specification: docs/design/web-ui.md, "Result against hold" (ADR-0009). The
 * events are a position's collections and liquidity changes as read from chain
 * (ADR-0008), oldest first. Walking them per token:
 *
 * - `collect` of `a`: `collected += a`, `available += a`;
 * - `increaseLiquidity` of `a`: `reinvested = min(a, available)`,
 *   `available −= reinvested`, `hold += a − reinvested`;
 * - `decreaseLiquidity`: refused (UnsupportedHistoryError).
 *
 * Tokens put back up to what was collected and not yet reinvested are
 * reinvested fees; only the excess is new capital and enters the hold baseline
 * (JOURNAL.md, 2026-12-06 night). The split is token by token, not by value.
 *
 * Every value is in quote units at the reading's price `P` (quote per base),
 * through `valueInQuote`. Collected fees are marked at `P` as tokens still
 * held; what the owner did with them afterwards is not followed.
 */

import { ensureFinite, tokenAmounts, valueInQuote } from '../math/index.js';
import type { QuotePerBase, TokenAmounts } from '../math/index.js';
import type { PositionEvent, PositionReading, ReadingSource } from '../positions/index.js';
import { EventMismatchError, UnsupportedHistoryError } from './errors.js';

export interface ResultAgainstHold {
  readonly source: ReadingSource;
  /** Price the values are marked at: the reading's pool price, quote per base. */
  readonly price: QuotePerBase;
  /** Slot of the position state the values come from. */
  readonly slot: bigint;
  /** Number of history events the result was computed from. */
  readonly eventCount: number;

  /** New capital deposited: the hold baseline, in token units. */
  readonly hold: TokenAmounts;
  /** Every fee collection, in token units. */
  readonly collected: TokenAmounts;
  /** Collected fees put back into the position, in token units. */
  readonly reinvested: TokenAmounts;
  /** Collected fees not put back, in token units. */
  readonly collectedNotReinvested: TokenAmounts;

  /** `value(hold)`, quote units. */
  readonly holdValueInQuote: number;
  /** Value of the position's current amounts, quote units. */
  readonly positionValueInQuote: number;
  /** Value of the fees owed and not yet collected, quote units. */
  readonly feesOwedValueInQuote: number;
  /** Value of the collected fees not put back, quote units. */
  readonly collectedNotReinvestedValueInQuote: number;

  /** `position + owed + collected not reinvested − hold`, quote units. */
  readonly resultInQuote: number;
  /** `resultInQuote / holdValueInQuote`, a fraction (0.05 means 5 %). */
  readonly resultFraction: number;
  /** Fees owed plus every collection, quote units. */
  readonly feesEarnedInQuote: number;
  /**
   * `resultInQuote − feesEarnedInQuote`, quote units. Without reinvestment it is
   * the divergence loss of the deposit; with reinvestment it also carries the
   * divergence of the reinvested tokens.
   */
  readonly divergenceResidualInQuote: number;
}

/**
 * The result of `reading`'s position against holding its deposits, from its
 * `events` oldest first. Throws {@link UnsupportedHistoryError} for a history
 * the rules do not cover and {@link EventMismatchError} for events that do not
 * belong to the reading or are out of order.
 */
export function resultAgainstHold(
  reading: PositionReading,
  events: readonly PositionEvent[],
): ResultAgainstHold {
  const position = reading.source.position;
  let collected = { base: 0, quote: 0 };
  let available = { base: 0, quote: 0 };
  let reinvested = { base: 0, quote: 0 };
  let hold = { base: 0, quote: 0 };
  let deposits = 0;
  let previousSlot: bigint | null = null;

  for (const event of events) {
    if (event.source.position !== position || event.source.pool !== reading.source.pool) {
      throw new EventMismatchError(position, `event ${event.signature} is of another position`);
    }
    if (event.slot > reading.slot) {
      // The state was read before this event: its fees owed may still include
      // what the event collected. Combining the two would count them twice.
      throw new EventMismatchError(
        position,
        `event ${event.signature} is newer than the position state; read both again`,
      );
    }
    if (previousSlot !== null && event.slot < previousSlot) {
      throw new EventMismatchError(position, 'events are not oldest first');
    }
    previousSlot = event.slot;

    const a = event.amounts;
    switch (event.kind) {
      case 'collect':
        collected = add(collected, a);
        available = add(available, a);
        break;
      case 'increaseLiquidity': {
        const back = {
          base: Math.min(a.base, available.base),
          quote: Math.min(a.quote, available.quote),
        };
        available = { base: available.base - back.base, quote: available.quote - back.quote };
        reinvested = add(reinvested, back);
        // New capital first, so tokens put back entirely add exactly zero.
        hold = {
          base: hold.base + (a.base - back.base),
          quote: hold.quote + (a.quote - back.quote),
        };
        deposits++;
        break;
      }
      case 'decreaseLiquidity':
        throw new UnsupportedHistoryError(position, 'liquidity was withdrawn');
    }
  }

  if (deposits === 0) {
    throw new UnsupportedHistoryError(position, 'no deposit found in its history');
  }

  const P = reading.price;
  const holdAmounts = tokenAmounts(hold.base, hold.quote);
  const holdValueInQuote = valueInQuote(holdAmounts, P);
  if (holdValueInQuote <= 0) {
    throw new UnsupportedHistoryError(position, 'its deposits have no value at the current price');
  }
  const collectedAmounts = tokenAmounts(collected.base, collected.quote);
  const availableAmounts = tokenAmounts(available.base, available.quote);

  const positionValueInQuote = valueInQuote(reading.amounts, P);
  const feesOwedValueInQuote = valueInQuote(reading.feesOwed, P);
  const collectedNotReinvestedValueInQuote = valueInQuote(availableAmounts, P);
  const resultInQuote =
    positionValueInQuote +
    feesOwedValueInQuote +
    collectedNotReinvestedValueInQuote -
    holdValueInQuote;
  const feesEarnedInQuote = feesOwedValueInQuote + valueInQuote(collectedAmounts, P);

  return {
    source: reading.source,
    price: P,
    slot: reading.slot,
    eventCount: events.length,
    hold: holdAmounts,
    collected: collectedAmounts,
    reinvested: tokenAmounts(reinvested.base, reinvested.quote),
    collectedNotReinvested: availableAmounts,
    holdValueInQuote,
    positionValueInQuote,
    feesOwedValueInQuote,
    collectedNotReinvestedValueInQuote,
    resultInQuote,
    resultFraction: ensureFinite(resultInQuote / holdValueInQuote, 'resultAgainstHold'),
    feesEarnedInQuote,
    divergenceResidualInQuote: ensureFinite(resultInQuote - feesEarnedInQuote, 'resultAgainstHold'),
  };
}

function add(
  x: { readonly base: number; readonly quote: number },
  y: { readonly base: number; readonly quote: number },
): { base: number; quote: number } {
  return { base: x.base + y.base, quote: x.quote + y.quote };
}
