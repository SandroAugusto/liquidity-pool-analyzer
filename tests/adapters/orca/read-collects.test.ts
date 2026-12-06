/**
 * Fee collections read from a synthetic transaction history.
 *
 * Every position, account, amount and signature here is made up. Instruction
 * layouts are the protocol's: Whirlpool `collect_fees` / `collect_fees_v2`
 * account order (from `@orca-so/whirlpools-client` 7.0.0) and SPL Token
 * `transfer` (tag 3, u64 LE) / `transferChecked` (tag 12, u64 LE, u8 decimals).
 * Expected token amounts are the raw integers divided by 10^decimals by hand.
 */

import {
  COLLECT_FEES_DISCRIMINATOR,
  COLLECT_FEES_V2_DISCRIMINATOR,
  DECREASE_LIQUIDITY_DISCRIMINATOR,
  WHIRLPOOL_PROGRAM_ADDRESS,
} from '@orca-so/whirlpools-client';
import { describe, expect, it } from 'vitest';

import { MAX_SIGNATURES_PER_CALL, readCollects } from '../../../src/adapters/orca/index.js';
import type {
  RawInstruction,
  RawTransaction,
  SignatureInfo,
  SolanaHistoryPort,
} from '../../../src/adapters/orca/index.js';
import {
  createPosition,
  createRange,
  quotePerBase,
  tokenAmounts,
} from '../../../src/math/index.js';
import { InvalidTransactionError } from '../../../src/positions/index.js';
import type { PositionReading } from '../../../src/positions/index.js';
import { MINT, TOKEN_2022_PROGRAM, TOKEN_PROGRAM, fakeAddress } from './synthetic-chain.js';

const POOL = fakeAddress(20);
const POSITION = fakeAddress(21);
const OTHER_POSITION = fakeAddress(22);
const OWNER = fakeAddress(23);
// In WBTC/SOL, SOL is token A (mint byte order), so vault A holds SOL.
const VAULT_SOL = fakeAddress(24);
const VAULT_WBTC = fakeAddress(25);
const OWNER_SOL = fakeAddress(26);
const OWNER_WBTC = fakeAddress(27);
const ROUTER = fakeAddress(28);
const MEMO = fakeAddress(29);

const READING: PositionReading = {
  source: { protocol: 'orca-whirlpool', pool: POOL, position: POSITION },
  pair: { base: { mint: MINT.WBTC, decimals: 8 }, quote: { mint: MINT.SOL, decimals: 9 } },
  position: createPosition(1, createRange(quotePerBase(700), quotePerBase(900))),
  price: quotePerBase(800),
  amounts: tokenAmounts(0, 0),
  feesOwed: tokenAmounts(0, 0),
  feeRate: 0.0005,
  slot: 1n,
};

const BALANCE_SOL = { account: VAULT_SOL, mint: MINT.SOL, decimals: 9 };
const BALANCES = [BALANCE_SOL, { account: VAULT_WBTC, mint: MINT.WBTC, decimals: 8 }];

function sig(n: number): string {
  return `sig-${String(n)}`;
}

function ix(
  programAddress: string,
  accounts: readonly string[],
  data: Uint8Array,
  children: readonly RawInstruction[] = [],
): RawInstruction {
  return { programAddress, accounts, data, children };
}

function u64(tag: number, amount: bigint, tail: readonly number[] = []): Uint8Array {
  const data = new Uint8Array(9 + tail.length);
  data[0] = tag;
  new DataView(data.buffer).setBigUint64(1, amount, true);
  data.set(tail, 9);
  return data;
}

function transfer(source: string, destination: string, amount: bigint): RawInstruction {
  return ix(TOKEN_PROGRAM, [source, destination, POOL], u64(3, amount));
}

function transferChecked(
  source: string,
  mint: string,
  destination: string,
  amount: bigint,
  decimals: number,
): RawInstruction {
  return ix(TOKEN_2022_PROGRAM, [source, mint, destination, POOL], u64(12, amount, [decimals]));
}

/** `collect_fees` accounts: whirlpool, authority, position, position token account, owner A, vault A, owner B, vault B, token program. */
function collectV1(
  position: string,
  children: readonly RawInstruction[],
  pool: string = POOL,
): RawInstruction {
  return ix(
    WHIRLPOOL_PROGRAM_ADDRESS,
    [
      pool,
      OWNER,
      position,
      fakeAddress(30),
      OWNER_SOL,
      VAULT_SOL,
      OWNER_WBTC,
      VAULT_WBTC,
      TOKEN_PROGRAM,
    ],
    COLLECT_FEES_DISCRIMINATOR,
    children,
  );
}

/** `collect_fees_v2` adds both mints, a token program per side and the memo program; data has `remainingAccountsInfo: None`. */
function collectV2(children: readonly RawInstruction[]): RawInstruction {
  return ix(
    WHIRLPOOL_PROGRAM_ADDRESS,
    [
      POOL,
      OWNER,
      POSITION,
      fakeAddress(30),
      MINT.SOL,
      MINT.WBTC,
      OWNER_SOL,
      VAULT_SOL,
      OWNER_WBTC,
      VAULT_WBTC,
      TOKEN_2022_PROGRAM,
      TOKEN_2022_PROGRAM,
      MEMO,
    ],
    Uint8Array.from([...COLLECT_FEES_V2_DISCRIMINATOR, 0]),
    children,
  );
}

function tx(
  n: number,
  instructions: readonly RawInstruction[],
  extra: Partial<RawTransaction> = {},
): RawTransaction {
  return {
    signature: sig(n),
    slot: BigInt(100 + n),
    unixTimeSeconds: 1_000_000 + n,
    failed: false,
    instructions,
    tokenBalances: BALANCES,
    ...extra,
  };
}

/** An in-memory history: `txs` oldest first; listings are served newest first, in pages. */
function history(
  txs: readonly RawTransaction[],
  listedFailed: ReadonlySet<string> = new Set(),
): {
  port: SolanaHistoryPort;
  befores: (string | undefined)[];
} {
  const newestFirst: SignatureInfo[] = [...txs].reverse().map((t) => ({
    signature: t.signature,
    slot: t.slot,
    unixTimeSeconds: t.unixTimeSeconds,
    failed: listedFailed.has(t.signature),
  }));
  const befores: (string | undefined)[] = [];
  const port: SolanaHistoryPort = {
    getSignatures(address, before) {
      expect(address).toBe(POSITION);
      befores.push(before);
      const start =
        before === undefined ? 0 : newestFirst.findIndex((s) => s.signature === before) + 1;
      return Promise.resolve(newestFirst.slice(start, start + MAX_SIGNATURES_PER_CALL));
    },
    getTransaction(signature) {
      return Promise.resolve(txs.find((t) => t.signature === signature) ?? null);
    },
  };
  return { port, befores };
}

const PAID = [
  transfer(VAULT_SOL, OWNER_SOL, 250_000_000n),
  transfer(VAULT_WBTC, OWNER_WBTC, 12_345n),
];

describe('readCollects', () => {
  it('reads a top-level collect_fees and orients it to the pair (WBTC base is token B)', async () => {
    const { port } = history([tx(1, [collectV1(POSITION, PAID)])]);

    const collects = await readCollects(port, READING);

    expect(collects).toEqual([
      {
        source: READING.source,
        signature: sig(1),
        slot: 101n,
        unixTimeSeconds: 1_000_001,
        // 12345 / 10^8 WBTC, 250000000 / 10^9 SOL
        amounts: { base: 0.00012345, quote: 0.25 },
      },
    ]);
  });

  it('counts only the collect’s own transfers when the same transaction withdraws liquidity', async () => {
    // Close flow: collect, then decrease_liquidity paying out from the same vaults
    // to the same owner accounts. Counting the vault change (or every transfer)
    // would report 10.25 SOL and 0.01012345 WBTC of fees.
    const decrease = ix(
      WHIRLPOOL_PROGRAM_ADDRESS,
      [
        POOL,
        TOKEN_PROGRAM,
        OWNER,
        POSITION,
        fakeAddress(30),
        OWNER_SOL,
        OWNER_WBTC,
        VAULT_SOL,
        VAULT_WBTC,
        fakeAddress(31), // tick array lower
        fakeAddress(32), // tick array upper
      ],
      Uint8Array.from([...DECREASE_LIQUIDITY_DISCRIMINATOR, ...new Uint8Array(32)]),
      [
        transfer(VAULT_SOL, OWNER_SOL, 10_000_000_000n),
        transfer(VAULT_WBTC, OWNER_WBTC, 1_000_000n),
      ],
    );
    const { port } = history([tx(1, [collectV1(POSITION, PAID), decrease])]);

    const [collect] = await readCollects(port, READING);

    expect(collect?.amounts).toEqual({ base: 0.00012345, quote: 0.25 });
  });

  it('finds a collect invoked by another program and reads collect_fees_v2 with transferChecked', async () => {
    const viaRouter = ix(ROUTER, [], new Uint8Array([1]), [
      collectV1(POSITION, [transfer(VAULT_SOL, OWNER_SOL, 1n)]),
    ]);
    const v2 = collectV2([
      ix(MEMO, [], new Uint8Array([0])),
      transferChecked(VAULT_SOL, MINT.SOL, OWNER_SOL, 3_000_000_000n, 9),
      transferChecked(VAULT_WBTC, MINT.WBTC, OWNER_WBTC, 7n, 8),
    ]);
    const { port } = history([tx(1, [viaRouter]), tx(2, [v2])]);

    const collects = await readCollects(port, READING);

    // A leg without a transfer paid nothing: 1 lamport of SOL and 0 WBTC.
    expect(collects.map((c) => c.amounts)).toEqual([
      { base: 0, quote: 1e-9 },
      { base: 7e-8, quote: 3 },
    ]);
  });

  it('skips failed transactions, other instructions and collects of other positions', async () => {
    const failedOnChain = tx(2, [collectV1(POSITION, PAID)], { failed: true });
    const { port } = history(
      [
        tx(1, [ix(WHIRLPOOL_PROGRAM_ADDRESS, [], new Uint8Array([9, 9]))]),
        failedOnChain,
        tx(3, [collectV1(POSITION, PAID)]),
        tx(4, [collectV1(OTHER_POSITION, PAID), transfer(VAULT_SOL, OWNER_SOL, 5n)]),
      ],
      new Set([sig(3)]),
    );

    await expect(readCollects(port, READING)).resolves.toEqual([]);
  });

  it('pages through the whole history and returns collects oldest first', async () => {
    const txs = Array.from({ length: MAX_SIGNATURES_PER_CALL + 2 }, (_, i) =>
      tx(i, i === 0 || i === MAX_SIGNATURES_PER_CALL + 1 ? [collectV1(POSITION, PAID)] : []),
    );
    const { port, befores } = history(txs);

    const collects = await readCollects(port, READING);

    expect(collects.map((c) => c.signature)).toEqual([sig(0), sig(MAX_SIGNATURES_PER_CALL + 1)]);
    // Newest first: the first page ends at the 1000th newest, i.e. tx 2.
    expect(befores).toEqual([undefined, sig(2)]);
  });

  it.each([
    ['a listed transaction the RPC does not return', [], 'not returned by the RPC'],
    [
      'a collect naming another pool',
      [tx(1, [collectV1(POSITION, PAID, fakeAddress(31))])],
      'expected',
    ],
    [
      'two transfers from one vault',
      [tx(1, [collectV1(POSITION, [...PAID, transfer(VAULT_SOL, OWNER_SOL, 1n)])])],
      '2 transfers',
    ],
    [
      'a vault missing from the balance table',
      [tx(1, [collectV1(POSITION, PAID)], { tokenBalances: BALANCES.slice(1) })],
      'no token balance entry',
    ],
    [
      'vaults of another pair',
      [
        tx(1, [collectV1(POSITION, PAID)], {
          tokenBalances: [BALANCE_SOL, { account: VAULT_WBTC, mint: MINT.USDC, decimals: 6 }],
        }),
      ],
      'not the pair',
    ],
    [
      'vault decimals that disagree with the pair',
      [
        tx(1, [collectV1(POSITION, PAID)], {
          tokenBalances: [BALANCE_SOL, { account: VAULT_WBTC, mint: MINT.WBTC, decimals: 6 }],
        }),
      ],
      'decimals disagree',
    ],
    [
      'a transferChecked naming another mint',
      [tx(1, [collectV2([transferChecked(VAULT_WBTC, MINT.USDC, OWNER_WBTC, 7n, 8)])])],
      'disagrees with its mint',
    ],
  ] as const)('refuses %s', async (_label, txs, message) => {
    const listed = txs.length === 0 ? [tx(1, [])] : txs;
    const { port } = history(listed);
    const served: SolanaHistoryPort =
      txs.length === 0 ? { ...port, getTransaction: () => Promise.resolve(null) } : port;

    const read = readCollects(served, READING);

    await expect(read).rejects.toThrow(InvalidTransactionError);
    await expect(read).rejects.toThrow(message);
  });

  it('refuses a transaction other than the one requested', async () => {
    const { port } = history([tx(1, [])]);
    const served: SolanaHistoryPort = {
      ...port,
      getTransaction: () => Promise.resolve(tx(9, [collectV1(POSITION, PAID)])),
    };

    await expect(readCollects(served, READING)).rejects.toThrow(`the RPC returned ${sig(9)}`);
  });
});
