/**
 * Reads the token movements of an Orca Whirlpool position from its transaction
 * history (ADR-0008): fee collections and liquidity added or removed.
 * Read-only: nothing here builds or signs anything.
 *
 * An event is one Whirlpool instruction for the position, wherever it sits in
 * the transaction (top level or invoked by another program):
 *
 * - `collect`: `collect_fees`, `collect_fees_v2`; tokens paid from the vaults to
 *   the owner.
 * - `increaseLiquidity`: `increase_liquidity`, `increase_liquidity_v2`,
 *   `increase_liquidity_by_token_amounts_v2`; tokens paid from the owner to the
 *   vaults.
 * - `decreaseLiquidity`: `decrease_liquidity`, `decrease_liquidity_v2`; tokens
 *   paid from the vaults to the owner.
 *
 * Amounts are the token transfers the instruction itself invoked, never the
 * transaction's balance changes: a close flow collects and withdraws in one
 * transaction, from the same vaults to the same accounts.
 * `reposition_liquidity_v2` moves tokens both ways in one instruction and is
 * refused rather than split.
 */

import {
  COLLECT_FEES_DISCRIMINATOR,
  COLLECT_FEES_V2_DISCRIMINATOR,
  DECREASE_LIQUIDITY_DISCRIMINATOR,
  DECREASE_LIQUIDITY_V2_DISCRIMINATOR,
  INCREASE_LIQUIDITY_BY_TOKEN_AMOUNTS_V2_DISCRIMINATOR,
  INCREASE_LIQUIDITY_DISCRIMINATOR,
  INCREASE_LIQUIDITY_V2_DISCRIMINATOR,
  REPOSITION_LIQUIDITY_V2_DISCRIMINATOR,
  WHIRLPOOL_PROGRAM_ADDRESS,
  parseCollectFeesInstruction,
  parseCollectFeesV2Instruction,
  parseDecreaseLiquidityInstruction,
  parseDecreaseLiquidityV2Instruction,
  parseIncreaseLiquidityByTokenAmountsV2Instruction,
  parseIncreaseLiquidityInstruction,
  parseIncreaseLiquidityV2Instruction,
} from '@orca-so/whirlpools-client';
import { AccountRole, address } from '@solana/kit';

import { InvalidTransactionError } from '../../positions/index.js';
import type { PositionEvent, PositionEventKind, PositionReading } from '../../positions/index.js';
import { toTokenAmounts } from './conversion.js';
import { MAX_SIGNATURES_PER_CALL } from './history-port.js';
import type { RawInstruction, RawTransaction, SolanaHistoryPort } from './history-port.js';

const TOKEN_PROGRAMS: ReadonlySet<string> = new Set([
  'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
]);

/** SPL Token instruction tags (same in Token-2022). */
const TRANSFER = 3;
const TRANSFER_CHECKED = 12;

/**
 * Every collection and liquidity change of the position in `reading`, oldest
 * first (in execution order within a transaction), read from the position
 * account's full transaction history. Failed transactions are skipped. Throws
 * {@link InvalidTransactionError} when a transaction is not returned or cannot
 * be attributed unambiguously: an incomplete history would misstate fees and
 * capital without saying so.
 *
 * Only the position account in `reading` is scanned; events of an earlier
 * position (closed and reopened elsewhere) are not included.
 */
export async function readPositionEvents(
  port: SolanaHistoryPort,
  reading: PositionReading,
): Promise<readonly PositionEvent[]> {
  const signatures = [];
  for (let before: string | undefined; ;) {
    const page = await port.getSignatures(reading.source.position, before);
    signatures.push(...page);
    const last = page[page.length - 1];
    if (page.length < MAX_SIGNATURES_PER_CALL || last === undefined) {
      break;
    }
    before = last.signature;
  }

  const events: PositionEvent[] = [];
  for (const entry of signatures.reverse()) {
    if (entry.failed) {
      continue;
    }
    const tx = await port.getTransaction(entry.signature);
    if (tx === null) {
      throw new InvalidTransactionError(entry.signature, 'not returned by the RPC');
    }
    if (tx.signature !== entry.signature) {
      throw new InvalidTransactionError(entry.signature, `the RPC returned ${tx.signature}`);
    }
    if (tx.failed) {
      continue;
    }
    for (const ix of walk(tx.instructions)) {
      const parsed = parseEvent(tx, ix);
      if (parsed?.position !== reading.source.position) {
        continue;
      }
      if (parsed.whirlpool !== reading.source.pool) {
        throw new InvalidTransactionError(
          tx.signature,
          `${parsed.kind} for the position names pool ${parsed.whirlpool}, expected ${reading.source.pool}`,
        );
      }
      events.push({
        kind: parsed.kind,
        source: reading.source,
        signature: tx.signature,
        slot: tx.slot,
        unixTimeSeconds: tx.unixTimeSeconds,
        amounts: moved(tx, ix, parsed, reading),
      });
    }
  }
  return events;
}

/** What the reader needs from a Whirlpool instruction for a position. */
interface ParsedEvent {
  readonly kind: PositionEventKind;
  readonly whirlpool: string;
  readonly position: string;
  readonly ownerA: string;
  readonly vaultA: string;
  readonly ownerB: string;
  readonly vaultB: string;
}

/** Depth-first, in execution order. */
function* walk(instructions: readonly RawInstruction[]): Generator<RawInstruction> {
  for (const ix of instructions) {
    yield ix;
    yield* walk(ix.children);
  }
}

function startsWith(data: Uint8Array, prefix: Uint8Array): boolean {
  return data.length >= prefix.length && prefix.every((byte, i) => data[i] === byte);
}

/** Account names shared by every instruction parsed here. */
interface EventAccounts {
  readonly whirlpool: { readonly address: string };
  readonly position: { readonly address: string };
  readonly tokenOwnerAccountA: { readonly address: string };
  readonly tokenVaultA: { readonly address: string };
  readonly tokenOwnerAccountB: { readonly address: string };
  readonly tokenVaultB: { readonly address: string };
}

type Parser = (instruction: {
  programAddress: typeof WHIRLPOOL_PROGRAM_ADDRESS;
  accounts: { address: ReturnType<typeof address>; role: AccountRole }[];
  data: Uint8Array;
}) => { accounts: EventAccounts };

const EVENTS: readonly (readonly [Uint8Array, PositionEventKind, Parser])[] = [
  [COLLECT_FEES_DISCRIMINATOR, 'collect', parseCollectFeesInstruction],
  [COLLECT_FEES_V2_DISCRIMINATOR, 'collect', parseCollectFeesV2Instruction],
  [INCREASE_LIQUIDITY_DISCRIMINATOR, 'increaseLiquidity', parseIncreaseLiquidityInstruction],
  [INCREASE_LIQUIDITY_V2_DISCRIMINATOR, 'increaseLiquidity', parseIncreaseLiquidityV2Instruction],
  [
    INCREASE_LIQUIDITY_BY_TOKEN_AMOUNTS_V2_DISCRIMINATOR,
    'increaseLiquidity',
    parseIncreaseLiquidityByTokenAmountsV2Instruction,
  ],
  [DECREASE_LIQUIDITY_DISCRIMINATOR, 'decreaseLiquidity', parseDecreaseLiquidityInstruction],
  [DECREASE_LIQUIDITY_V2_DISCRIMINATOR, 'decreaseLiquidity', parseDecreaseLiquidityV2Instruction],
];

/**
 * The event's kind and accounts, or `null` if `ix` is not one of the Whirlpool
 * instructions read here. A reposition is refused, whichever position it names:
 * its accounts are not decoded before refusing, so it cannot be told apart.
 */
function parseEvent(tx: RawTransaction, ix: RawInstruction): ParsedEvent | null {
  if (ix.programAddress !== WHIRLPOOL_PROGRAM_ADDRESS) {
    return null;
  }
  const instruction = {
    programAddress: WHIRLPOOL_PROGRAM_ADDRESS,
    accounts: ix.accounts.map((a) => ({ address: address(a), role: AccountRole.READONLY })),
    data: ix.data,
  };
  if (startsWith(ix.data, REPOSITION_LIQUIDITY_V2_DISCRIMINATOR)) {
    throw new InvalidTransactionError(
      tx.signature,
      'reposition_liquidity_v2 moves tokens both ways and is not read',
    );
  }
  for (const [discriminator, kind, parse] of EVENTS) {
    if (startsWith(ix.data, discriminator)) {
      const { accounts: a } = parse(instruction);
      return {
        kind,
        whirlpool: a.whirlpool.address,
        position: a.position.address,
        ownerA: a.tokenOwnerAccountA.address,
        vaultA: a.tokenVaultA.address,
        ownerB: a.tokenOwnerAccountB.address,
        vaultB: a.tokenVaultB.address,
      };
    }
  }
  return null;
}

/** A token transfer, in base units. */
interface Transfer {
  readonly source: string;
  readonly destination: string;
  readonly amountRaw: bigint;
  /** Mint and decimals, when the instruction states them (`transferChecked`). */
  readonly checked?: { readonly mint: string; readonly decimals: number };
}

/** Decodes an SPL Token / Token-2022 `transfer` or `transferChecked`; `null` for anything else. */
function parseTransfer(ix: RawInstruction): Transfer | null {
  if (!TOKEN_PROGRAMS.has(ix.programAddress)) {
    return null;
  }
  const view = new DataView(ix.data.buffer, ix.data.byteOffset, ix.data.byteLength);
  const [source, second, third] = ix.accounts;
  if (
    ix.data[0] === TRANSFER &&
    ix.data.length === 9 &&
    source !== undefined &&
    second !== undefined
  ) {
    return { source, destination: second, amountRaw: view.getBigUint64(1, true) };
  }
  if (
    ix.data[0] === TRANSFER_CHECKED &&
    ix.data.length === 10 &&
    source !== undefined &&
    second !== undefined &&
    third !== undefined
  ) {
    return {
      source,
      destination: third,
      amountRaw: view.getBigUint64(1, true),
      checked: { mint: second, decimals: view.getUint8(9) },
    };
  }
  return null;
}

/**
 * Tokens the instruction itself transferred between each vault and its owner
 * account: owner → vault for `increaseLiquidity`, vault → owner otherwise. Only
 * the instruction's own invocations count. A leg with no transfer moved
 * nothing; more than one transfer for a leg is refused as ambiguous.
 */
function moved(
  tx: RawTransaction,
  ix: RawInstruction,
  event: ParsedEvent,
  reading: PositionReading,
): PositionEvent['amounts'] {
  const intoVault = event.kind === 'increaseLiquidity';
  const transfers = ix.children.map(parseTransfer).filter((t): t is Transfer => t !== null);
  const leg = (vault: string, owner: string): { raw: bigint; mint: string; decimals: number } => {
    const balance = tx.tokenBalances.find((b) => b.account === vault);
    if (balance === undefined) {
      throw new InvalidTransactionError(tx.signature, `no token balance entry for vault ${vault}`);
    }
    const matching = transfers.filter((t) =>
      intoVault
        ? t.source === owner && t.destination === vault
        : t.source === vault && t.destination === owner,
    );
    if (matching.length > 1) {
      throw new InvalidTransactionError(
        tx.signature,
        `${event.kind} made ${String(matching.length)} transfers with vault ${vault}`,
      );
    }
    const transfer = matching[0];
    if (
      transfer?.checked !== undefined &&
      (transfer.checked.mint !== balance.mint || transfer.checked.decimals !== balance.decimals)
    ) {
      throw new InvalidTransactionError(
        tx.signature,
        `transfer with vault ${vault} disagrees with its mint`,
      );
    }
    return { raw: transfer?.amountRaw ?? 0n, mint: balance.mint, decimals: balance.decimals };
  };
  const a = leg(event.vaultA, event.ownerA);
  const b = leg(event.vaultB, event.ownerB);

  const { base, quote } = reading.pair;
  const baseIsA = a.mint === base.mint && b.mint === quote.mint;
  const baseIsB = b.mint === base.mint && a.mint === quote.mint;
  if (!baseIsA && !baseIsB) {
    throw new InvalidTransactionError(
      tx.signature,
      `${event.kind} vaults hold ${a.mint} / ${b.mint}, not the pair ${base.mint} / ${quote.mint}`,
    );
  }
  const [decimalsBase, decimalsQuote] = baseIsA
    ? [a.decimals, b.decimals]
    : [b.decimals, a.decimals];
  if (decimalsBase !== base.decimals || decimalsQuote !== quote.decimals) {
    throw new InvalidTransactionError(tx.signature, 'vault decimals disagree with the pair');
  }
  return toTokenAmounts(a.raw, b.raw, { baseIsA, decimalsA: a.decimals, decimalsB: b.decimals });
}
