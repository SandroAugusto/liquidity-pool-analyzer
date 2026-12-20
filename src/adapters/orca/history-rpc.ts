/**
 * Live {@link SolanaHistoryPort} over Solana JSON-RPC. Only read methods are
 * used: `getSignaturesForAddress` and `getTransaction` (ADR-0008).
 *
 * Transactions are requested with `encoding: 'json'`: every instruction comes
 * back raw (program index, account indexes, base58 data), so the adapter
 * decodes them itself instead of trusting the RPC's own parser.
 */

import {
  address,
  createSolanaRpc,
  createSolanaRpcFromTransport,
  getBase58Encoder,
  signature as toSignature,
} from '@solana/kit';
import type { RpcTransport } from '@solana/kit';

import { InvalidTransactionError } from '../../positions/index.js';
import { MAX_SIGNATURES_PER_CALL } from './history-port.js';
import type {
  RawInstruction,
  RawTokenBalance,
  RawTransaction,
  SignatureInfo,
  SolanaHistoryPort,
} from './history-port.js';

/** Commitment for every read: confirmed by a supermajority, not yet finalised. */
const COMMITMENT = 'confirmed';

/**
 * Newest transaction version requested. Mainnet carries version 1
 * transactions, and the RPC refuses to return one (error -32015) to a request
 * that caps the version at 0, so a single v1 transaction in a position's
 * history would make the whole history unreadable.
 *
 * `@solana/kit` 5.5 types the parameter as `'legacy' | 0` (v1 postdates it,
 * and kit stays at 5.x per ADR-0004), hence the cast. The `json` shape read
 * here is the same in v1: static account keys, instructions with
 * `stackHeight`, and `loadedAddresses` (empty, as v1 has no lookup tables).
 * A version newer than this is still refused by the RPC, loudly.
 */
const MAX_TRANSACTION_VERSION = 1 as unknown as 0;

type ReadRpc = ReturnType<typeof createSolanaRpc>;

/** A history port reading from the RPC endpoint at `url`. */
export function createRpcHistoryPort(url: string): SolanaHistoryPort {
  return historyPortFromRpc(createSolanaRpc(url));
}

/**
 * A history port over a custom transport: the browser UI's paced, session-carrying
 * transport, and tests that exercise the real RPC client offline.
 */
export function createRpcHistoryPortFromTransport(transport: RpcTransport): SolanaHistoryPort {
  return historyPortFromRpc(createSolanaRpcFromTransport(transport));
}

/** An instruction as the `json` encoding returns it: indexes into the account list. */
interface CompiledInstruction {
  readonly programIdIndex: number;
  readonly accounts: readonly number[];
  readonly data: string;
  readonly stackHeight?: number | null;
}

function historyPortFromRpc(rpc: ReadRpc): SolanaHistoryPort {
  const base58 = getBase58Encoder();
  return {
    async getSignatures(target, before): Promise<readonly SignatureInfo[]> {
      const response = await rpc
        .getSignaturesForAddress(address(target), {
          limit: MAX_SIGNATURES_PER_CALL,
          commitment: COMMITMENT,
          ...(before === undefined ? {} : { before: toSignature(before) }),
        })
        .send();
      return response.map((entry) => ({
        signature: entry.signature,
        slot: entry.slot,
        unixTimeSeconds: entry.blockTime === null ? null : Number(entry.blockTime),
        failed: entry.err !== null,
      }));
    },

    async getTransaction(sig): Promise<RawTransaction | null> {
      const tx = await rpc
        .getTransaction(toSignature(sig), {
          encoding: 'json',
          maxSupportedTransactionVersion: MAX_TRANSACTION_VERSION,
          commitment: COMMITMENT,
        })
        .send();
      if (tx === null) {
        return null;
      }
      const meta = tx.meta;
      if (meta === null) {
        throw new InvalidTransactionError(sig, 'the RPC returned no transaction status');
      }
      const keys: string[] = [
        ...tx.transaction.message.accountKeys,
        // Static keys, then lookup-table keys: writable before readonly (the
        // order instruction account indexes refer to).
        ...meta.loadedAddresses.writable,
        ...meta.loadedAddresses.readonly,
      ];
      const resolve = (index: number): string => {
        const key = keys[index];
        if (key === undefined) {
          throw new InvalidTransactionError(sig, `account index ${String(index)} out of range`);
        }
        return key;
      };
      const decode = (ix: CompiledInstruction): Omit<RawInstruction, 'children'> => ({
        programAddress: resolve(ix.programIdIndex),
        accounts: ix.accounts.map(resolve),
        data: Uint8Array.from(base58.encode(ix.data)),
      });

      // `null` means the node did not record inner instructions, not that there
      // were none (that is `[]`). Without them a collect's transfers are unknown.
      if (meta.innerInstructions === null || meta.innerInstructions === undefined) {
        throw new InvalidTransactionError(sig, 'inner instructions were not recorded');
      }
      const inner = new Map<number, readonly CompiledInstruction[]>();
      for (const group of meta.innerInstructions) {
        inner.set(group.index, group.instructions);
      }
      const instructions = tx.transaction.message.instructions.map((ix, index) =>
        withChildren(sig, decode(ix), inner.get(index) ?? [], decode),
      );

      const balances = new Map<string, RawTokenBalance>();
      for (const b of [...(meta.preTokenBalances ?? []), ...(meta.postTokenBalances ?? [])]) {
        const account = resolve(b.accountIndex);
        balances.set(account, { account, mint: b.mint, decimals: b.uiTokenAmount.decimals });
      }

      return {
        signature: sig,
        slot: tx.slot,
        unixTimeSeconds: tx.blockTime === null ? null : Number(tx.blockTime),
        failed: meta.err !== null,
        instructions,
        tokenBalances: [...balances.values()],
      };
    },
  };
}

/**
 * Rebuilds the call tree of one top-level instruction from the flat list of
 * instructions it invoked, using each one's `stackHeight` (the top level is 1).
 *
 * Without `stackHeight` the tree cannot be rebuilt, and attributing a token
 * transfer to the wrong instruction is exactly how a liquidity withdrawal
 * would be counted as collected fees; such a transaction is refused.
 */
function withChildren(
  sig: string,
  top: Omit<RawInstruction, 'children'>,
  flat: readonly CompiledInstruction[],
  decode: (ix: CompiledInstruction) => Omit<RawInstruction, 'children'>,
): RawInstruction {
  interface Node {
    readonly ix: Omit<RawInstruction, 'children'>;
    readonly children: Node[];
    readonly height: number;
  }
  const root: Node = { ix: top, children: [], height: 1 };
  const stack: Node[] = [root];
  for (const ix of flat) {
    const height = ix.stackHeight;
    if (height === undefined || height === null) {
      throw new InvalidTransactionError(sig, 'an inner instruction has no stackHeight');
    }
    while (stack.length > 0 && (stack[stack.length - 1]?.height ?? 0) >= height) {
      stack.pop();
    }
    const parent = stack[stack.length - 1];
    if (parent?.height !== height - 1) {
      throw new InvalidTransactionError(
        sig,
        `inner instruction at stack height ${String(height)} has no caller`,
      );
    }
    const node: Node = { ix: decode(ix), children: [], height };
    parent.children.push(node);
    stack.push(node);
  }
  const freeze = (node: Node): RawInstruction => ({
    ...node.ix,
    children: node.children.map(freeze),
  });
  return freeze(root);
}
