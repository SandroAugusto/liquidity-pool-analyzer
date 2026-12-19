/**
 * The fee report's builder and parser (docs/design/web-ui.md, "Pool fees against
 * divergence"). Pool addresses are public; every interval is made up.
 */

import { describe, expect, it } from 'vitest';

import {
  FEE_REPORT_VERSION,
  InvalidFeeReportError,
  buildFeeReport,
  parseFeeReport,
} from '../../src/report/index.js';
import type { FeeReport } from '../../src/report/index.js';
import type {
  FeeVolatilityInterval,
  PoolFeeVolatility,
} from '../../src/research/fee-volatility.js';

const POOL = 'B5EwJVDuAauzUEEdwvbuXzbFFgEYnUqqS37TUM1c4PQA';
const EMPTY = '91wW5NsKVRvqPjapJTNBZSMMKTQ6niL2fvcremxxPn7E';

/** One day with σ² = 0.0008 a day and fee factor 0.0002: ratio 8 · 0.0002 / 0.0008 = 2. */
function interval(from: number, variance = 0.0008): FeeVolatilityInterval {
  return {
    pool: POOL,
    fromSeconds: from,
    toSeconds: from + 86_400,
    days: 1,
    feeFactorPerDay: 0.0002,
    variancePerDay: variance,
    referenceReturns: 0,
  };
}

const POOLS: readonly PoolFeeVolatility[] = [
  {
    pool: POOL,
    feeRate: 0.0005,
    intervals: [interval(0), interval(86_400)],
    skipped: { noLiquidity: 0, noReference: 1 },
  },
  { pool: EMPTY, feeRate: 0.003, intervals: [], skipped: { noLiquidity: 2, noReference: 0 } },
];

const META = {
  computedAt: new Date('2026-12-19T06:00:00Z'),
  firstSnapshotAt: new Date('2026-11-27T00:15:00Z'),
  lastSnapshotAt: new Date('2026-12-19T05:15:00Z'),
  pair: { base: 'WBTC', quote: 'SOL' },
  widths: [0.2, 0.1],
};

function built(): FeeReport {
  return buildFeeReport(POOLS, META);
}

/** A deep copy with one change, for the refusals. */
function edited(change: (report: Record<string, unknown>) => void): unknown {
  const copy = JSON.parse(JSON.stringify(built())) as Record<string, unknown>;
  change(copy);
  return copy;
}

describe('buildFeeReport', () => {
  it('summarises each pool and projects it onto the widths in ascending order', () => {
    const report = built();
    expect(report.version).toBe(FEE_REPORT_VERSION);
    expect(report.computedAt).toBe('2026-12-19T06:00:00.000Z');
    expect(report.widths).toEqual([0.1, 0.2]);
    const [pool, empty] = report.pools;
    expect(pool?.summary).toEqual({
      intervals: 2,
      days: 2,
      feeFactorPerDay: 0.0002,
      variancePerDay: 0.0008,
      feeToLvr: 2,
      medianIntervalFeeToLvr: 2,
    });
    // h = 0.1: share in range 1 − e^(−0.05) = 0.048771; fees 0.0002 / 0.048771 = 0.0041008,
    // LVR 0.0008 / 8 / 0.048771 = 0.0020504, net 0.0020504.
    expect(pool?.rates[0]?.logHalfWidth).toBe(0.1);
    expect(pool?.rates[0]?.feeReturnPerDay).toBeCloseTo(0.0041008, 7);
    expect(pool?.rates[0]?.lvrPerDay).toBeCloseTo(0.0020504, 7);
    expect(pool?.rates[0]?.netPerDay).toBeCloseTo(0.0020504, 7);
    expect(pool?.rates[1]?.logHalfWidth).toBe(0.2);
    expect(empty).toEqual({
      pool: EMPTY,
      feeRate: 0.003,
      skipped: { noLiquidity: 2, noReference: 0 },
      summary: null,
      rates: [],
    });
  });

  it('survives a round trip through JSON', () => {
    const report = built();
    expect(parseFeeReport(JSON.parse(JSON.stringify(report)))).toEqual(report);
  });

  it('refuses a figure JSON cannot carry', () => {
    const overflowing: PoolFeeVolatility = {
      pool: POOL,
      feeRate: 0.0005,
      skipped: { noLiquidity: 0, noReference: 0 },
      intervals: [{ ...interval(0), feeFactorPerDay: Number.MAX_VALUE }],
    };
    expect(() => buildFeeReport([overflowing], META)).toThrow(InvalidFeeReportError);
  });
});

describe('parseFeeReport', () => {
  const refusals: [string, (r: Record<string, unknown>) => void, RegExp][] = [
    ['another version', (r) => (r.version = 2), /version 2 is not 1/],
    ['a missing field', (r) => delete r.computedAt, /report.computedAt is missing/],
    ['a time that is not ISO 8601', (r) => (r.lastSnapshotAt = 'yesterday'), /ISO 8601/],
    ['an empty symbol', (r) => (r.pair = { base: '', quote: 'SOL' }), /pair.base/],
    ['widths out of order', (r) => (r.widths = [0.2, 0.1]), /ascending/],
    ['no widths', (r) => (r.widths = []), /ascending/],
    ['a width that is not positive', (r) => (r.widths = [0, 0.1]), /not positive/],
    ['pools that are not a list', (r) => (r.pools = {}), /report.pools is not an array/],
    ['a pool that is not an object', (r) => (r.pools = [null]), /pools\[0\] is not an object/],
  ];
  for (const [name, change, message] of refusals) {
    it(`refuses ${name}`, () => {
      expect(() => parseFeeReport(edited(change))).toThrow(message);
    });
  }

  const pool = (r: Record<string, unknown>): Record<string, unknown> => {
    const [first] = r.pools as Record<string, unknown>[];
    if (first === undefined) {
      throw new Error('the built report has pools');
    }
    return first;
  };
  const poolRefusals: [string, (p: Record<string, unknown>) => void, RegExp][] = [
    ['a fee rate that is not a number', (p) => (p.feeRate = '0.05%'), /feeRate is not a finite/],
    ['a negative count', (p) => (p.skipped = { noLiquidity: -1, noReference: 0 }), /not a count/],
    [
      'a fractional count',
      (p) => (p.skipped = { noLiquidity: 0.5, noReference: 0 }),
      /not a count/,
    ],
    [
      'a summary without its ratio',
      (p) => delete (p.summary as Record<string, unknown>).feeToLvr,
      /summary.feeToLvr is missing/,
    ],
    ['rates for fewer widths', (p) => (p.rates as unknown[]).pop(), /rates has 1 entries, not 2/],
    [
      'rates for another width',
      (p) =>
        ((p.rates as Record<string, unknown>[])[0] = {
          ...(p.rates as Record<string, unknown>[])[0],
          logHalfWidth: 0.15,
        }),
      /does not match widths/,
    ],
    ['rates that are not objects', (p) => (p.rates = [1, 2]), /rates\[0\] is not an object/],
    ['a summary that is not an object', (p) => (p.summary = 'none'), /summary is not an object/],
    [
      'a negative variance',
      (p) => ((p.summary as Record<string, unknown>).variancePerDay = -0.0008),
      /variancePerDay is not above 0/,
    ],
    [
      'a zero variance',
      (p) => ((p.summary as Record<string, unknown>).variancePerDay = 0),
      /variancePerDay is not above 0/,
    ],
    ['no days', (p) => ((p.summary as Record<string, unknown>).days = 0), /days is not above 0/],
    [
      'a negative ratio',
      (p) => ((p.summary as Record<string, unknown>).feeToLvr = -1),
      /feeToLvr is not at least 0/,
    ],
    [
      'a summary of no interval',
      (p) => ((p.summary as Record<string, unknown>).intervals = 0),
      /intervals is 0/,
    ],
    ['a negative fee rate', (p) => (p.feeRate = -0.0005), /feeRate is not at least 0/],
    ['a fee rate as a percentage', (p) => (p.feeRate = 5), /feeRate is not a fraction below 1/],
    [
      'a negative LVR',
      (p) =>
        ((p.rates as Record<string, unknown>[])[0] = {
          ...(p.rates as Record<string, unknown>[])[0],
          lvrPerDay: -0.001,
        }),
      /lvrPerDay is not at least 0/,
    ],
    ['rates without a summary', (p) => (p.summary = null), /rates has 2 entries, not 0/],
  ];
  for (const [name, change, message] of poolRefusals) {
    it(`refuses ${name}`, () => {
      expect(() =>
        parseFeeReport(
          edited((r) => {
            change(pool(r));
          }),
        ),
      ).toThrow(message);
    });
  }

  it('refuses something that is not an object', () => {
    expect(() => parseFeeReport([])).toThrow(/report is not an object/);
    expect(() => parseFeeReport(null)).toThrow(InvalidFeeReportError);
  });
});
