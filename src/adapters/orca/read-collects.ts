/**
 * Reads the fee collections of an Orca Whirlpool position from its
 * transaction history (ADR-0008). Read-only: nothing here builds or signs
 * anything.
 *
 * A collection is a `collect_fees` or `collect_fees_v2` instruction for the
 * position, wherever it sits in the transaction (top level or invoked by
 * another program). Its amounts are the token transfers that instruction
 * itself made from the pool's vaults to the owner's accounts — not the vault
 * balance change of the transaction, which also moves on a liquidity
 * withdrawal or a swap in the same transaction.
 */

import {
  COLLECT_FEES_DISCRIMINATOR,
  COLLECT_FEES_V2_DISCRIMINATOR,
  WHIRLPOOL_PROGRAM_ADDRESS,
  parseCollectFeesInstruction,
  parseCollectFeesV2Instruction,
} from '@orca-so/whirlpools-client';
import { AccountRole, address } from '@solana/kit';

import { InvalidTransactionError } from '../../positions/index.js';
import type { CollectReading, PositionReading } from '../../positions/index.js';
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
 * Every fee collection of the position in `reading`, oldest first, read from
 * the position account's full transaction history. Failed transactions are
 * skipped. Throws {@link InvalidTransactionError} when a transaction is not
 * returned or cannot be attributed unambiguously: an incomplete history would
 * understate the collected fees without saying so.
 *
 * Only the position account in `reading` is scanned; collections from an
 * earlier position (closed and reopened elsewhere) are not included.
 */
export async function readCollects(
  port: SolanaHistoryPort,
  reading: PositionReading,
): Promise<readonly CollectReading[]> {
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

  const collects: CollectReading[] = [];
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
      const collect = parseCollect(ix);
      if (collect?.position !== reading.source.position) {
        continue;
      }
      if (collect.whirlpool !== reading.source.pool) {
        throw new InvalidTransactionError(
          tx.signature,
          `collect for the position names pool ${collect.whirlpool}, expected ${reading.source.pool}`,
        );
      }
      collects.push({
        source: reading.source,
        signature: tx.signature,
        slot: tx.slot,
        unixTimeSeconds: tx.unixTimeSeconds,
        amounts: paidOut(tx, ix, collect, reading),
      });
    }
  }
  return collects;
}

/** Accounts of a collect instruction that the reader needs. */
interface Collect {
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

/** The collect's accounts, or `null` if `ix` is not a Whirlpool collect. */
function parseCollect(ix: RawInstruction): Collect | null {
  if (ix.programAddress !== WHIRLPOOL_PROGRAM_ADDRESS) {
    return null;
  }
  const instruction = {
    programAddress: WHIRLPOOL_PROGRAM_ADDRESS,
    accounts: ix.accounts.map((a) => ({ address: address(a), role: AccountRole.READONLY })),
    data: ix.data,
  };
  if (startsWith(ix.data, COLLECT_FEES_DISCRIMINATOR)) {
    const { accounts: a } = parseCollectFeesInstruction(instruction);
    return {
      whirlpool: a.whirlpool.address,
      position: a.position.address,
      ownerA: a.tokenOwnerAccountA.address,
      vaultA: a.tokenVaultA.address,
      ownerB: a.tokenOwnerAccountB.address,
      vaultB: a.tokenVaultB.address,
    };
  }
  if (startsWith(ix.data, COLLECT_FEES_V2_DISCRIMINATOR)) {
    const { accounts: a } = parseCollectFeesV2Instruction(instruction);
    return {
      whirlpool: a.whirlpool.address,
      position: a.position.address,
      ownerA: a.tokenOwnerAccountA.address,
      vaultA: a.tokenVaultA.address,
      ownerB: a.tokenOwnerAccountB.address,
      vaultB: a.tokenVaultB.address,
    };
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
 * Tokens the collect itself transferred from each vault to its owner account.
 * Only the collect's own invocations count. A leg with no transfer paid
 * nothing; more than one transfer for a leg is refused as ambiguous.
 */
function paidOut(
  tx: RawTransaction,
  ix: RawInstruction,
  collect: Collect,
  reading: PositionReading,
): CollectReading['amounts'] {
  const transfers = ix.children.map(parseTransfer).filter((t): t is Transfer => t !== null);
  const leg = (vault: string, owner: string): { raw: bigint; mint: string; decimals: number } => {
    const balance = tx.tokenBalances.find((b) => b.account === vault);
    if (balance === undefined) {
      throw new InvalidTransactionError(tx.signature, `no token balance entry for vault ${vault}`);
    }
    const matching = transfers.filter((t) => t.source === vault && t.destination === owner);
    if (matching.length > 1) {
      throw new InvalidTransactionError(
        tx.signature,
        `collect made ${String(matching.length)} transfers from vault ${vault}`,
      );
    }
    const transfer = matching[0];
    if (
      transfer?.checked !== undefined &&
      (transfer.checked.mint !== balance.mint || transfer.checked.decimals !== balance.decimals)
    ) {
      throw new InvalidTransactionError(
        tx.signature,
        `transfer from vault ${vault} disagrees with its mint`,
      );
    }
    return { raw: transfer?.amountRaw ?? 0n, mint: balance.mint, decimals: balance.decimals };
  };
  const a = leg(collect.vaultA, collect.ownerA);
  const b = leg(collect.vaultB, collect.ownerB);

  const { base, quote } = reading.pair;
  const baseIsA = a.mint === base.mint && b.mint === quote.mint;
  const baseIsB = b.mint === base.mint && a.mint === quote.mint;
  if (!baseIsA && !baseIsB) {
    throw new InvalidTransactionError(
      tx.signature,
      `collect vaults hold ${a.mint} / ${b.mint}, not the pair ${base.mint} / ${quote.mint}`,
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
