/**
 * `pnpm fee-report <snapshots.jsonl> [more.jsonl …] > web/public/fee-report.json`
 *
 * Writes the "Pool fees against divergence" report the page shows
 * (docs/design/web-ui.md) as JSON: the same measurement as `pnpm fee-volatility`,
 * at its default widths, built by `buildFeeReport`. Run by the deploy workflow
 * with every monthly file of the `data/fee-growth` branch.
 *
 * Side effects (files, network, cache, clock, output) are injected into {@link main}.
 */

import { readFile } from 'node:fs/promises';

import { buildFeeReport } from '../report/fee-report.js';
import { runIfScript } from './exit-time-study.js';
import { DEFAULT_WIDTHS, measurePools } from './fee-volatility.js';
import type { FeeVolatilityDeps } from './fee-volatility.js';

const USAGE = 'usage: pnpm fee-report <snapshots.jsonl> [more.jsonl …]';

export interface FeeReportDeps extends FeeVolatilityDeps {
  readonly now: () => Date;
}

/** Writes the report to `deps.out`; returns the process exit code. */
export async function main(argv: readonly string[], deps: FeeReportDeps): Promise<number> {
  if (argv.length === 0 || argv.some((arg) => arg.startsWith('-'))) {
    deps.err(`${USAGE}\n`);
    return 2;
  }
  const measured = await measurePools(argv, deps);
  if (typeof measured === 'number') {
    return measured;
  }
  const report = buildFeeReport(measured.pools, {
    computedAt: deps.now(),
    firstSnapshotAt: new Date(measured.firstSeconds * 1000),
    lastSnapshotAt: new Date(measured.lastSeconds * 1000),
    pair: { base: 'WBTC', quote: 'SOL' },
    widths: DEFAULT_WIDTHS,
  });
  deps.out(`${JSON.stringify(report)}\n`);
  return 0;
}

/* c8 ignore start -- process wiring; everything it calls is tested through main() */
runIfScript(import.meta.url, (argv, deps) =>
  main(argv, { ...deps, readText: (path) => readFile(path, 'utf8'), now: () => new Date() }),
);
/* c8 ignore stop */
