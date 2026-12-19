/**
 * Result against holding (docs/design/web-ui.md, "Result against hold").
 *
 * Every position, amount and signature here is made up. Expectations in the
 * worked examples are computed by hand in the comments, independently of the
 * implementation; the properties check the two invariants the design states.
 */

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  NumericOverflowError,
  createPosition,
  createRange,
  quotePerBase,
  tokenAmounts,
} from '../../src/math/index.js';
import type {
  PositionEvent,
  PositionEventKind,
  PositionReading,
} from '../../src/positions/index.js';
import {
  EventMismatchError,
  UnsupportedHistoryError,
  resultAgainstHold,
} from '../../src/report/index.js';

const SOURCE = { protocol: 'orca-whirlpool', pool: 'pool-1', position: 'position-1' } as const;

/** Later than every event the tests create, unless a test sets it. */
const READ_SLOT = 10n ** 15n;

function reading(
  price: number,
  amounts: readonly [number, number],
  owed: readonly [number, number] = [0, 0],
  slot: bigint = READ_SLOT,
): PositionReading {
  return {
    source: SOURCE,
    pair: { base: { mint: 'base-mint', decimals: 8 }, quote: { mint: 'quote-mint', decimals: 9 } },
    position: createPosition(1, createRange(quotePerBase(price / 2), quotePerBase(price * 2))),
    price: quotePerBase(price),
    amounts: tokenAmounts(amounts[0], amounts[1]),
    feesOwed: tokenAmounts(owed[0], owed[1]),
    feeRate: 0.0005,
    slot,
  };
}

let nextSlot = 1n;
function event(
  kind: PositionEventKind,
  base: number,
  quote: number,
  source: PositionEvent['source'] = SOURCE,
): PositionEvent {
  const slot = nextSlot++;
  return {
    kind,
    source,
    signature: `sig-${slot.toString()}`,
    slot,
    unixTimeSeconds: null,
    amounts: tokenAmounts(base, quote),
  };
}

describe('resultAgainstHold, worked examples', () => {
  it('splits the result into fees and the divergence of the deposit', () => {
    // P = 1000. Deposit (1, 1000): hold value 1·1000 + 1000 = 2000.
    // Collected (0.01, 5): 0.01·1000 + 5 = 15. Owed (0.002, 1): 2 + 1 = 3.
    // Position (0.5, 1490): 500 + 1490 = 1990.
    // Result 1990 + 3 + 15 − 2000 = 8, fraction 8 / 2000 = 0.004.
    // Fees earned 3 + 15 = 18; residual 8 − 18 = −10 = 1990 − 2000.
    const result = resultAgainstHold(reading(1000, [0.5, 1490], [0.002, 1]), [
      event('increaseLiquidity', 1, 1000),
      event('collect', 0.01, 5),
    ]);
    expect(result.holdValueInQuote).toBeCloseTo(2000, 9);
    expect(result.positionValueInQuote).toBeCloseTo(1990, 9);
    expect(result.feesOwedValueInQuote).toBeCloseTo(3, 9);
    expect(result.collectedNotReinvestedValueInQuote).toBeCloseTo(15, 9);
    expect(result.resultInQuote).toBeCloseTo(8, 9);
    expect(result.resultFraction).toBeCloseTo(0.004, 12);
    expect(result.feesEarnedInQuote).toBeCloseTo(18, 9);
    expect(result.divergenceResidualInQuote).toBeCloseTo(-10, 9);
    expect(result.eventCount).toBe(2);
    expect(result.slot).toBe(READ_SLOT);
  });

  it('counts tokens put back up to the uncollected balance as fees, the rest as capital', () => {
    // Deposit (1, 1000); collect (0.01, 5); add (0.03, 2).
    // Base: reinvested min(0.03, 0.01) = 0.01, new capital 0.02, available 0.
    // Quote: reinvested min(2, 5) = 2, new capital 0, available 3.
    // Hold (1.02, 1000) → 1020 + 1000 = 2020 at P = 1000.
    // Position (0.6, 1500) → 2100. Owed 0. Collected not reinvested (0, 3) → 3.
    // Result 2100 + 0 + 3 − 2020 = 83, fraction 83 / 2020.
    // Fees earned: all collected (0.01, 5) → 15; residual 83 − 15 = 68.
    const result = resultAgainstHold(reading(1000, [0.6, 1500]), [
      event('increaseLiquidity', 1, 1000),
      event('collect', 0.01, 5),
      event('increaseLiquidity', 0.03, 2),
    ]);
    expect(result.hold.base).toBeCloseTo(1.02, 12);
    expect(result.hold.quote).toBeCloseTo(1000, 9);
    expect(result.reinvested.base).toBeCloseTo(0.01, 12);
    expect(result.reinvested.quote).toBeCloseTo(2, 12);
    expect(result.collectedNotReinvested.base).toBeCloseTo(0, 12);
    expect(result.collectedNotReinvested.quote).toBeCloseTo(3, 12);
    expect(result.resultInQuote).toBeCloseTo(83, 9);
    expect(result.resultFraction).toBeCloseTo(83 / 2020, 12);
    expect(result.feesEarnedInQuote).toBeCloseTo(15, 9);
    expect(result.divergenceResidualInQuote).toBeCloseTo(68, 9);
  });

  it('marks everything at the reading price, in quote units', () => {
    // Same deposit and position as the first example at P = 2000:
    // hold 2000 + 1000 = 3000, position 1000 + 1490 = 2490, result −510.
    const result = resultAgainstHold(reading(2000, [0.5, 1490]), [
      event('increaseLiquidity', 1, 1000),
    ]);
    expect(result.price).toBe(2000);
    expect(result.resultInQuote).toBeCloseTo(-510, 9);
    expect(result.resultFraction).toBeCloseTo(-0.17, 12);
  });
});

describe('resultAgainstHold, refusals', () => {
  it('refuses a history with a liquidity withdrawal', () => {
    expect(() =>
      resultAgainstHold(reading(1000, [1, 1000]), [
        event('increaseLiquidity', 1, 1000),
        event('decreaseLiquidity', 0.1, 100),
      ]),
    ).toThrow(UnsupportedHistoryError);
  });

  it('refuses a history without a deposit', () => {
    expect(() => resultAgainstHold(reading(1000, [1, 1000]), [event('collect', 0.01, 5)])).toThrow(
      UnsupportedHistoryError,
    );
    expect(() => resultAgainstHold(reading(1000, [1, 1000]), [])).toThrow(UnsupportedHistoryError);
  });

  it('refuses deposits with no value, instead of dividing by zero', () => {
    expect(() =>
      resultAgainstHold(reading(1000, [1, 1000]), [event('increaseLiquidity', 0, 0)]),
    ).toThrow(UnsupportedHistoryError);
  });

  it('refuses an event of another position or pool', () => {
    for (const source of [
      { ...SOURCE, position: 'position-2' },
      { ...SOURCE, pool: 'pool-2' },
    ]) {
      expect(() =>
        resultAgainstHold(reading(1000, [1, 1000]), [event('increaseLiquidity', 1, 1000, source)]),
      ).toThrow(EventMismatchError);
    }
  });

  it('refuses an event newer than the position state', () => {
    // Reading at slot 100 still shows the 10 owed that a collect at slot 101
    // paid out: accepting it would count the 10 twice (result 20 instead of 10).
    const newer: PositionEvent = { ...event('collect', 0, 10), slot: 101n };
    expect(() =>
      resultAgainstHold(reading(1, [0, 100], [0, 10], 100n), [
        { ...event('increaseLiquidity', 0, 100), slot: 1n },
        newer,
      ]),
    ).toThrow(EventMismatchError);
  });

  it('refuses figures that are not finite', () => {
    // Each valuation is finite (1e308), their sum is not.
    expect(() =>
      resultAgainstHold(reading(1, [0, 1e308], [0, 1e308]), [event('increaseLiquidity', 0, 1e308)]),
    ).toThrow(NumericOverflowError);
    // A deposit worth 1e-310 makes the fraction 1 / 1e-310 = Infinity.
    expect(() =>
      resultAgainstHold(reading(1, [0, 1]), [event('increaseLiquidity', 0, 1e-310)]),
    ).toThrow(NumericOverflowError);
  });

  it('refuses events that are not oldest first', () => {
    const first = event('increaseLiquidity', 1, 1000);
    const second = event('collect', 0.01, 5);
    expect(() => resultAgainstHold(reading(1000, [1, 1000]), [second, first])).toThrow(
      EventMismatchError,
    );
  });
});

/**
 * Sums of values that differ by many orders of magnitude lose precision in
 * absolute terms, so properties compare within a tolerance relative to the
 * largest value involved.
 */
function expectClose(actual: number, expected: number, scale: number): void {
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(1e-12 * Math.max(1, Math.abs(scale)));
}

describe('resultAgainstHold, properties', () => {
  const amount = fc.double({ min: 1e-6, max: 1e6, noNaN: true });
  const price = fc.double({ min: 1e-3, max: 1e6, noNaN: true });

  it('with the price unmoved and nothing else done, the result is the fees owed', () => {
    fc.assert(
      fc.property(price, amount, amount, amount, amount, (p, base, quote, owedBase, owedQuote) => {
        const result = resultAgainstHold(reading(p, [base, quote], [owedBase, owedQuote]), [
          event('increaseLiquidity', base, quote),
        ]);
        const owed = owedBase * p + owedQuote;
        const scale = result.holdValueInQuote + owed;
        expectClose(result.resultInQuote, owed, scale);
        expectClose(result.divergenceResidualInQuote, 0, scale);
      }),
    );
  });

  it('collecting and putting everything back leaves the hold baseline unchanged', () => {
    fc.assert(
      fc.property(amount, amount, amount, amount, (base, quote, feeBase, feeQuote) => {
        const without = resultAgainstHold(reading(1000, [base, quote]), [
          event('increaseLiquidity', base, quote),
        ]);
        const withReinvest = resultAgainstHold(reading(1000, [base, quote]), [
          event('increaseLiquidity', base, quote),
          event('collect', feeBase, feeQuote),
          event('increaseLiquidity', feeBase, feeQuote),
        ]);
        expect(withReinvest.hold.base).toBe(without.hold.base);
        expect(withReinvest.hold.quote).toBe(without.hold.quote);
        expect(withReinvest.collectedNotReinvested.base).toBe(0);
        expect(withReinvest.collectedNotReinvested.quote).toBe(0);
      }),
    );
  });
});
