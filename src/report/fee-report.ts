/**
 * The precomputed "Pool fees against divergence" report the page shows
 * (docs/design/web-ui.md). The build writes it with {@link buildFeeReport}; the
 * page reads it with {@link parseFeeReport}, which checks every field, so a stale
 * or truncated file is refused rather than shown.
 */

import { inRangeRates, summarize } from '../research/fee-volatility.js';
import type {
  FeeVolatilitySummary,
  InRangeRates,
  PoolFeeVolatility,
  SkippedIntervals,
} from '../research/fee-volatility.js';
import { InvalidFeeReportError } from './errors.js';

export const FEE_REPORT_VERSION = 1;

export interface FeeReportPool {
  readonly pool: string;
  /** Pool fee as a fraction, from the latest reading. */
  readonly feeRate: number;
  readonly skipped: SkippedIntervals;
  /** `null` when no interval could be measured. */
  readonly summary: FeeVolatilitySummary | null;
  /** One per report width, in the same order; empty when `summary` is `null`. */
  readonly rates: readonly InRangeRates[];
}

export interface FeeReport {
  readonly version: typeof FEE_REPORT_VERSION;
  /** ISO 8601 times. */
  readonly computedAt: string;
  readonly firstSnapshotAt: string;
  readonly lastSnapshotAt: string;
  /** Token symbols of the pair every pool trades. */
  readonly pair: { readonly base: string; readonly quote: string };
  /** Log half-widths of the centred ranges, ascending. */
  readonly widths: readonly number[];
  readonly pools: readonly FeeReportPool[];
}

export interface FeeReportMeta {
  readonly computedAt: Date;
  readonly firstSnapshotAt: Date;
  readonly lastSnapshotAt: Date;
  readonly pair: { readonly base: string; readonly quote: string };
  readonly widths: readonly number[];
}

/**
 * Summarises each pool and projects it onto the widths. Throws
 * `InvalidFeeReportError` if any figure is not finite, since JSON cannot carry it.
 */
export function buildFeeReport(
  pools: readonly PoolFeeVolatility[],
  meta: FeeReportMeta,
): FeeReport {
  const widths = [...meta.widths].sort((a, b) => a - b);
  const report: FeeReport = {
    version: FEE_REPORT_VERSION,
    computedAt: meta.computedAt.toISOString(),
    firstSnapshotAt: meta.firstSnapshotAt.toISOString(),
    lastSnapshotAt: meta.lastSnapshotAt.toISOString(),
    pair: { base: meta.pair.base, quote: meta.pair.quote },
    widths,
    pools: pools.map((p) => {
      const summary = summarize(p.intervals);
      return {
        pool: p.pool,
        feeRate: p.feeRate,
        skipped: { noLiquidity: p.skipped.noLiquidity, noReference: p.skipped.noReference },
        summary,
        rates: summary === null ? [] : widths.map((h) => inRangeRates(summary, h)),
      };
    }),
  };
  return parseFeeReport(report);
}

type Json = Readonly<Record<string, unknown>>;

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function field(object: Json, key: string, path: string): unknown {
  if (!(key in object)) {
    throw new InvalidFeeReportError(`${path}.${key} is missing`);
  }
  return object[key];
}

function obj(value: unknown, path: string): Json {
  if (!isObject(value)) {
    throw new InvalidFeeReportError(`${path} is not an object`);
  }
  return value;
}

function arr(value: unknown, path: string): readonly unknown[] {
  if (!Array.isArray(value)) {
    throw new InvalidFeeReportError(`${path} is not an array`);
  }
  return value;
}

function num(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new InvalidFeeReportError(`${path} is not a finite number`);
  }
  return value;
}

function atLeast(value: unknown, path: string, min: number, strict: boolean): number {
  const n = num(value, path);
  if (strict ? !(n > min) : !(n >= min)) {
    throw new InvalidFeeReportError(
      `${path} is not ${strict ? 'above' : 'at least'} ${String(min)}`,
    );
  }
  return n;
}

function count(value: unknown, path: string): number {
  const n = num(value, path);
  if (!Number.isInteger(n) || n < 0) {
    throw new InvalidFeeReportError(`${path} is not a count`);
  }
  return n;
}

function str(value: unknown, path: string): string {
  if (typeof value !== 'string' || value === '') {
    throw new InvalidFeeReportError(`${path} is not a non-empty string`);
  }
  return value;
}

function time(value: unknown, path: string): string {
  const s = str(value, path);
  if (!/^\d{4}-\d{2}-\d{2}T/.test(s) || Number.isNaN(Date.parse(s))) {
    throw new InvalidFeeReportError(`${path} is not an ISO 8601 time`);
  }
  return s;
}

function parseSummary(value: unknown, path: string): FeeVolatilitySummary | null {
  if (value === null) {
    return null;
  }
  const o = obj(value, path);
  // Domains as `summarize` produces them: a summary exists only with intervals and a
  // positive variance, and no figure below is negative.
  const f = (key: string, strict = false): number =>
    atLeast(field(o, key, path), `${path}.${key}`, 0, strict);
  const intervals = count(field(o, 'intervals', path), `${path}.intervals`);
  if (intervals === 0) {
    throw new InvalidFeeReportError(`${path}.intervals is 0`);
  }
  return {
    intervals,
    days: f('days', true),
    feeFactorPerDay: f('feeFactorPerDay'),
    variancePerDay: f('variancePerDay', true),
    feeToLvr: f('feeToLvr'),
    medianIntervalFeeToLvr: f('medianIntervalFeeToLvr'),
  };
}

function parseRates(value: unknown, path: string, width: number): InRangeRates {
  const o = obj(value, path);
  const f = (key: string): number => num(field(o, key, path), `${path}.${key}`);
  const nonNegative = (key: string): number =>
    atLeast(field(o, key, path), `${path}.${key}`, 0, false);
  const rates = {
    logHalfWidth: f('logHalfWidth'),
    feeReturnPerDay: nonNegative('feeReturnPerDay'),
    lvrPerDay: nonNegative('lvrPerDay'),
    netPerDay: f('netPerDay'),
  };
  if (rates.logHalfWidth !== width) {
    throw new InvalidFeeReportError(`${path}.logHalfWidth does not match widths`);
  }
  return rates;
}

function feeRateOf(value: unknown, path: string): number {
  const rate = atLeast(value, path, 0, false);
  if (rate >= 1) {
    throw new InvalidFeeReportError(`${path} is not a fraction below 1`);
  }
  return rate;
}

function parsePool(value: unknown, path: string, widths: readonly number[]): FeeReportPool {
  const o = obj(value, path);
  const skipped = obj(field(o, 'skipped', path), `${path}.skipped`);
  const summary = parseSummary(field(o, 'summary', path), `${path}.summary`);
  const rates = arr(field(o, 'rates', path), `${path}.rates`);
  const expected = summary === null ? 0 : widths.length;
  if (rates.length !== expected) {
    throw new InvalidFeeReportError(
      `${path}.rates has ${String(rates.length)} entries, not ${String(expected)}`,
    );
  }
  return {
    pool: str(field(o, 'pool', path), `${path}.pool`),
    feeRate: feeRateOf(field(o, 'feeRate', path), `${path}.feeRate`),
    skipped: {
      noLiquidity: count(
        field(skipped, 'noLiquidity', `${path}.skipped`),
        `${path}.skipped.noLiquidity`,
      ),
      noReference: count(
        field(skipped, 'noReference', `${path}.skipped`),
        `${path}.skipped.noReference`,
      ),
    },
    summary,
    rates: rates.map((r, i) =>
      parseRates(r, `${path}.rates[${String(i)}]`, widths[i] ?? Number.NaN),
    ),
  };
}

/** Checks every field of a fee report read from JSON; throws `InvalidFeeReportError`. */
export function parseFeeReport(value: unknown): FeeReport {
  const o = obj(value, 'report');
  const version = field(o, 'version', 'report');
  if (version !== FEE_REPORT_VERSION) {
    throw new InvalidFeeReportError(
      `version ${String(version)} is not ${String(FEE_REPORT_VERSION)}`,
    );
  }
  const widths = arr(field(o, 'widths', 'report'), 'report.widths').map((w, i) => {
    const h = num(w, `report.widths[${String(i)}]`);
    if (h <= 0) {
      throw new InvalidFeeReportError(`report.widths[${String(i)}] is not positive`);
    }
    return h;
  });
  if (widths.length === 0 || widths.some((h, i) => i > 0 && h <= (widths[i - 1] ?? h))) {
    throw new InvalidFeeReportError('report.widths is not a non-empty ascending list');
  }
  const pair = obj(field(o, 'pair', 'report'), 'report.pair');
  return {
    version: FEE_REPORT_VERSION,
    computedAt: time(field(o, 'computedAt', 'report'), 'report.computedAt'),
    firstSnapshotAt: time(field(o, 'firstSnapshotAt', 'report'), 'report.firstSnapshotAt'),
    lastSnapshotAt: time(field(o, 'lastSnapshotAt', 'report'), 'report.lastSnapshotAt'),
    pair: {
      base: str(field(pair, 'base', 'report.pair'), 'report.pair.base'),
      quote: str(field(pair, 'quote', 'report.pair'), 'report.pair.quote'),
    },
    widths,
    pools: arr(field(o, 'pools', 'report'), 'report.pools').map((p, i) =>
      parsePool(p, `report.pools[${String(i)}]`, widths),
    ),
  };
}
