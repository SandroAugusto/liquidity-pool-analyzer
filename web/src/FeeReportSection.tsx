import type { JSX } from 'react';

import type { FeeReport, FeeReportPool } from 'liquidity-pool-analyzer/report';

import type { FeeReportState } from './feeReport';
import { poolAnchor } from './feeReport';
import { feeRate, fixed, ratePercent, shortAddress, utcDay, utcTime } from './format';

export interface FeeReportSectionProps {
  readonly state: FeeReportState;
  /** Log half-widths of the positions read, by pool address. */
  readonly widthsByPool: ReadonlyMap<string, readonly number[]>;
}

export function FeeReportSection({ state, widthsByPool }: FeeReportSectionProps): JSX.Element {
  return (
    <section id="fees" className="fees" aria-labelledby="fees-title">
      <div className="fees-head">
        <h2 id="fees-title">Pool fees against divergence</h2>
        {state.kind === 'ready' ? (
          <p className="num muted small">
            Computed {utcTime(state.report.computedAt)} · snapshots{' '}
            {utcDay(state.report.firstSnapshotAt)} – {utcDay(state.report.lastSnapshotAt)}
          </p>
        ) : null}
      </div>
      {state.kind === 'loading' ? <p className="muted">Loading the fee report…</p> : null}
      {state.kind === 'unavailable' ? (
        <p className="muted">The fee report is not available.</p>
      ) : null}
      {state.kind === 'ready' ? <Report report={state.report} widthsByPool={widthsByPool} /> : null}
    </section>
  );
}

function Report({
  report,
  widthsByPool,
}: {
  readonly report: FeeReport;
  readonly widthsByPool: ReadonlyMap<string, readonly number[]>;
}): JSX.Element {
  const pair = `${report.pair.base} / ${report.pair.quote}`;
  const measured = report.pools.filter(
    (p): p is FeeReportPool & { summary: NonNullable<FeeReportPool['summary']> } =>
      p.summary !== null,
  );
  const unmeasured = report.pools.filter((p) => p.summary === null);
  return (
    <>
      <p className="fees-lead">
        Do the fees of the public {pair} pools pay for the divergence a position in range is exposed
        to (LVR)? A ratio above 1 means they did over the period measured. Assumes a driftless price
        and ignores the hours a position spends out of range; a few weeks cover one volatility
        regime only.
      </p>
      <div className="table-wrap">
        <table className="table num">
          <caption className="sr-only">Fees against LVR per pool</caption>
          <thead>
            <tr>
              <th scope="col">Pool</th>
              <th scope="col">Fees ÷ LVR</th>
              <th scope="col">Median interval ratio</th>
              <th scope="col">Measured</th>
            </tr>
          </thead>
          <tbody>
            {measured.map((p) => (
              <tr key={p.pool}>
                <th scope="row">
                  <a href={`#${poolAnchor(p.pool)}`}>
                    {feeRate(p.feeRate)} · {shortAddress(p.pool)}
                  </a>
                  {widthsByPool.has(p.pool) ? <span className="chip chip-yours">Yours</span> : null}
                </th>
                <td className={p.summary.feeToLvr >= 1 ? 'up' : 'down'}>
                  {fixed(p.summary.feeToLvr, 2)}
                </td>
                <td>{fixed(p.summary.medianIntervalFeeToLvr, 2)}</td>
                <td>
                  {p.summary.intervals} intervals · {fixed(p.summary.days, 1)} days
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {unmeasured.length === 0 ? null : (
        <p className="muted small">
          Not measured:{' '}
          {unmeasured
            .map((p) => `${feeRate(p.feeRate)} · ${shortAddress(p.pool)} (${unmeasuredReason(p)})`)
            .join(', ')}
          .
        </p>
      )}
      {measured.map((p) => (
        <PoolDetail
          key={p.pool}
          pool={p}
          pair={pair}
          widths={report.widths}
          yours={widthsByPool.get(p.pool)}
        />
      ))}
    </>
  );
}

function PoolDetail({
  pool,
  pair,
  widths,
  yours,
}: {
  readonly pool: FeeReportPool & { summary: NonNullable<FeeReportPool['summary']> };
  readonly pair: string;
  readonly widths: readonly number[];
  readonly yours: readonly number[] | undefined;
}): JSX.Element {
  const skipped = pool.skipped.noLiquidity + pool.skipped.noReference;
  return (
    <details id={poolAnchor(pool.pool)} className="pool" open={yours !== undefined}>
      <summary>
        <span className="strong">
          {pair} · {feeRate(pool.feeRate)} pool
        </span>{' '}
        <span className="num muted small" title={pool.pool}>
          {shortAddress(pool.pool)}
        </span>
      </summary>
      <div className="pool-body">
        <p className="num small">
          Fees ÷ LVR{' '}
          <strong className={pool.summary.feeToLvr >= 1 ? 'up' : 'down'}>
            {fixed(pool.summary.feeToLvr, 2)}
          </strong>{' '}
          · realised σ {ratePercent(Math.sqrt(pool.summary.variancePerDay))} a day
          {skipped === 0
            ? null
            : ` · ${String(skipped)} ${skipped === 1 ? 'interval' : 'intervals'} skipped`}
        </p>
        {yours === undefined ? null : (
          <p className="num muted small">
            Your {yours.length === 1 ? 'position' : 'positions'}: log half-width{' '}
            {yours.map((h) => fixed(h, 3)).join(', ')}
          </p>
        )}
        <div className="table-wrap">
          <table className="table num">
            <thead>
              <tr>
                <th scope="col">Centred range, log half-width</th>
                <th scope="col">Fee return per day in range</th>
                <th scope="col">LVR per day in range</th>
                <th scope="col">Net per day in range</th>
              </tr>
            </thead>
            <tbody>
              {pool.rates.map((r, i) => (
                <tr key={widths[i] ?? i}>
                  <th scope="row">{fixed(r.logHalfWidth, 2)}</th>
                  <td>{ratePercent(r.feeReturnPerDay)}</td>
                  <td>{ratePercent(r.lvrPerDay)}</td>
                  <td className={r.netPerDay >= 0 ? 'up' : 'down'}>{ratePercent(r.netPerDay)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </details>
  );
}

/** Why a pool has no summary, from its skipped-interval counts. */
function unmeasuredReason(pool: FeeReportPool): string {
  const { noLiquidity, noReference } = pool.skipped;
  if (noLiquidity > 0 && noReference > 0) {
    return 'no active liquidity or no reference prices';
  }
  if (noLiquidity > 0) {
    return 'no active liquidity';
  }
  if (noReference > 0) {
    return 'no reference prices';
  }
  return 'fewer than two snapshots';
}
