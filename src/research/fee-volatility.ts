/**
 * Do a pool's fees pay for the divergence they are exposed to?
 *
 * While the price is inside its range, a concentrated position earns fees and
 * loses value against holding its tokens: as the price moves it sells the token
 * that rises. In the continuous model with a driftless price, that expected loss
 * is the loss-versus-rebalancing (LVR) rate: for a position of model liquidity L
 * at price P (quote per base) with variance rate σ² per day of ln P, value
 * `V = L(2√P − √Pa − P/√Pb)` has `V'' = −L / (2P^{3/2})`, so the rate is
 * `σ²P²|V''| / 2 = σ² · L√P / 4` quote per day.
 *
 * Fees per unit of liquidity come from the pool's fee growth (ADR-0007). Both
 * fees and LVR are per unit of liquidity, so their ratio
 *
 *   fee / LVR = (fees per L per day, in quote) / (σ²√P / 4)
 *
 * depends neither on the range width nor on where the price sits inside it.
 * Widening a range divides both by the same factor; it changes how often the
 * price leaves, not whether being in range pays. A ratio above 1 means fees
 * exceeded the expected divergence cost over the intervals measured.
 *
 * For a centred position of log half-width h (bounds `P·e^(∓h)`), value per unit
 * of liquidity is `2√P(1 − e^(−h/2))` (`centredValuePerLiquidity`). Dividing by
 * it gives fractions of the position's value per day:
 *
 *   in-range fee return = feeFactor / (1 − e^(−h/2)),
 *   in-range LVR        = (σ²/8)  / (1 − e^(−h/2)),
 *
 * with `feeFactor = (fees per L per day, in quote) / (2√P)`.
 *
 * Volatility comes from a reference price series (Coinbase BTC-USD ÷ SOL-USD,
 * ADR-0006), not from the snapshots: their spacing is irregular (ADR-0007,
 * amendment) but fee growth is cumulative, so each interval between two
 * readings pairs exactly with the reference's realised variance over the same
 * interval. LVR assumes a driftless price and ignores the hours a position
 * would spend out of range; both are stated wherever the figures are shown.
 */

import type { PriceSeries } from './exit-time.js';
import { feesPerLiquidityBetween } from './fee-growth.js';
import type { PoolSnapshot } from './fee-snapshots.js';

const SECONDS_PER_DAY = 86_400;

/** One interval between consecutive readings of one pool, paired with the reference. */
export interface FeeVolatilityInterval {
  readonly pool: string;
  /** Interval start and end, epoch seconds (the two readings' observation times). */
  readonly fromSeconds: number;
  readonly toSeconds: number;
  readonly days: number;
  /**
   * Fees per unit of model liquidity, valued in quote at the geometric mean of
   * the two readings' prices, divided by `2√P` at that price, per day. In-range
   * fee return per day of a centred position is this over `1 − e^(−h/2)`.
   */
  readonly feeFactorPerDay: number;
  /**
   * Realised variance of ln(reference price) per day (σ²): squared returns over the
   * time between the first and last reference samples used.
   */
  readonly variancePerDay: number;
  /** Reference returns summed over the interval. */
  readonly referenceReturns: number;
}

/** Why an interval was left out. */
export interface SkippedIntervals {
  /** Either reading had no active liquidity: its fee growth does not move. */
  readonly noLiquidity: number;
  /**
   * The reference does not cover the interval: no sample within one reference step
   * before its start or before its end, a gap of more than a step between samples
   * inside it, or fewer than two samples.
   */
  readonly noReference: number;
}

/** Per pool, the intervals that could be measured. */
export interface PoolFeeVolatility {
  readonly pool: string;
  /** Pool fee as a fraction, from the latest reading. */
  readonly feeRate: number;
  readonly intervals: readonly FeeVolatilityInterval[];
  readonly skipped: SkippedIntervals;
}

/**
 * Pairs every pair of consecutive readings of each pool (ordered by observation
 * time) with the reference's realised variance over the same interval.
 *
 * `reference.timesSeconds` must be the times its prices were observed. A candle's
 * close is the price at the candle's end, so a series keyed by candle start must
 * be shifted by one candle first; otherwise every interval is measured one candle
 * late.
 *
 * The reference samples used are those with `from < t ≤ to` plus the last one at
 * or before `from`, so each interval's returns start where the previous
 * interval's ended and no return is counted twice. Fee growth that decreases,
 * or readings out of slot order, throw (`feesPerLiquidityBetween`).
 */
export function pairFeesWithVolatility(
  snapshots: readonly PoolSnapshot[],
  reference: PriceSeries,
  referenceStepSeconds: number,
): PoolFeeVolatility[] {
  if (!(referenceStepSeconds > 0) || !Number.isFinite(referenceStepSeconds)) {
    throw new RangeError(
      `referenceStepSeconds must be positive and finite, got ${String(referenceStepSeconds)}`,
    );
  }
  const byPool = new Map<string, PoolSnapshot[]>();
  for (const s of snapshots) {
    const list = byPool.get(s.reading.source.pool) ?? [];
    list.push(s);
    byPool.set(s.reading.source.pool, list);
  }
  const result: PoolFeeVolatility[] = [];
  for (const [pool, list] of byPool) {
    const sorted = [...list].sort((a, b) => a.observedAt.getTime() - b.observedAt.getTime());
    const intervals: FeeVolatilityInterval[] = [];
    let noLiquidity = 0;
    let noReference = 0;
    for (let i = 1; i < sorted.length; i++) {
      const older = sorted[i - 1];
      const newer = sorted[i];
      /* c8 ignore next 3 -- i is within bounds; the guard satisfies noUncheckedIndexedAccess */
      if (older === undefined || newer === undefined) {
        break;
      }
      const fees = feesPerLiquidityBetween(older.reading, newer.reading);
      if (!(older.reading.liquidity > 0) || !(newer.reading.liquidity > 0)) {
        noLiquidity++;
        continue;
      }
      const fromSeconds = older.observedAt.getTime() / 1000;
      const toSeconds = newer.observedAt.getTime() / 1000;
      const variance = realisedVariance(reference, fromSeconds, toSeconds, referenceStepSeconds);
      if (variance === null) {
        noReference++;
        continue;
      }
      const days = (toSeconds - fromSeconds) / SECONDS_PER_DAY;
      const price = Math.sqrt(older.reading.price * newer.reading.price);
      const feesInQuote = fees.base * price + fees.quote;
      intervals.push({
        pool,
        fromSeconds,
        toSeconds,
        days,
        feeFactorPerDay: feesInQuote / (2 * Math.sqrt(price)) / days,
        variancePerDay: variance.sumOfSquares / (variance.coveredSeconds / SECONDS_PER_DAY),
        referenceReturns: variance.returns,
      });
    }
    const latest = sorted[sorted.length - 1];
    result.push({
      pool,
      /* c8 ignore next -- every pool in the map has at least one snapshot */
      feeRate: latest?.reading.feeRate ?? Number.NaN,
      intervals,
      skipped: { noLiquidity, noReference },
    });
  }
  return result;
}

/**
 * Sum of squared log returns of `reference` from the last sample at or before
 * `fromSeconds` to the last at or before `toSeconds`, and the time between those
 * two samples. `null` unless each is less than one step before its end of the
 * interval and no two consecutive samples between them are more than a step
 * apart: a reference that stops early, starts late or has a gap would measure
 * the variance of another window than the fees'.
 */
function realisedVariance(
  reference: PriceSeries,
  fromSeconds: number,
  toSeconds: number,
  stepSeconds: number,
): { sumOfSquares: number; returns: number; coveredSeconds: number } | null {
  const { timesSeconds: times, prices } = reference;
  let start = -1;
  let end = -1;
  for (let i = 0; i < times.length; i++) {
    const t = times[i];
    /* c8 ignore next 3 -- i is within bounds */
    if (t === undefined) {
      break;
    }
    if (t <= fromSeconds) {
      start = i;
    }
    if (t <= toSeconds) {
      end = i;
    }
  }
  const startTime = times[start];
  const endTime = times[end];
  if (
    startTime === undefined ||
    endTime === undefined ||
    end - start < 1 ||
    fromSeconds - startTime >= stepSeconds ||
    toSeconds - endTime >= stepSeconds
  ) {
    return null;
  }
  let sumOfSquares = 0;
  for (let i = start + 1; i <= end; i++) {
    // A missing sample joins two returns into one. That is unbiased only for a
    // pure random walk; with moves that reverse (an hourly price does) it hides
    // variance while the elapsed time still counts, so the interval is skipped.
    if ((times[i] ?? Number.NaN) - (times[i - 1] ?? Number.NaN) > stepSeconds) {
      return null;
    }
    const r = Math.log((prices[i] ?? Number.NaN) / (prices[i - 1] ?? Number.NaN));
    if (!Number.isFinite(r)) {
      throw new RangeError(`reference prices must be positive and finite near ${String(times[i])}`);
    }
    sumOfSquares += r * r;
  }
  return { sumOfSquares, returns: end - start, coveredSeconds: endTime - startTime };
}

/** Aggregates over a set of intervals, weighted by their length in days. */
export interface FeeVolatilitySummary {
  readonly intervals: number;
  readonly days: number;
  /** Time-weighted mean of `feeFactorPerDay`. */
  readonly feeFactorPerDay: number;
  /** Total realised variance over total days (σ² per day). */
  readonly variancePerDay: number;
  /** `8 · feeFactorPerDay / variancePerDay`: fees over expected divergence cost (LVR). */
  readonly feeToLvr: number;
  /** Median of the per-interval ratios, to show how much one interval can move the mean. */
  readonly medianIntervalFeeToLvr: number;
}

/** `null` when there are no intervals or no variance to divide by. */
export function summarize(
  intervals: readonly FeeVolatilityInterval[],
): FeeVolatilitySummary | null {
  const days = intervals.reduce((s, x) => s + x.days, 0);
  const variance = intervals.reduce((s, x) => s + x.variancePerDay * x.days, 0);
  if (intervals.length === 0 || !(variance > 0)) {
    return null;
  }
  const feeFactorPerDay = intervals.reduce((s, x) => s + x.feeFactorPerDay * x.days, 0) / days;
  const variancePerDay = variance / days;
  const ratios = intervals
    .filter((x) => x.variancePerDay > 0)
    .map((x) => (8 * x.feeFactorPerDay) / x.variancePerDay)
    .sort((a, b) => a - b);
  const mid = Math.floor(ratios.length / 2);
  const median =
    ratios.length % 2 === 1
      ? (ratios[mid] ?? Number.NaN)
      : ((ratios[mid - 1] ?? Number.NaN) + (ratios[mid] ?? Number.NaN)) / 2;
  return {
    intervals: intervals.length,
    days,
    feeFactorPerDay,
    variancePerDay,
    feeToLvr: (8 * feeFactorPerDay) / variancePerDay,
    medianIntervalFeeToLvr: median,
  };
}

/** In-range rates of a centred position, as fractions of its value per day. */
export interface InRangeRates {
  readonly logHalfWidth: number;
  /** Fee return per day while in range. 0.001 is 0.1 % a day. */
  readonly feeReturnPerDay: number;
  /** Expected divergence cost (LVR) per day while in range, at the summary's σ². */
  readonly lvrPerDay: number;
  /** `feeReturnPerDay − lvrPerDay`. */
  readonly netPerDay: number;
}

/** Projects a summary onto a centred range of log half-width `logHalfWidth`. */
export function inRangeRates(summary: FeeVolatilitySummary, logHalfWidth: number): InRangeRates {
  if (!Number.isFinite(logHalfWidth) || logHalfWidth <= 0) {
    throw new RangeError(`logHalfWidth must be positive and finite, got ${String(logHalfWidth)}`);
  }
  const share = -Math.expm1(-logHalfWidth / 2);
  const feeReturnPerDay = summary.feeFactorPerDay / share;
  const lvrPerDay = summary.variancePerDay / 8 / share;
  return { logHalfWidth, feeReturnPerDay, lvrPerDay, netPerDay: feeReturnPerDay - lvrPerDay };
}
