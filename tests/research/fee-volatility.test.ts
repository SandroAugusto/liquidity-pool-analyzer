/**
 * Fees against divergence cost, on synthetic snapshots and a synthetic reference.
 *
 * Expectations were computed by hand in Python, not with the module:
 * - reference alternating 100 / 101 every hour: each squared log return is
 *   ln(1.01)² = 9.90090839e-5, so 24 returns a day give σ² = 0.0023762180181002126;
 * - pool at price 100 (2√P = 20): 0.02 quote of fees per unit of liquidity in one
 *   day gives a fee factor of 0.001 a day; 0.0075 in half a day gives 0.00075;
 * - ratios 8 · 0.001 / σ² = 3.366694444306926 and 8 · 0.00075 / σ² = 2.5250208332301947;
 *   time-weighted factor 0.0009166666666666666, ratio 3.0861365739480155, median of
 *   the two 2.9458576387685604;
 * - h = 0.1: 1 − e^(−0.05) = 0.04877057549928599; fee 0.018795485951977064,
 *   LVR 0.0060902962333687265, net 0.012705189718608338 a day;
 * - a pool moving 100 → 121 values 0.0002 base of fees at the geometric mean 110:
 *   0.022 / (2√110) = 0.0010488088481701515 a day.
 */

import { describe, expect, it } from 'vitest';

import { quotePerBase, tokenAmounts } from '../../src/math/index.js';
import { FeeGrowthDecreasedError } from '../../src/research/fee-growth.js';
import type { PoolSnapshot } from '../../src/research/fee-snapshots.js';
import {
  inRangeRates,
  pairFeesWithVolatility,
  summarize,
} from '../../src/research/fee-volatility.js';
import type { PriceSeries } from '../../src/research/exit-time.js';

const WBTC = { mint: '3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh', decimals: 8 };
const SOL = { mint: 'So11111111111111111111111111111111111111112', decimals: 9 };
const POOL = 'B5EwJVDuAauzUEEdwvbuXzbFFgEYnUqqS37TUM1c4PQA';
const OTHER = 'CjZhHQ7zJ2Y8z1Lq3o6uN3o1Jx6UpGq3BqgVwHkF3x3a';

const HOUR = 3600;
const T0 = Date.parse('2026-11-01T00:00:00Z') / 1000;

/** Hourly from T0 for three days, alternating 100 and 101. */
const REFERENCE: PriceSeries = {
  timesSeconds: Array.from({ length: 72 }, (_, i) => T0 + i * HOUR),
  prices: Array.from({ length: 72 }, (_, i) => (i % 2 === 0 ? 100 : 101)),
};

function snap(
  pool: string,
  atSeconds: number,
  price: number,
  base: number,
  quote: number,
  slot: bigint,
  liquidity = 1000,
): PoolSnapshot {
  return {
    observedAt: new Date(atSeconds * 1000),
    reading: {
      source: { protocol: 'orca-whirlpool', pool },
      pair: { base: WBTC, quote: SOL },
      price: quotePerBase(price),
      liquidity,
      feeGrowthPerLiquidity: tokenAmounts(base, quote),
      feeRate: 0.0005,
      slot,
    },
  };
}

// Readings at 00:30 on day 0, 00:30 on day 1 and 12:30 on day 1, deliberately unordered.
const A = snap(POOL, T0 + 30 * 60, 100, 0, 0, 1n);
const B = snap(POOL, T0 + 24 * HOUR + 30 * 60, 100, 0.0001, 0.01, 2n);
const C = snap(POOL, T0 + 36 * HOUR + 30 * 60, 100, 0.0001, 0.0175, 3n);

describe('pairFeesWithVolatility', () => {
  it('pairs each interval with the reference variance over the same interval', () => {
    const [pool] = pairFeesWithVolatility([C, A, B], REFERENCE, HOUR);

    expect(pool?.pool).toBe(POOL);
    expect(pool?.feeRate).toBe(0.0005);
    expect(pool?.skipped).toEqual({ noLiquidity: 0, noReference: 0 });
    const intervals = pool?.intervals ?? [];
    expect(intervals.map((x) => [x.days, x.referenceReturns])).toEqual([
      [1, 24],
      [0.5, 12],
    ]);
    expect(intervals[0]?.feeFactorPerDay).toBeCloseTo(0.001, 15);
    expect(intervals[1]?.feeFactorPerDay).toBeCloseTo(0.00075, 15);
    for (const x of intervals) {
      expect(x.variancePerDay).toBeCloseTo(0.0023762180181002126, 15);
    }
  });

  it('values base fees at the geometric mean of the two prices', () => {
    const [pool] = pairFeesWithVolatility(
      [snap(OTHER, T0, 100, 0, 0, 1n), snap(OTHER, T0 + 24 * HOUR, 121, 0.0002, 0, 2n)],
      REFERENCE,
      HOUR,
    );

    // At 121 (the newer price) it would be 0.0242 / 22 = 0.0011; at 100, 0.001.
    expect(pool?.intervals[0]?.feeFactorPerDay).toBeCloseTo(0.0010488088481701515, 15);
  });

  it('skips intervals with no active liquidity or no reference, and counts them', () => {
    const late = T0 + 80 * HOUR; // after the reference ends: one sample at or before both ends
    const [pool] = pairFeesWithVolatility(
      [
        snap(POOL, T0 - 2 * HOUR, 100, 0, 0, 1n), // before the reference starts
        snap(POOL, T0 + 2 * HOUR, 100, 0, 0.001, 2n, 0),
        snap(POOL, T0 + 4 * HOUR, 100, 0, 0.002, 3n),
        snap(POOL, late, 100, 0, 0.003, 4n),
        snap(POOL, late + HOUR, 100, 0, 0.004, 5n),
      ],
      REFERENCE,
      HOUR,
    );

    // 1→2 and 2→3 touch the empty reading; 3→4 runs past the reference's end
    // (truncated coverage); 4→5 sees only the reference's last sample.
    expect(pool?.skipped).toEqual({ noLiquidity: 2, noReference: 2 });
    expect(pool?.intervals).toEqual([]);
  });

  it('refuses fee growth that decreases', () => {
    expect(() =>
      pairFeesWithVolatility(
        [B, snap(POOL, T0 + 30 * HOUR, 100, 0.0001, 0.005, 3n)],
        REFERENCE,
        HOUR,
      ),
    ).toThrow(FeeGrowthDecreasedError);
  });

  it('refuses a reference price that is not positive', () => {
    const broken: PriceSeries = { timesSeconds: [T0, T0 + HOUR], prices: [100, 0] };
    expect(() =>
      pairFeesWithVolatility(
        [snap(POOL, T0, 100, 0, 0, 1n), snap(POOL, T0 + HOUR, 100, 0, 0, 2n)],
        broken,
        HOUR,
      ),
    ).toThrow(RangeError);
    expect(() => pairFeesWithVolatility([A, B], REFERENCE, 0)).toThrow(RangeError);
  });

  // Review of #12: a 48 h interval against a reference that stops after 24 h measured
  // the variance of half the interval over all of it, doubling fee/LVR (3.37 → 6.73),
  // and counted nothing as skipped.
  it('skips an interval the reference covers only in part, at either end', () => {
    const interval = [snap(POOL, T0, 100, 0, 0, 1n), snap(POOL, T0 + 48 * HOUR, 100, 0, 0.04, 2n)];
    const truncated: PriceSeries = {
      timesSeconds: REFERENCE.timesSeconds.slice(0, 25),
      prices: REFERENCE.prices.slice(0, 25),
    };
    const lateStart: PriceSeries = {
      timesSeconds: [T0 - 10 * HOUR, ...REFERENCE.timesSeconds.slice(1, 49)],
      prices: [101, ...REFERENCE.prices.slice(1, 49)],
    };
    for (const reference of [truncated, lateStart]) {
      const [pool] = pairFeesWithVolatility(interval, reference, HOUR);
      expect(pool?.skipped).toEqual({ noLiquidity: 0, noReference: 1 });
      expect(pool?.intervals).toEqual([]);
    }
  });

  // Review of #12: removing the odd hours (except the 47th) inside a 48 h interval
  // joined pairs of opposite moves into flat two-hour returns, while the full 48 h
  // stayed in the denominator: fee/LVR went from 3.37 to 80.8, nothing skipped.
  it('skips an interval with a gap in the reference inside it', () => {
    const kept = Array.from({ length: 49 }, (_, i) => i).filter((i) => i % 2 === 0 || i === 47);
    const gappy: PriceSeries = {
      timesSeconds: kept.map((i) => T0 + i * HOUR),
      prices: kept.map((i) => (i % 2 === 0 ? 100 : 101)),
    };
    const [pool] = pairFeesWithVolatility(
      [snap(POOL, T0, 100, 0, 0, 1n), snap(POOL, T0 + 48 * HOUR, 100, 0, 0.04, 2n)],
      gappy,
      HOUR,
    );
    expect(pool?.skipped).toEqual({ noLiquidity: 0, noReference: 1 });
    expect(pool?.intervals).toEqual([]);
  });

  it('divides the variance by the time its samples cover', () => {
    // 00:30 to 00:59 the next day: samples 00:00 to 00:00, one day of returns.
    const [pool] = pairFeesWithVolatility(
      [
        snap(POOL, T0 + 30 * 60, 100, 0, 0, 1n),
        snap(POOL, T0 + 24 * HOUR + 59 * 60, 100, 0, 0.01, 2n),
      ],
      REFERENCE,
      HOUR,
    );
    expect(pool?.intervals[0]?.referenceReturns).toBe(24);
    expect(pool?.intervals[0]?.variancePerDay).toBeCloseTo(0.0023762180181002126, 15);
  });
});

describe('summarize and inRangeRates', () => {
  const intervals = pairFeesWithVolatility([A, B, C], REFERENCE, HOUR)[0]?.intervals ?? [];

  it('weights by time and reports the median interval ratio', () => {
    const summary = summarize(intervals);

    expect(summary?.intervals).toBe(2);
    expect(summary?.days).toBe(1.5);
    expect(summary?.feeFactorPerDay).toBeCloseTo(0.0009166666666666666, 15);
    expect(summary?.variancePerDay).toBeCloseTo(0.0023762180181002126, 15);
    expect(summary?.feeToLvr).toBeCloseTo(3.0861365739480155, 12);
    expect(summary?.medianIntervalFeeToLvr).toBeCloseTo(2.9458576387685604, 12);
  });

  it('takes the middle ratio of an odd number of intervals', () => {
    const summary = summarize(intervals.slice(0, 1));
    expect(summary?.medianIntervalFeeToLvr).toBeCloseTo(3.366694444306926, 12);
  });

  it('returns null with no intervals or no variance', () => {
    expect(summarize([])).toBeNull();
    const flat = intervals.map((x) => ({ ...x, variancePerDay: 0 }));
    expect(summarize(flat)).toBeNull();
  });

  it('projects onto a centred range, the same ratio at every width', () => {
    const summary = summarize(intervals);
    if (summary === null) {
      throw new Error('summary expected');
    }
    const rates = inRangeRates(summary, 0.1);

    expect(rates.feeReturnPerDay).toBeCloseTo(0.018795485951977064, 14);
    expect(rates.lvrPerDay).toBeCloseTo(0.0060902962333687265, 14);
    expect(rates.netPerDay).toBeCloseTo(0.012705189718608338, 14);
    for (const h of [0.05, 0.2, 0.5]) {
      const r = inRangeRates(summary, h);
      expect(r.feeReturnPerDay / r.lvrPerDay).toBeCloseTo(summary.feeToLvr, 12);
    }
    expect(() => inRangeRates(summary, 0)).toThrow(RangeError);
    expect(() => inRangeRates(summary, Number.NaN)).toThrow(RangeError);
  });
});
