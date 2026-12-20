import type { JSX } from 'react';

import { distanceToBounds } from 'liquidity-pool-analyzer';

import { messageFor } from './errors';
import { poolAnchor } from './feeReport';
import { amount, feeRate, signedAmount, signedPercent, slot, symbol } from './format';
import type { PositionOutcome } from './reader';

export interface PositionCardProps {
  readonly outcome: PositionOutcome;
  /** Whether the fee report tracks this pool; `null` while it is not available. */
  readonly tracked: boolean | null;
}

export function PositionCard({ outcome, tracked }: PositionCardProps): JSX.Element {
  const { reading } = outcome;
  const base = symbol(reading.pair.base);
  const quote = symbol(reading.pair.quote);
  const title = `${base} / ${quote}`;
  const fee = <span className="chip">{feeRate(reading.feeRate)} pool</span>;

  if ('error' in outcome) {
    const { message, detail } = messageFor(outcome.error);
    return (
      <article className="card card-failed" aria-label={`${title}, not computed`}>
        <div className="card-head">
          <h3>{title}</h3>
          {fee}
        </div>
        <p className="failed-message">
          {message}
          {detail === undefined ? null : <span className="num muted"> {detail}</span>}
        </p>
        <p className="muted">
          No figure is shown rather than an approximate one. The other positions are not affected.
        </p>
      </article>
    );
  }

  const { result } = outcome;
  const { lower, upper } = reading.position.range;
  const price = reading.price;
  const inRange = price >= lower && price <= upper;
  const distance = distanceToBounds(price, reading.position.range);
  const tone = (value: number): string => (value > 0 ? 'up' : value < 0 ? 'down' : '');

  // Linear scale over the range and the price, with a margin on both sides.
  const low = Math.min(lower, price);
  const high = Math.max(upper, price);
  const margin = (high - low) * 0.1;
  const at = (value: number): string =>
    `${(((value - (low - margin)) / (high - low + 2 * margin)) * 100).toFixed(2)}%`;

  // Labels in the order their marks appear on the bar, so a price outside the
  // range is labelled on the side it is on.
  const priceLabel = { key: 'price', text: `${amount(price)} ${quote} per ${base}` };
  const lowerLabel = {
    key: 'lower',
    text: `${amount(lower)} · ${signedPercent(distance.toLower)}`,
  };
  const upperLabel = {
    key: 'upper',
    text: `${signedPercent(distance.toUpper)} · ${amount(upper)}`,
  };
  const labels =
    price < lower
      ? [priceLabel, lowerLabel, upperLabel]
      : price > upper
        ? [lowerLabel, upperLabel, priceLabel]
        : [lowerLabel, priceLabel, upperLabel];

  return (
    <article className="card" aria-label={title}>
      <div className="card-head">
        <h3>{title}</h3>
        {fee}
        <span className={inRange ? 'chip chip-in' : 'chip chip-out'}>
          {inRange ? 'In range' : 'Out of range'}
        </span>
      </div>
      <div className="result">
        <p className="muted small">Result against hold</p>
        <p className={`num big ${tone(result.resultInQuote)}`}>
          {signedAmount(result.resultInQuote)} {quote}
        </p>
        <p className={`num ${tone(result.resultInQuote)}`}>
          {signedPercent(result.resultFraction)} of the hold value
        </p>
      </div>
      <div
        className="range"
        aria-label={`Range ${amount(lower)} to ${amount(upper)}, price ${amount(price)}`}
      >
        <div className="range-track" aria-hidden="true">
          <div
            className="range-band"
            style={{ left: at(lower), width: `calc(${at(upper)} - ${at(lower)})` }}
          />
          <div className="range-price" style={{ left: at(price) }} />
        </div>
        <div className="range-labels num">
          {labels.map((label) => (
            <span key={label.key} className={label.key === 'price' ? 'strong' : undefined}>
              {label.text}
            </span>
          ))}
        </div>
      </div>
      <table className="sum num">
        <caption className="sr-only">How the result against hold adds up</caption>
        <tbody>
          <tr>
            <th scope="row">Position value</th>
            <td>
              {amount(result.positionValueInQuote)} {quote}
            </td>
          </tr>
          <tr>
            <th scope="row">+ Fees owed</th>
            <td>
              {amount(result.feesOwedValueInQuote)} {quote}
            </td>
          </tr>
          <tr>
            <th scope="row">+ Fees collected, not reinvested</th>
            <td>
              {amount(result.collectedNotReinvestedValueInQuote)} {quote}
            </td>
          </tr>
          <tr>
            <th scope="row">− Hold value</th>
            <td>
              {amount(result.holdValueInQuote)} {quote}
            </td>
          </tr>
          <tr className="sum-total">
            <th scope="row">= Result against hold</th>
            <td className={tone(result.resultInQuote)}>
              {signedAmount(result.resultInQuote)} {quote}
            </td>
          </tr>
        </tbody>
      </table>
      <dl className="figures num">
        <div>
          <dt>Of which fees earned</dt>
          <dd>
            {signedAmount(result.feesEarnedInQuote)} {quote}
          </dd>
        </div>
        <div>
          <dt>Of which divergence</dt>
          <dd className={tone(result.divergenceResidualInQuote)}>
            {signedAmount(result.divergenceResidualInQuote)} {quote}
          </dd>
        </div>
      </dl>
      <p className="muted small">
        Fees earned counts every collection, including fees put back into the position, which are
        already inside its value.
      </p>
      <div className="provenance-row muted small">
        <p className="provenance num">
          Slot {slot(result.slot)} · {result.eventCount}{' '}
          {result.eventCount === 1 ? 'history event' : 'history events'}
        </p>
        {tracked === true ? (
          <a href={`#${poolAnchor(reading.source.pool)}`}>Pool fees against divergence</a>
        ) : null}
        {tracked === false ? (
          <span>This pool is not tracked for fees against divergence</span>
        ) : null}
      </div>
    </article>
  );
}
