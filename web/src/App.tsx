import { isAddress } from '@solana/kit';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { JSX, SyntheticEvent } from 'react';

import { messageFor } from './errors';
import { loadFeeReport, logHalfWidth } from './feeReport';
import type { FeeReportState, LoadFeeReport } from './feeReport';
import { FeeReportSection } from './FeeReportSection';
import { PositionCard } from './PositionCard';
import { ReadCancelledError, readWallet } from './reader';
import type { Endpoint, PositionOutcome, Progress } from './reader';

type ReadState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'reading'; readonly progress: Progress | null }
  | { readonly kind: 'done'; readonly outcomes: readonly PositionOutcome[]; readonly at: Date }
  | { readonly kind: 'failed'; readonly message: string; readonly detail?: string };

export interface AppProps {
  /** Injected in tests; the live reader otherwise. */
  readonly read?: typeof readWallet;
  /** Injected in tests; fetches `fee-report.json` next to the page otherwise. */
  readonly loadReport?: LoadFeeReport;
}

export function App({ read = readWallet, loadReport = loadFeeReport }: AppProps): JSX.Element {
  // Held in component state only: never in the URL, storage or the console.
  const [address, setAddress] = useState('');
  const [rpcUrl, setRpcUrl] = useState('');
  const [fieldError, setFieldError] = useState<{ address?: string; rpcUrl?: string }>({});
  const [state, setState] = useState<ReadState>({ kind: 'idle' });
  const running = useRef<AbortController | null>(null);
  const challengeRef = useRef<HTMLDivElement | null>(null);
  const challengeSlot = (): HTMLElement => {
    if (challengeRef.current === null) {
      throw new Error('The challenge slot is not mounted');
    }
    return challengeRef.current;
  };
  const [report, setReport] = useState<FeeReportState>({ kind: 'loading' });

  useEffect(() => {
    let current = true;
    void loadReport().then((loaded) => {
      if (current) {
        setReport(loaded === null ? { kind: 'unavailable' } : { kind: 'ready', report: loaded });
      }
    });
    return (): void => {
      current = false;
    };
  }, [loadReport]);

  const tracked = useMemo(
    () => (report.kind === 'ready' ? new Set(report.report.pools.map((p) => p.pool)) : null),
    [report],
  );
  const widthsByPool = useMemo(() => {
    const widths = new Map<string, number[]>();
    if (state.kind === 'done' && tracked !== null) {
      for (const outcome of state.outcomes) {
        const { pool } = outcome.reading.source;
        if ('result' in outcome && tracked.has(pool)) {
          const { lower, upper } = outcome.reading.position.range;
          widths.set(pool, [...(widths.get(pool) ?? []), logHalfWidth(lower, upper)]);
        }
      }
    }
    return widths;
  }, [state, tracked]);

  const submit = (event: SyntheticEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const wallet = address.trim();
    const endpoint = rpcUrl.trim();
    const errors: { address?: string; rpcUrl?: string } = {};
    if (!isAddress(wallet)) {
      errors.address = 'Not a Solana address.';
    }
    if (endpoint !== '' && !isHttpsUrl(endpoint)) {
      errors.rpcUrl = 'The endpoint must be an https:// address.';
    }
    setFieldError(errors);
    if (errors.address !== undefined || errors.rpcUrl !== undefined) {
      return;
    }

    running.current?.abort();
    const controller = new AbortController();
    running.current = controller;
    setState({ kind: 'reading', progress: null });
    const target: Endpoint =
      endpoint === ''
        ? { kind: 'relay', url: relayUrl(), challenge: () => challengeSlot() }
        : { kind: 'own', url: endpoint };
    read(wallet, target, {
      signal: controller.signal,
      onProgress: (progress) => {
        if (!controller.signal.aborted) {
          setState({ kind: 'reading', progress });
        }
      },
    }).then(
      (outcomes) => {
        if (!controller.signal.aborted) {
          setState({ kind: 'done', outcomes, at: new Date() });
        }
      },
      (error: unknown) => {
        if (controller.signal.aborted || error instanceof ReadCancelledError) {
          return;
        }
        const { message, detail } = messageFor(error);
        setState(
          detail === undefined ? { kind: 'failed', message } : { kind: 'failed', message, detail },
        );
      },
    );
  };

  const cancel = (): void => {
    running.current?.abort();
    running.current = null;
    setState({ kind: 'idle' });
  };

  return (
    <main className="page">
      <header className="intro">
        <p className="eyebrow">Read-only · Orca Whirlpools · Solana</p>
        <h1>Is your position beating hold?</h1>
        <p className="lead">
          Paste a Solana address to compare each open Orca position with simply holding the tokens
          it was funded with, in the pool’s own price. The calculation runs in this tab. The address
          leaves it only in RPC requests: through this site’s relay, which forwards them to Helius
          and keeps nothing, or straight to your own endpoint if you paste one.
        </p>
      </header>

      <form className="panel form" onSubmit={submit} noValidate>
        <div className="field field-address">
          <label htmlFor="address">Solana address</label>
          <input
            id="address"
            className="num"
            value={address}
            onChange={(event) => {
              setAddress(event.target.value);
            }}
            autoComplete="off"
            spellCheck={false}
            aria-invalid={fieldError.address !== undefined}
            aria-describedby={fieldError.address === undefined ? undefined : 'address-error'}
          />
          {fieldError.address === undefined ? null : (
            <p id="address-error" className="field-error">
              {fieldError.address}
            </p>
          )}
        </div>
        <div className="field field-rpc">
          <label htmlFor="rpc">Your RPC endpoint (optional)</label>
          <input
            id="rpc"
            className="num"
            value={rpcUrl}
            placeholder="Leave empty to use this site's relay"
            onChange={(event) => {
              setRpcUrl(event.target.value);
            }}
            autoComplete="off"
            spellCheck={false}
            aria-invalid={fieldError.rpcUrl !== undefined}
            aria-describedby={fieldError.rpcUrl === undefined ? undefined : 'rpc-error'}
          />
          {fieldError.rpcUrl === undefined ? null : (
            <p id="rpc-error" className="field-error">
              {fieldError.rpcUrl}
            </p>
          )}
        </div>
        <button type="submit" className="primary" disabled={state.kind === 'reading'}>
          Read
        </button>
        <div ref={challengeRef} className="challenge" />
        <p className="form-note">
          With your own endpoint the relay is skipped. Public Solana endpoints refuse browsers, so
          it needs a key (free tiers exist). Neither value is saved.
        </p>
      </form>

      <section aria-live="polite" className="results">
        {state.kind === 'reading' ? <Reading progress={state.progress} onCancel={cancel} /> : null}
        {state.kind === 'failed' ? (
          <div role="alert" className="alert">
            <p className="alert-title">{state.message}</p>
            {state.detail === undefined ? null : <p className="num muted">{state.detail}</p>}
          </div>
        ) : null}
        {state.kind === 'done' ? (
          <Results outcomes={state.outcomes} at={state.at} tracked={tracked} />
        ) : null}
      </section>

      <FeeReportSection state={report} widthsByPool={widthsByPool} />

      <footer className="footer">
        <p>
          This page is served by its publisher on every visit. To avoid trusting the hosted copy,
          run a commit you have read locally: <span className="num">pnpm --filter web dev</span>.
        </p>
        <p>
          Values are in the pool’s own price ratio, not in USD. Not financial advice.{' '}
          <a href="https://github.com/SandroAugusto/liquidity-pool-analyzer">Source on GitHub</a>
        </p>
      </footer>
    </main>
  );
}

function Reading({
  progress,
  onCancel,
}: {
  readonly progress: Progress | null;
  readonly onCancel: () => void;
}): JSX.Element {
  const history = progress?.stage === 'history' ? progress : null;
  const share =
    history === null || history.transactionsListed === 0
      ? 0
      : history.transactionsRead / history.transactionsListed;
  return (
    <div className="panel reading">
      <div className="reading-head">
        <p className="strong">
          {history === null
            ? 'Reading positions…'
            : `Reading history of position ${String(history.current)} of ${String(history.positions)}`}
        </p>
        <button type="button" className="secondary" onClick={onCancel}>
          Cancel
        </button>
      </div>
      <progress max={1} value={share} aria-label="Reading progress" />
      {history === null ? null : (
        <p className="num muted small">
          {history.transactionsRead} of {history.transactionsListed} transactions
        </p>
      )}
      <p className="muted small">
        Nothing is shown until a position’s history is complete, so no figure comes from a partial
        read.
      </p>
    </div>
  );
}

function Results({
  outcomes,
  at,
  tracked,
}: {
  readonly outcomes: readonly PositionOutcome[];
  readonly at: Date;
  readonly tracked: ReadonlySet<string> | null;
}): JSX.Element {
  if (outcomes.length === 0) {
    return (
      <div className="panel">
        <p className="strong">No open Orca positions found for this address.</p>
        <p className="muted">
          Closed positions are not read yet: they no longer have an account to find.
        </p>
      </div>
    );
  }
  return (
    <>
      <div className="results-head">
        <h2>
          {outcomes.length} open {outcomes.length === 1 ? 'position' : 'positions'}
        </h2>
        <p className="num muted small">Read at {at.toLocaleString()}</p>
      </div>
      <div className="cards">
        {outcomes.map((outcome) => (
          <PositionCard
            key={outcome.reading.source.position}
            outcome={outcome}
            tracked={tracked === null ? null : tracked.has(outcome.reading.source.pool)}
          />
        ))}
      </div>
    </>
  );
}

/** The site's relay (web/functions/rpc.ts), on the page's own origin. */
export function relayUrl(origin: string = window.location.origin): string {
  return new URL('/rpc', origin).href;
}

function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}
