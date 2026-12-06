/**
 * Collections and liquidity changes read from a synthetic transaction history.
 *
 * Every position, account, amount and signature here is made up. Account orders
 * are those of `@orca-so/whirlpools-client` 7.0.0 (`increase_liquidity` and
 * `decrease_liquidity`: 11 accounts; their v2 forms and
 * `increase_liquidity_by_token_amounts_v2`: 15). Instruction data are the
 * discriminator plus zeroed arguments of the right length; the reader uses only
 * the accounts. Expected amounts are raw integers over 10^decimals, by hand.
 */

import {
  COLLECT_FEES_DISCRIMINATOR,
  DECREASE_LIQUIDITY_V2_DISCRIMINATOR,
  INCREASE_LIQUIDITY_BY_TOKEN_AMOUNTS_V2_DISCRIMINATOR,
  INCREASE_LIQUIDITY_DISCRIMINATOR,
  INCREASE_LIQUIDITY_V2_DISCRIMINATOR,
  OPEN_POSITION_WITH_TOKEN_EXTENSIONS_DISCRIMINATOR,
  REPOSITION_LIQUIDITY_V2_DISCRIMINATOR,
  WHIRLPOOL_PROGRAM_ADDRESS,
} from '@orca-so/whirlpools-client';
import { describe, expect, it } from 'vitest';

import { readCollects, readPositionEvents } from '../../../src/adapters/orca/index.js';
import type {
  RawInstruction,
  RawTransaction,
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
const OWNER = fakeAddress(23);
// In WBTC/SOL, SOL is token A (mint byte order), so vault A holds SOL.
const VAULT_SOL = fakeAddress(24);
const VAULT_WBTC = fakeAddress(25);
const OWNER_SOL = fakeAddress(26);
const OWNER_WBTC = fakeAddress(27);
const MEMO = fakeAddress(29);
const POSITION_TOKEN = fakeAddress(30);
const TICK_LOWER = fakeAddress(31);
const TICK_UPPER = fakeAddress(32);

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

const BALANCES = [
  { account: VAULT_SOL, mint: MINT.SOL, decimals: 9 },
  { account: VAULT_WBTC, mint: MINT.WBTC, decimals: 8 },
];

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
  return ix(TOKEN_PROGRAM, [source, destination, OWNER], u64(3, amount));
}

function transferChecked(
  source: string,
  mint: string,
  destination: string,
  amount: bigint,
  decimals: number,
): RawInstruction {
  return ix(TOKEN_2022_PROGRAM, [source, mint, destination, OWNER], u64(12, amount, [decimals]));
}

const data = (discriminator: Uint8Array, argumentBytes: number): Uint8Array =>
  Uint8Array.from([...discriminator, ...new Uint8Array(argumentBytes)]);

/** 11 accounts: whirlpool, token program, authority, position, position token, owner A/B, vault A/B, tick arrays. */
function v1(discriminator: Uint8Array, children: readonly RawInstruction[]): RawInstruction {
  return ix(
    WHIRLPOOL_PROGRAM_ADDRESS,
    [
      POOL,
      TOKEN_PROGRAM,
      OWNER,
      POSITION,
      POSITION_TOKEN,
      OWNER_SOL,
      OWNER_WBTC,
      VAULT_SOL,
      VAULT_WBTC,
      TICK_LOWER,
      TICK_UPPER,
    ],
    data(discriminator, 32),
    children,
  );
}

/** 15 accounts: whirlpool, token programs A/B, memo, authority, position, position token, mints A/B, owner A/B, vault A/B, tick arrays. */
function v2(
  discriminator: Uint8Array,
  argumentBytes: number,
  children: readonly RawInstruction[],
): RawInstruction {
  return ix(
    WHIRLPOOL_PROGRAM_ADDRESS,
    [
      POOL,
      TOKEN_2022_PROGRAM,
      TOKEN_2022_PROGRAM,
      MEMO,
      OWNER,
      POSITION,
      POSITION_TOKEN,
      MINT.SOL,
      MINT.WBTC,
      OWNER_SOL,
      OWNER_WBTC,
      VAULT_SOL,
      VAULT_WBTC,
      TICK_LOWER,
      TICK_UPPER,
    ],
    data(discriminator, argumentBytes),
    children,
  );
}

// increase_liquidity_by_token_amounts_v2: method enum tag + 48 bytes, then `None`.
const byTokenAmounts = (children: readonly RawInstruction[]): RawInstruction =>
  v2(INCREASE_LIQUIDITY_BY_TOKEN_AMOUNTS_V2_DISCRIMINATOR, 1 + 48 + 1, children);
// increase_liquidity_v2 / decrease_liquidity_v2: u128 + u64 + u64, then `None`.
const increaseV2 = (children: readonly RawInstruction[]): RawInstruction =>
  v2(INCREASE_LIQUIDITY_V2_DISCRIMINATOR, 33, children);
const decreaseV2 = (children: readonly RawInstruction[]): RawInstruction =>
  v2(DECREASE_LIQUIDITY_V2_DISCRIMINATOR, 33, children);

function collect(children: readonly RawInstruction[]): RawInstruction {
  return ix(
    WHIRLPOOL_PROGRAM_ADDRESS,
    [
      POOL,
      OWNER,
      POSITION,
      POSITION_TOKEN,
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

function tx(n: number, instructions: readonly RawInstruction[]): RawTransaction {
  return {
    signature: `sig-${String(n)}`,
    slot: BigInt(100 + n),
    unixTimeSeconds: 1_000_000 + n,
    failed: false,
    instructions,
    tokenBalances: BALANCES,
  };
}

function history(txs: readonly RawTransaction[]): SolanaHistoryPort {
  return {
    getSignatures: (_address, before) =>
      Promise.resolve(
        before === undefined
          ? [...txs].reverse().map((t) => ({
              signature: t.signature,
              slot: t.slot,
              unixTimeSeconds: t.unixTimeSeconds,
              failed: false,
            }))
          : [],
      ),
    getTransaction: (signature) =>
      Promise.resolve(txs.find((t) => t.signature === signature) ?? null),
  };
}

// Open (9 SOL + 0.004 WBTC), collect (0.25 SOL + 0.00012345 WBTC), reinvest the
// WBTC (0.00012), then close: collect (0.01 SOL, nothing in WBTC) and withdraw
// (9.5 SOL + 0.003 WBTC) in one transaction.
const LIFECYCLE = [
  tx(1, [
    ix(
      WHIRLPOOL_PROGRAM_ADDRESS,
      [POSITION],
      data(OPEN_POSITION_WITH_TOKEN_EXTENSIONS_DISCRIMINATOR, 9),
    ),
    byTokenAmounts([
      transferChecked(OWNER_SOL, MINT.SOL, VAULT_SOL, 9_000_000_000n, 9),
      transferChecked(OWNER_WBTC, MINT.WBTC, VAULT_WBTC, 400_000n, 8),
    ]),
  ]),
  tx(2, [
    collect([
      transfer(VAULT_SOL, OWNER_SOL, 250_000_000n),
      transfer(VAULT_WBTC, OWNER_WBTC, 12_345n),
    ]),
  ]),
  tx(3, [increaseV2([transferChecked(OWNER_WBTC, MINT.WBTC, VAULT_WBTC, 12_000n, 8)])]),
  tx(4, [
    collect([transfer(VAULT_SOL, OWNER_SOL, 10_000_000n)]),
    decreaseV2([
      transferChecked(VAULT_SOL, MINT.SOL, OWNER_SOL, 9_500_000_000n, 9),
      transferChecked(VAULT_WBTC, MINT.WBTC, OWNER_WBTC, 300_000n, 8),
    ]),
  ]),
];

describe('readPositionEvents', () => {
  it('reads opening, collecting, reinvesting and closing, each with its own transfers', async () => {
    const events = await readPositionEvents(history(LIFECYCLE), READING);

    expect(events.map((e) => [e.kind, e.signature, e.amounts])).toEqual([
      ['increaseLiquidity', 'sig-1', { base: 0.004, quote: 9 }],
      ['collect', 'sig-2', { base: 0.00012345, quote: 0.25 }],
      ['increaseLiquidity', 'sig-3', { base: 0.00012, quote: 0 }],
      ['collect', 'sig-4', { base: 0, quote: 0.01 }],
      ['decreaseLiquidity', 'sig-4', { base: 0.003, quote: 9.5 }],
    ]);
    expect(events[0]).toMatchObject({
      source: READING.source,
      slot: 101n,
      unixTimeSeconds: 1_000_001,
    });
  });

  it('keeps readCollects to the collections', async () => {
    const collects = await readCollects(history(LIFECYCLE), READING);
    expect(collects.map((c) => [c.signature, c.amounts])).toEqual([
      ['sig-2', { base: 0.00012345, quote: 0.25 }],
      ['sig-4', { base: 0, quote: 0.01 }],
    ]);
    expect(collects[0]).not.toHaveProperty('kind');
  });

  it('reads an increase in the owner-to-vault direction only', async () => {
    // increase_liquidity (v1) with a refund-like vault→owner transfer that must not count.
    const events = await readPositionEvents(
      history([
        tx(1, [
          v1(INCREASE_LIQUIDITY_DISCRIMINATOR, [
            transfer(OWNER_SOL, VAULT_SOL, 2_000_000_000n),
            transfer(VAULT_WBTC, OWNER_WBTC, 5n),
          ]),
        ]),
      ]),
      READING,
    );
    expect(events.map((e) => [e.kind, e.amounts])).toEqual([
      ['increaseLiquidity', { base: 0, quote: 2 }],
    ]);
  });

  it('refuses a reposition instead of splitting it', async () => {
    const reposition = ix(
      WHIRLPOOL_PROGRAM_ADDRESS,
      [POOL, POSITION],
      data(REPOSITION_LIQUIDITY_V2_DISCRIMINATOR, 0),
    );
    const read = readPositionEvents(history([tx(1, [reposition])]), READING);
    await expect(read).rejects.toThrow(InvalidTransactionError);
    await expect(read).rejects.toThrow('reposition_liquidity_v2');
  });

  it('refuses two transfers between the owner and one vault in one increase', async () => {
    const read = readPositionEvents(
      history([
        tx(1, [
          increaseV2([
            transferChecked(OWNER_SOL, MINT.SOL, VAULT_SOL, 1n, 9),
            transferChecked(OWNER_SOL, MINT.SOL, VAULT_SOL, 1n, 9),
          ]),
        ]),
      ]),
      READING,
    );
    await expect(read).rejects.toThrow('increaseLiquidity made 2 transfers');
  });
});
