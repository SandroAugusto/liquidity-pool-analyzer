/**
 * `pnpm fee-volatility <snapshots.jsonl> [more.jsonl …] [--widths 0.05,0.1,0.15,0.2]`
 *
 * Do the fees of each Orca WBTC/SOL pool pay for the divergence a position in
 * range is exposed to? Pairs every interval between two fee snapshots
 * (ADR-0007) with the realised volatility of the Coinbase BTC-USD / SOL-USD
 * cross price over the same interval (hourly closes, ADR-0006), and projects
 * the result onto centred ranges of the given log half-widths
 * (src/research/fee-volatility.ts). Prints a Markdown report. Snapshots come
 * from the `data/fee-growth` branch, for example:
 *
 * ```sh
 * git fetch origin data/fee-growth
 * git show origin/data/fee-growth:fee-growth/2026-12.jsonl > .cache/fee-2026-12.jsonl
 * pnpm fee-volatility .cache/fee-2026-12.jsonl
 * ```
 *
 * Side effects (files, network, cache, output) are injected into {@link main}.
 */

import { readFile } from 'node:fs/promises';

import { crossPrice } from '../research/exit-time.js';
import { parseSnapshotLines } from '../research/fee-snapshots.js';
import type { PoolSnapshot } from '../research/fee-snapshots.js';
import { inRangeRates, pairFeesWithVolatility, summarize } from '../research/fee-volatility.js';
import type { PoolFeeVolatility } from '../research/fee-volatility.js';
import { PairMismatchError, assertSnapshotsOfPair } from '../research/proxy-basis.js';
import { closes, runIfScript } from './exit-time-study.js';
import type { StudyDeps } from './exit-time-study.js';
import { PAIR } from './fee-snapshot.js';

const USAGE =
  'usage: pnpm fee-volatility <snapshots.jsonl> [more.jsonl …] [--widths 0.05,0.1,0.15,0.2]';
const STEP_SECONDS = 3600;
export const DEFAULT_WIDTHS = [0.05, 0.1, 0.15, 0.2] as const;

export interface FeeVolatilityDeps extends StudyDeps {
  readonly readText: (path: string) => Promise<string>;
}

interface Args {
  readonly files: readonly string[];
  /** Log half-widths, fractions: 0.1 is a range from P·e^(−0.1) to P·e^(0.1). */
  readonly widths: readonly number[];
}

export function parseArgs(argv: readonly string[]): Args | null {
  const files: string[] = [];
  let widths: readonly number[] = DEFAULT_WIDTHS;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--widths') {
      const value = argv[++i];
      if (value === undefined || !/^\d*\.?\d+(,\d*\.?\d+)*$/.test(value)) {
        return null;
      }
      widths = value.split(',').map(Number);
      if (widths.some((w) => !(w > 0) || !Number.isFinite(w))) {
        return null;
      }
    } else if (arg === undefined || arg.startsWith('-')) {
      return null;
    } else {
      files.push(arg);
    }
  }
  return files.length === 0 ? null : { files, widths };
}

const pct = (x: number, digits: number): string => `${(x * 100).toFixed(digits)} %`;

export function formatPool(pool: PoolFeeVolatility, widths: readonly number[]): string {
  const summary = summarize(pool.intervals);
  const head = `### \`${pool.pool}\` (fee ${pct(pool.feeRate, 2)})`;
  const skipped = `${String(pool.skipped.noLiquidity)} intervals skipped for no active liquidity, ${String(pool.skipped.noReference)} for no reference prices.`;
  if (summary === null) {
    return [head, '', `No measurable interval. ${skipped}`].join('\n');
  }
  const lines = [
    head,
    '',
    `${String(summary.intervals)} intervals over ${summary.days.toFixed(2)} days. ${skipped}`,
    '',
    `- Realised σ of SOL per BTC: ${pct(Math.sqrt(summary.variancePerDay), 2)} a day.`,
    `- Fees over expected divergence cost (LVR): **${summary.feeToLvr.toFixed(2)}** time-weighted; median interval ${summary.medianIntervalFeeToLvr.toFixed(2)}. The same at every width.`,
    '',
    '| Range (log half-width) | Fees / day in range | LVR / day in range | Net / day in range | Net × 365 |',
    '|---|---:|---:|---:|---:|',
  ];
  for (const h of widths) {
    const r = inRangeRates(summary, h);
    lines.push(
      `| ±${h.toFixed(3)} | ${pct(r.feeReturnPerDay, 3)} | ${pct(r.lvrPerDay, 3)} | ${pct(r.netPerDay, 3)} | ${pct(r.netPerDay * 365, 1)} |`,
    );
  }
  return lines.join('\n');
}

/** Pools measured from the snapshot files, and the first and last observation times. */
export interface MeasuredPools {
  readonly pools: readonly PoolFeeVolatility[];
  readonly firstSeconds: number;
  readonly lastSeconds: number;
}

/**
 * Reads the snapshot files, fetches the reference closes over the same hours and
 * pairs them. Returns an exit code, after writing the reason to `deps.err`, when
 * there are fewer than two snapshots or they are not of WBTC in SOL.
 */
export async function measurePools(
  files: readonly string[],
  deps: FeeVolatilityDeps,
): Promise<MeasuredPools | number> {
  const snapshots: PoolSnapshot[] = [];
  for (const path of files) {
    snapshots.push(...parseSnapshotLines(await deps.readText(path)));
  }
  if (snapshots.length < 2) {
    deps.err('At least two snapshots are needed.\n');
    return 1;
  }
  // Before any download: volatility of SOL per BTC only describes pools of WBTC in SOL.
  try {
    assertSnapshotsOfPair(snapshots, { baseMint: PAIR.WBTC, quoteMint: PAIR.SOL });
  } catch (error) {
    if (error instanceof PairMismatchError) {
      deps.err(`${error.message}\n`);
      return 1;
    }
    /* c8 ignore next 2 -- assertSnapshotsOfPair throws only PairMismatchError */
    throw error;
  }
  const times = snapshots.map((x) => x.observedAt.getTime() / 1000);
  const firstSeconds = Math.min(...times);
  const lastSeconds = Math.max(...times);
  const bucket = (t: number): number => Math.floor(t / STEP_SECONDS) * STEP_SECONDS;
  // Candles from the one closing at the first snapshot's hour (it starts an hour
  // earlier) to the one closing at the last snapshot's hour.
  const window = {
    fromSeconds: bucket(firstSeconds) - STEP_SECONDS,
    toSeconds: bucket(lastSeconds),
    step: 'hour' as const,
  };
  // Closes are keyed by candle start; a close is the price one candle later.
  const atClose = (byStart: ReadonlyMap<number, number>): Map<number, number> =>
    new Map([...byStart].map(([t, price]) => [t + STEP_SECONDS, price]));
  const btc = atClose(await closes('BTC-USD', STEP_SECONDS, window, deps));
  const sol = atClose(await closes('SOL-USD', STEP_SECONDS, window, deps));
  return {
    pools: pairFeesWithVolatility(snapshots, crossPrice(btc, sol), STEP_SECONDS),
    firstSeconds,
    lastSeconds,
  };
}

/** Runs the report; returns the process exit code. */
export async function main(argv: readonly string[], deps: FeeVolatilityDeps): Promise<number> {
  const args = parseArgs(argv);
  if (args === null) {
    deps.err(`${USAGE}\n`);
    return 2;
  }
  const measured = await measurePools(args.files, deps);
  if (typeof measured === 'number') {
    return measured;
  }
  const iso = (t: number): string => new Date(t * 1000).toISOString().slice(0, 16);
  deps.out(
    [
      `## Fees vs. divergence cost, ${iso(measured.firstSeconds)}Z to ${iso(measured.lastSeconds)}Z`,
      '',
      'Each interval between two snapshots of a pool is paired with the realised variance of ln(Coinbase BTC-USD ÷ SOL-USD) over the same interval, from hourly closes. LVR (loss versus rebalancing) is the expected divergence cost of a position in range with a driftless price, σ² · L√P / 4 a day; its ratio to fees does not depend on range width. Rates below hold only while the price is in range: multiply by the share of time in range (exit-time study) for a position that is not re-centred. A ratio from a few days covers one volatility regime only.',
      '',
      ...measured.pools.map((p) => `${formatPool(p, args.widths)}\n`),
    ].join('\n'),
  );
  return 0;
}

/* c8 ignore start -- process wiring; everything it calls is tested through main() */
runIfScript(import.meta.url, (argv, deps) =>
  main(argv, { ...deps, readText: (path) => readFile(path, 'utf8') }),
);
/* c8 ignore stop */
