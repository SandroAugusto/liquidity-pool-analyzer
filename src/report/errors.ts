/**
 * A position's history is readable but holds something the result against
 * holding does not cover yet, so no figure is computed rather than an
 * approximate one (docs/design/web-ui.md, "Result against hold").
 */
export class UnsupportedHistoryError extends Error {
  constructor(
    readonly position: string,
    readonly reason: string,
  ) {
    super(`Position ${position}: ${reason}; not supported yet`);
    this.name = 'UnsupportedHistoryError';
  }
}

/** Events that do not belong to the reading or are not in time order. */
export class EventMismatchError extends Error {
  constructor(
    readonly position: string,
    readonly reason: string,
  ) {
    super(`Events of position ${position} cannot be used: ${reason}`);
    this.name = 'EventMismatchError';
  }
}

/** A fee report that does not have the shape `parseFeeReport` accepts. */
export class InvalidFeeReportError extends Error {
  constructor(readonly reason: string) {
    super(`Invalid fee report: ${reason}`);
    this.name = 'InvalidFeeReportError';
  }
}
