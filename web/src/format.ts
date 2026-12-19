/**
 * Presentation only: numbers in, text out. Fractions become percentages here
 * and nowhere else (AGENTS.md, "Fractions, not percentages").
 */

import type { TokenInfo } from 'liquidity-pool-analyzer/positions';

const MINUS = '\u2212';

/** Display names for well-known mints; anything else shows a shortened mint. */
const SYMBOLS: Readonly<Record<string, string>> = {
  So11111111111111111111111111111111111111112: 'SOL',
  '3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh': 'WBTC',
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: 'USDC',
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: 'USDT',
};

export function symbol(token: TokenInfo): string {
  return SYMBOLS[token.mint] ?? `${token.mint.slice(0, 4)}…${token.mint.slice(-4)}`;
}

/** An amount or price: 2 decimals from 100 up, 4 from 1, else 4 significant digits. */
export function amount(value: number): string {
  const size = Math.abs(value);
  const options: Intl.NumberFormatOptions =
    size >= 100
      ? { minimumFractionDigits: 2, maximumFractionDigits: 2 }
      : size >= 1
        ? { minimumFractionDigits: 2, maximumFractionDigits: 4 }
        : size === 0
          ? { minimumFractionDigits: 2, maximumFractionDigits: 2 }
          : { maximumSignificantDigits: 4 };
  return withMinus(new Intl.NumberFormat('en-US', options).format(value));
}

/** An amount with its sign always shown: +1.20, −0.56. */
export function signedAmount(value: number): string {
  const text = amount(value);
  return value > 0 ? `+${text}` : text;
}

/** A fraction as a signed percentage: 0.0033 → +0.33%. */
export function signedPercent(fraction: number): string {
  const text = withMinus(
    new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(
      fraction * 100,
    ),
  );
  return `${fraction > 0 ? '+' : ''}${text}%`;
}

/** A pool fee rate as a percentage: 0.0005 → 0.05%. */
export function feeRate(fraction: number): string {
  return `${new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 }).format(fraction * 100)}%`;
}

export function slot(value: bigint): string {
  return new Intl.NumberFormat('en-US').format(value);
}

function withMinus(text: string): string {
  return text.startsWith('-') ? `${MINUS}${text.slice(1)}` : text;
}
