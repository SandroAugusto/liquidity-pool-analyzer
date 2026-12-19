/**
 * Synthetic readings and events for the tests. Every address, amount and
 * signature here is made up (AGENTS.md, "No private position data").
 */

import { createPosition, createRange, quotePerBase, tokenAmounts } from 'liquidity-pool-analyzer';
import type { PositionEvent, PositionReading } from 'liquidity-pool-analyzer/positions';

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
