/**
 * Synthetic readings and events for the tests. Every address, amount and
 * signature here is made up (AGENTS.md, "No private position data").
 */

import { createPosition, createRange, quotePerBase, tokenAmounts } from 'liquidity-pool-analyzer';
import type { PositionEvent, PositionReading } from 'liquidity-pool-analyzer/positions';
import type { FeeReport } from 'liquidity-pool-analyzer/report';

export const WBTC = '3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh';
export const SOL = 'So11111111111111111111111111111111111111112';

export function reading(position: string, price = 1000, slot = 500n): PositionReading {
  return {
    source: { protocol: 'orca-whirlpool', pool: `pool-${position}`, position },
    pair: { base: { mint: WBTC, decimals: 8 }, quote: { mint: SOL, decimals: 9 } },
    position: createPosition(1, createRange(quotePerBase(900), quotePerBase(1100))),
    price: quotePerBase(price),
    amounts: tokenAmounts(0.5, 490),
    feesOwed: tokenAmounts(0, 2),
    feeRate: 0.0005,
    slot,
  };
}

/** A deposit worth 1000 at price 1000: (0.5, 500). */
export function deposit(of: PositionReading, slot = 1n): PositionEvent {
  return {
    kind: 'increaseLiquidity',
    source: of.source,
    signature: `deposit-${of.source.position}`,
    slot,
    unixTimeSeconds: null,
    amounts: tokenAmounts(0.5, 500),
  };
}

/**
 * A fee report tracking `pool-a` (ratio 2, as in tests/report/fee-report.test.ts)
 * and four unmeasured pools, one per reason; positions in any other pool are not tracked.
 */
export function feeReport(): FeeReport {
  return {
    version: 1,
    computedAt: '2026-12-19T06:00:00.000Z',
    firstSnapshotAt: '2026-11-27T00:15:00.000Z',
    lastSnapshotAt: '2026-12-19T05:15:00.000Z',
    pair: { base: 'WBTC', quote: 'SOL' },
    widths: [0.1, 0.2],
    pools: [
      {
        pool: 'pool-a',
        feeRate: 0.0005,
        skipped: { noLiquidity: 0, noReference: 1 },
        summary: {
          intervals: 2,
          days: 2,
          feeFactorPerDay: 0.0002,
          variancePerDay: 0.0008,
          feeToLvr: 2,
          medianIntervalFeeToLvr: 1.5,
        },
        rates: [
          {
            logHalfWidth: 0.1,
            feeReturnPerDay: 0.0041008,
            lvrPerDay: 0.0020504,
            netPerDay: 0.0020504,
          },
          {
            logHalfWidth: 0.2,
            feeReturnPerDay: 0.0021007,
            lvrPerDay: 0.0010503,
            netPerDay: 0.0010503,
          },
        ],
      },
      {
        pool: 'pool-z',
        feeRate: 0.003,
        skipped: { noLiquidity: 2, noReference: 0 },
        summary: null,
        rates: [],
      },
      {
        pool: 'pool-y',
        feeRate: 0.01,
        skipped: { noLiquidity: 0, noReference: 1 },
        summary: null,
        rates: [],
      },
      {
        pool: 'pool-x',
        feeRate: 0.02,
        skipped: { noLiquidity: 0, noReference: 0 },
        summary: null,
        rates: [],
      },
      {
        pool: 'pool-w',
        feeRate: 0.0001,
        skipped: { noLiquidity: 1, noReference: 1 },
        summary: null,
        rates: [],
      },
    ],
  };
}
