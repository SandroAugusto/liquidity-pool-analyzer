import { describe, expect, it } from 'vitest';

import { amount, feeRate, signedAmount, signedPercent, slot, symbol } from './format';

describe('format', () => {
  it('rounds amounts by size', () => {
    expect(amount(2598.4)).toBe('2,598.40');
    expect(amount(41.3612)).toBe('41.3612');
    expect(amount(0.000123456)).toBe('0.0001235');
    expect(amount(0)).toBe('0.00');
  });

  it('signs amounts and percentages with a true minus', () => {
    expect(signedAmount(0.14)).toBe('+0.14');
    expect(signedAmount(-157.2)).toBe('\u2212157.20');
    expect(signedPercent(0.0033)).toBe('+0.33%');
    expect(signedPercent(-0.0605)).toBe('\u22126.05%');
    expect(signedPercent(0)).toBe('0.00%');
  });

  it('shows a fee rate fraction as a percentage', () => {
    expect(feeRate(0.0005)).toBe('0.05%');
    expect(feeRate(0.003)).toBe('0.3%');
  });

  it('names known mints and shortens the rest', () => {
    expect(symbol({ mint: 'So11111111111111111111111111111111111111112', decimals: 9 })).toBe(
      'SOL',
    );
    expect(symbol({ mint: 'Abcd111111111111111111111111111111111111wxyz', decimals: 6 })).toBe(
      'Abcd…wxyz',
    );
  });

  it('groups slot digits', () => {
    expect(slot(312400118n)).toBe('312,400,118');
  });
});
