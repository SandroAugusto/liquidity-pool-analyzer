import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { UnsupportedHistoryError, resultAgainstHold } from 'liquidity-pool-analyzer/report';

import { App } from './App';
import { ENDPOINT_MESSAGE } from './errors';
import type { LoadFeeReport } from './feeReport';
import { deposit, feeReport, reading } from './fixtures';
import type { PositionOutcome, readWallet } from './reader';

// A valid address (the system program); no wallet is involved.
const ADDRESS = '11111111111111111111111111111111';

type Read = typeof readWallet;

const NO_REPORT: LoadFeeReport = () => Promise.resolve(null);
const REPORT: LoadFeeReport = () => Promise.resolve(feeReport());

const RPC = 'https://rpc.example.invalid/?api-key=fake';
const ENDPOINT = 'Your RPC endpoint (optional)';

function fill(address: string, rpc: string = RPC): void {
  fireEvent.change(screen.getByLabelText('Solana address'), { target: { value: address } });
  fireEvent.change(screen.getByLabelText(ENDPOINT), { target: { value: rpc } });
  fireEvent.click(screen.getByRole('button', { name: 'Read' }));
}

function computed(position: string): PositionOutcome {
  const r = reading(position);
  return { reading: r, result: resultAgainstHold(r, [deposit(r)]) };
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('App', () => {
  it('refuses an invalid address without reading', () => {
    const read = vi.fn<Read>();
    render(<App loadReport={NO_REPORT} read={read} />);
    fill('not-an-address');
    expect(screen.getByText('Not a Solana address.')).toBeDefined();
    expect(read).not.toHaveBeenCalled();
  });

  it('reads through the relay on the page origin when no endpoint is given', async () => {
    const read = vi.fn<Read>(() => Promise.resolve([]));
    render(<App loadReport={NO_REPORT} read={read} />);
    expect(screen.getByLabelText<HTMLInputElement>(ENDPOINT).value).toBe('');
    fill(ADDRESS, '');
    await waitFor(() => {
      expect(read).toHaveBeenCalledWith(
        ADDRESS,
        expect.objectContaining({ kind: 'relay', url: `${window.location.origin}/rpc` }),
        expect.anything(),
      );
    });
  });

  it('refuses an endpoint that is not https', () => {
    const read = vi.fn<Read>();
    render(<App loadReport={NO_REPORT} read={read} />);
    fill(ADDRESS, 'http://rpc.example.invalid');
    expect(screen.getByText('The endpoint must be an https:// address.')).toBeDefined();
    expect(read).not.toHaveBeenCalled();
  });

  it('shows a card per position, with failed positions on their own', async () => {
    const failed: PositionOutcome = {
      reading: reading('b'),
      error: new UnsupportedHistoryError('b', 'liquidity was withdrawn'),
    };
    const read = vi.fn<Read>(() => Promise.resolve([computed('a'), failed]));
    render(<App loadReport={NO_REPORT} read={read} />);
    fill(ADDRESS);

    await screen.findByText('2 open positions');
    // −8 SOL on a 1000 SOL hold (fixtures: 990 + 2 − 1000): −0.80%.
    // Once as the headline and once as the total of the card's sum.
    expect(screen.getAllByText('\u22128.00 SOL')).toHaveLength(2);
    expect(screen.getByText('\u22120.80% of the hold value')).toBeDefined();
    expect(screen.getByText('Liquidity was withdrawn; not supported yet.')).toBeDefined();
    expect(screen.getByText(/1 history event$/)).toBeDefined();
    expect(read).toHaveBeenCalledWith(
      ADDRESS,
      { kind: 'own', url: RPC },
      expect.objectContaining({ signal: expect.any(AbortSignal) as AbortSignal }),
    );
  });

  it('labels a price above the range after the upper bound', async () => {
    const above = reading('a', 1180);
    render(
      <App
        read={() =>
          Promise.resolve([{ reading: above, result: resultAgainstHold(above, [deposit(above)]) }])
        }
      />,
    );
    fill(ADDRESS);
    await screen.findByText('1 open position');
    const labels = [...document.querySelectorAll('.range-labels span')].map((el) => el.textContent);
    expect(labels).toEqual([
      '900.00 · \u221223.73%',
      '\u22126.78% · 1,100.00',
      '1,180.00 SOL per WBTC',
    ]);
  });

  it('says so when the address has no open position', async () => {
    render(<App loadReport={NO_REPORT} read={() => Promise.resolve([])} />);
    fill(ADDRESS);
    await screen.findByText('No open Orca positions found for this address.');
  });

  it('shows a fixed message when the read fails', async () => {
    render(
      <App loadReport={NO_REPORT} read={() => Promise.reject(new TypeError('fetch failed'))} />,
    );
    fill(ADDRESS);
    expect((await screen.findByRole('alert')).textContent).toContain(ENDPOINT_MESSAGE);
  });

  it('shows progress, and nothing once cancelled', async () => {
    let finish: (outcomes: readonly PositionOutcome[]) => void = () => undefined;
    const read: Read = (_wallet, _rpc, options) => {
      options?.onProgress?.({
        stage: 'history',
        positions: 3,
        current: 2,
        transactionsRead: 31,
        transactionsListed: 50,
      });
      return new Promise((resolve) => {
        finish = resolve;
      });
    };
    render(<App loadReport={NO_REPORT} read={read} />);
    fill(ADDRESS);
    await screen.findByText('Reading history of position 2 of 3');
    expect(screen.getByText('31 of 50 transactions')).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    finish([computed('a')]);
    await waitFor(() => {
      expect(screen.queryByText('Reading history of position 2 of 3')).toBeNull();
    });
    expect(screen.queryByText('1 open position')).toBeNull();
  });

  it('keeps the address out of the URL, storage and console', async () => {
    const before = window.location.href;
    const logged = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined),
    );
    render(<App loadReport={NO_REPORT} read={() => Promise.resolve([computed('a')])} />);
    fill(ADDRESS);
    await screen.findByText('1 open position');

    expect(window.location.href).toBe(before);
    expect(window.location.href).not.toContain(ADDRESS);
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    for (const spy of logged) {
      expect(JSON.stringify(spy.mock.calls)).not.toContain(ADDRESS);
    }
  });

  it('says so when the fee report is not available', async () => {
    render(<App loadReport={NO_REPORT} read={vi.fn<Read>()} />);
    await screen.findByText('The fee report is not available.');
  });

  it('shows the fee report and links each tracked position to its pool', async () => {
    // pool-a is tracked, pool-b is not; pool-c's position failed and gets no link.
    const failed: PositionOutcome = {
      reading: reading('c'),
      error: new UnsupportedHistoryError('c', 'liquidity was withdrawn'),
    };
    render(
      <App
        loadReport={REPORT}
        read={() => Promise.resolve([computed('a'), computed('b'), failed])}
      />,
    );
    await screen.findByText('Computed 19 Dec 2026, 06:00 UTC · snapshots 27 Nov – 19 Dec');
    expect(screen.getByText(/^Not measured:/).textContent).toBe(
      'Not measured: 0.3% · pool…ol-z (no active liquidity), 1% · pool…ol-y (no reference prices), ' +
        '2% · pool…ol-x (fewer than two snapshots), 0.01% · pool…ol-w (no active liquidity or no reference prices).',
    );
    // Nobody's position yet: every pool detail is closed.
    expect(document.querySelector('details[open]')).toBeNull();

    fill(ADDRESS);
    await screen.findByText('3 open positions');

    const links = screen.getAllByRole('link', { name: 'Pool fees against divergence' });
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['#pool-pool-a']);
    expect(
      screen.getAllByText('This pool is not tracked for fees against divergence'),
    ).toHaveLength(1);

    const detail = document.getElementById('pool-pool-a');
    expect(detail?.hasAttribute('open')).toBe(true);
    // Range 900–1100 (fixtures): ln(1100 / 900) / 2 = 0.100.
    expect(detail?.textContent).toContain('Your position: log half-width 0.100');
    expect(detail?.textContent).toContain('1 interval skipped');
    expect(screen.getByText('Yours')).toBeDefined();
    const row = [...(detail?.querySelectorAll('tbody tr') ?? [])].map((tr) => tr.textContent);
    expect(row).toEqual(['0.100.410%0.205%0.205%', '0.200.210%0.105%0.105%']);
  });
});
