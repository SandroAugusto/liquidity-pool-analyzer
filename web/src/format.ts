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

/** A daily rate as a percentage with 3 decimals: 0.0041 → 0.410%. */
export function ratePercent(fraction: number): string {
  return `${withMinus(
    new Intl.NumberFormat('en-US', { minimumFractionDigits: 3, maximumFractionDigits: 3 }).format(
      fraction * 100,
    ),
  )}%`;
}

/** A ratio or a log half-width: 2 or more decimals, as asked. */
export function fixed(value: number, digits: number): string {
  return withMinus(
    new Intl.NumberFormat('en-US', {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).format(value),
  );
}

/** A shortened address: B5Ew…4PQA. */
export function shortAddress(address: string): string {
  return `${address.slice(0, 4)}…${address.slice(-4)}`;
}

/** An ISO time in UTC: 19 Dec 2026, 06:00 UTC. */
export function utcTime(iso: string): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: 'UTC',
  }).formatToParts(new Date(iso));
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((p) => p.type === type)?.value ?? '';
  return `${part('day')} ${part('month')} ${part('year')}, ${part('hour')}:${part('minute')} UTC`;
}

/** An ISO time as a UTC day: 27 Nov. */
export function utcDay(iso: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  }).format(new Date(iso));
}
