import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { tokenAmounts } from 'liquidity-pool-analyzer';
import type { PositionEvent } from 'liquidity-pool-analyzer/positions';
import { resultAgainstHold } from 'liquidity-pool-analyzer/report';

import { deposit, reading } from './fixtures';
import { PositionCard } from './PositionCard';

afterEach(() => {
  cleanup();
});

describe('PositionCard', () => {
  it('shows every term of the result against hold, so the card adds up', () => {
    // Synthetic history at price 1000: deposit (0.5, 500), collect 10 SOL, put 4 SOL back.
    // Hold (0.5, 500) = 1000; position (0.5, 490) = 990; owed 2; kept 10 − 4 = 6.
    // 990 + 2 + 6 − 1000 = −2. Fees earned 2 + 10 = 12; divergence −2 − 12 = −14.
    const r = reading('a');
    const at = (slot: bigint, kind: PositionEvent['kind'], sol: number): PositionEvent => ({
      kind,
      source: r.source,
      signature: `${kind}-${String(slot)}`,
      slot,
      unixTimeSeconds: null,
      amounts: tokenAmounts(0, sol),
    });
    const events = [deposit(r), at(2n, 'collect', 10), at(3n, 'increaseLiquidity', 4)];
    render(
      <PositionCard
        outcome={{ reading: r, result: resultAgainstHold(r, events) }}
        tracked={null}
      />,
    );

    const rows = screen
      .getByRole('table', { name: 'How the result against hold adds up' })
      .querySelectorAll('tr');
    expect([...rows].map((row) => row.textContent)).toEqual([
      'Position value990.00 SOL',
      '+ Fees owed2.00 SOL',
      '+ Fees collected, not reinvested6.00 SOL',
      '− Hold value1,000.00 SOL',
      '= Result against hold−2.00 SOL',
    ]);
    expect(screen.getByText('Of which fees earned').nextSibling?.textContent).toBe('+12.00 SOL');
    expect(screen.getByText('Of which divergence').nextSibling?.textContent).toBe('−14.00 SOL');
  });
});
