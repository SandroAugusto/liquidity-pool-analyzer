import { describe, expect, it } from 'vitest';

import { loadFeeReport, logHalfWidth } from './feeReport';
import { feeReport } from './fixtures';

function respond(body: unknown, status = 200): typeof fetch {
  return () =>
    Promise.resolve(
      new Response(typeof body === 'string' ? body : JSON.stringify(body), { status }),
    );
}

describe('loadFeeReport', () => {
  it('returns a report it can check, fetched next to the page without a stale cache', async () => {
    const calls: [string, RequestInit | undefined][] = [];
    const fetchFn: typeof fetch = (url, init) => {
      calls.push([url instanceof Request ? url.url : url.toString(), init]);
      return respond(feeReport())(url, init);
    };
    expect(await loadFeeReport(fetchFn)).toEqual(feeReport());
    expect(calls).toEqual([['fee-report.json', { cache: 'no-cache' }]]);
  });

  it('returns null for a missing, malformed or unreachable report', async () => {
    expect(await loadFeeReport(respond('Not found', 404))).toBeNull();
    expect(await loadFeeReport(respond('{"version":'))).toBeNull();
    expect(await loadFeeReport(respond({ ...feeReport(), version: 2 }))).toBeNull();
    expect(await loadFeeReport(() => Promise.reject(new TypeError('offline')))).toBeNull();
  });
});

describe('logHalfWidth', () => {
  it('is half the log of the bounds ratio', () => {
    // ln(1100 / 900) / 2 = ln(1.2222) / 2 = 0.20067 / 2 = 0.100335.
    expect(logHalfWidth(900, 1100)).toBeCloseTo(0.100335, 6);
  });
});
