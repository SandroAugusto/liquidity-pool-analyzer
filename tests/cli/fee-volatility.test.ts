/**
 * `pnpm fee-volatility` and `pnpm fee-report`, offline: a fake candles endpoint and synthetic snapshots
 * on public pool addresses.
 *
 * The endpoint prices SOL-USD at 75 and BTC-USD at 7,500 on even hours and 7,575
 * on odd hours, so SOL per BTC alternates 100 / 101 as in
 * tests/research/fee-volatility.test.ts, whose hand-computed figures apply:
 * σ² = 0.0023762180181002126 a day (σ = 4.87 %), ratio 3.09, median 2.95, and at
 * h = 0.1 fees 1.880 %, LVR 0.609 %, net 1.271 % a day, 0.012705189718608338 · 365
 * = 463.7 % simple annual.
 */

import { describe, expect, it } from 'vitest';

import { main as feeReport } from '../../src/cli/fee-report.js';
import { main, parseArgs } from '../../src/cli/fee-volatility.js';
import type { FeeVolatilityDeps } from '../../src/cli/fee-volatility.js';
import { quotePerBase, tokenAmounts } from '../../src/math/index.js';
import { parseFeeReport } from '../../src/report/index.js';
import { formatSnapshotLine } from '../../src/research/fee-snapshots.js';

const POOL = 'B5EwJVDuAauzUEEdwvbuXzbFFgEYnUqqS37TUM1c4PQA';
const EMPTY = '91wW5NsKVRvqPjapJTNBZSMMKTQ6niL2fvcremxxPn7E';
const WBTC = { mint: '3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh', decimals: 8 };
const SOL = { mint: 'So11111111111111111111111111111111111111112', decimals: 9 };

function fakeEndpoint(calls: string[]) {
  return (url: string): Promise<unknown> => {
    calls.push(url);
    const parsed = new URL(url);
    const isBtc = parsed.pathname.includes('BTC');
    const from = Date.parse(parsed.searchParams.get('start') ?? '') / 1000;
    const to = Date.parse(parsed.searchParams.get('end') ?? '') / 1000;
    const rows: number[][] = [];
    for (let t = to; t >= from; t -= 3600) {
      const price = isBtc ? ((t / 3600) % 2 === 0 ? 7500 : 7575) : 75;
      rows.push([t, 0, 0, 0, price, 1]);
    }
    return Promise.resolve(rows);
  };
}

function line(
  pool: string,
  observedAt: string,
  base: number,
  quote: number,
  slot: bigint,
  liquidity = 1000,
  pair = { base: WBTC, quote: SOL },
): string {
  return formatSnapshotLine({
    observedAt: new Date(observedAt),
    reading: {
      source: { protocol: 'orca-whirlpool', pool },
      pair,
      price: quotePerBase(100),
      liquidity,
      feeGrowthPerLiquidity: tokenAmounts(base, quote),
      feeRate: 0.0005,
      slot,
    },
  });
}

function deps(files: Record<string, string>) {
  const calls: string[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const d: FeeVolatilityDeps = {
    get: fakeEndpoint(calls),
    readCache: () => Promise.resolve(null),
    writeCache: () => Promise.resolve(),
    readText: (path) => {
      const contents = files[path];
      return contents === undefined
        ? Promise.reject(new Error(`no file ${path}`))
        : Promise.resolve(contents);
    },
    out: (t) => out.push(t),
    err: (t) => err.push(t),
  };
  return { d, calls, out, err };
}

const SNAPSHOTS = [
  line(POOL, '2026-11-01T00:30:00Z', 0, 0, 1n),
  line(POOL, '2026-11-02T00:30:00Z', 0.0001, 0.01, 2n),
  line(POOL, '2026-11-02T12:30:00Z', 0.0001, 0.0175, 3n),
  line(EMPTY, '2026-11-01T00:30:00Z', 0, 0, 1n, 0),
  line(EMPTY, '2026-11-02T00:30:00Z', 0, 0, 2n, 0),
  '',
].join('\n');

describe('fee-volatility', () => {
  it('reports the fee-to-LVR ratio and in-range rates per width', async () => {
    const { d, calls, out } = deps({ 'a.jsonl': SNAPSHOTS });

    expect(await main(['a.jsonl', '--widths', '0.1'], d)).toBe(0);

    expect(calls.some((u) => u.includes('BTC-USD') && u.includes('granularity=3600'))).toBe(true);
    const report = out.join('');
    expect(report).toContain('## Fees vs. divergence cost, 2026-11-01T00:30Z to 2026-11-02T12:30Z');
    expect(report).toContain(`### \`${POOL}\` (fee 0.05 %)`);
    expect(report).toContain('2 intervals over 1.50 days. 0 intervals skipped');
    expect(report).toContain('Realised σ of SOL per BTC: 4.87 % a day.');
    expect(report).toContain('**3.09** time-weighted; median interval 2.95');
    expect(report).toContain('| ±0.100 | 1.880 % | 0.609 % | 1.271 % | 463.7 % |');
    expect(report).toContain(
      `### \`${EMPTY}\` (fee 0.05 %)\n\nNo measurable interval. 1 intervals skipped for no active liquidity`,
    );
  });

  it('uses four default widths', async () => {
    const { d, out } = deps({ 'a.jsonl': SNAPSHOTS });
    expect(await main(['a.jsonl'], d)).toBe(0);
    const rows = out.join('').match(/^\| ±/gm) ?? [];
    expect(rows).toHaveLength(4);
  });

  it('refuses bad arguments', async () => {
    for (const argv of [
      [],
      ['--widths', '0.1'],
      ['a.jsonl', '--widths'],
      ['a.jsonl', '--widths', '0.1,x'],
      ['a.jsonl', '--widths', '0'],
      ['a.jsonl', '--other'],
    ]) {
      const { d, err } = deps({});
      expect(await main(argv, d)).toBe(2);
      expect(err.join('')).toMatch(/^usage:/);
    }
    expect(parseArgs(['a.jsonl', 'b.jsonl', '--widths', '.05,0.2'])).toEqual({
      files: ['a.jsonl', 'b.jsonl'],
      widths: [0.05, 0.2],
    });
  });

  it('needs two snapshots and refuses another pair before any download', async () => {
    const one = deps({ 'a.jsonl': line(POOL, '2026-11-01T00:30:00Z', 0, 0, 1n) });
    expect(await main(['a.jsonl'], one.d)).toBe(1);
    expect(one.err.join('')).toContain('At least two snapshots');

    const reversed = [
      line(POOL, '2026-11-01T00:30:00Z', 0, 0, 1n),
      line(POOL, '2026-11-02T00:30:00Z', 0, 0, 2n, 1000, { base: SOL, quote: WBTC }),
    ].join('\n');
    const r = deps({ 'a.jsonl': reversed });
    expect(await main(['a.jsonl'], r.d)).toBe(1);
    expect(r.err.join('')).toContain('quotes the pair in reverse');
    expect(r.calls).toEqual([]);
  });
});

describe('fee-report', () => {
  const NOW = new Date('2026-11-03T06:00:00Z');

  it('writes the same measurement as JSON at the default widths', async () => {
    const { d, out } = deps({ 'a.jsonl': SNAPSHOTS });

    expect(await feeReport(['a.jsonl'], { ...d, now: () => NOW })).toBe(0);

    const report = parseFeeReport(JSON.parse(out.join('')));
    expect(report.computedAt).toBe('2026-11-03T06:00:00.000Z');
    expect(report.firstSnapshotAt).toBe('2026-11-01T00:30:00.000Z');
    expect(report.lastSnapshotAt).toBe('2026-11-02T12:30:00.000Z');
    expect(report.pair).toEqual({ base: 'WBTC', quote: 'SOL' });
    expect(report.widths).toEqual([0.05, 0.1, 0.15, 0.2]);
    const [pool, empty] = report.pools;
    expect(pool?.pool).toBe(POOL);
    expect(pool?.summary?.intervals).toBe(2);
    expect(pool?.summary?.feeToLvr).toBeCloseTo(3.09, 2);
    expect(pool?.summary?.medianIntervalFeeToLvr).toBeCloseTo(2.95, 2);
    // The hand-computed rates at h = 0.1 in the header.
    expect(pool?.rates[1]?.feeReturnPerDay).toBeCloseTo(0.0188, 4);
    expect(pool?.rates[1]?.lvrPerDay).toBeCloseTo(0.00609, 5);
    expect(pool?.rates[1]?.netPerDay).toBeCloseTo(0.012705189718608338, 12);
    expect(empty).toEqual({
      pool: EMPTY,
      feeRate: 0.0005,
      skipped: { noLiquidity: 1, noReference: 0 },
      summary: null,
      rates: [],
    });
  });

  it('refuses options and missing files, and needs two snapshots', async () => {
    for (const argv of [[], ['a.jsonl', '--widths', '0.1']]) {
      const { d, err } = deps({});
      expect(await feeReport(argv, { ...d, now: () => NOW })).toBe(2);
      expect(err.join('')).toMatch(/^usage: pnpm fee-report/);
    }
    const one = deps({ 'a.jsonl': line(POOL, '2026-11-01T00:30:00Z', 0, 0, 1n) });
    expect(await feeReport(['a.jsonl'], { ...one.d, now: () => NOW })).toBe(1);
    expect(one.out).toEqual([]);
  });
});
