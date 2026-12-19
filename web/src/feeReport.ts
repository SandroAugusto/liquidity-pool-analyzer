/**
 * Loads the precomputed fee report the build writes next to the page
 * (docs/design/web-ui.md, "Pool fees against divergence"). A missing or malformed
 * file shows a fixed message: the page never shows a figure it could not check.
 */

import { parseFeeReport } from 'liquidity-pool-analyzer/report';
import type { FeeReport } from 'liquidity-pool-analyzer/report';

export type FeeReportState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'ready'; readonly report: FeeReport };

export type LoadFeeReport = () => Promise<FeeReport | null>;

/** Same origin, next to the page; `null` when there is no report to show. */
export async function loadFeeReport(
  fetchFn: typeof fetch = fetch,
  url = 'fee-report.json',
): Promise<FeeReport | null> {
  try {
    const response = await fetchFn(url, { cache: 'no-cache' });
    if (!response.ok) {
      return null;
    }
    return parseFeeReport(await response.json());
  } catch {
    return null;
  }
}

/** `ln(upper / lower) / 2`: the log half-width of a range, for comparison with the report. */
export function logHalfWidth(lower: number, upper: number): number {
  return Math.log(upper / lower) / 2;
}

export function poolAnchor(pool: string): string {
  return `pool-${pool}`;
}
