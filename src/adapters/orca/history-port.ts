/**
 * The adapter's way to read an account's transaction history (ADR-0008).
 * Read-only by construction: it lists the signatures of transactions that
 * touched an address and fetches confirmed transactions, nothing else.
 *
 * Kept apart from {@link SolanaReadPort}: account state and transaction
 * history are different questions with different consistency rules (a state
 * read is pinned to one slot; history is a list of past, confirmed facts), and
 * the recorded fixtures of the state port stay as they are.
 */

/** One entry of an address's transaction history, as listed by the RPC. */
export interface SignatureInfo {
  readonly signature: string;
  readonly slot: bigint;
  /** Block time in Unix seconds; `null` when the RPC does not know it. */
  readonly unixTimeSeconds: number | null;
  /** The transaction failed on chain; its instructions had no effect. */
  readonly failed: boolean;
}

/**
 * One instruction with the instructions it invoked (CPIs) as `children`, in
 * execution order. Accounts are resolved to addresses, including those loaded
 * from address lookup tables.
 */
export interface RawInstruction {
  readonly programAddress: string;
  readonly accounts: readonly string[];
  readonly data: Uint8Array;
  readonly children: readonly RawInstruction[];
}

/** Mint and decimals of a token account that the transaction touched. */
export interface RawTokenBalance {
  readonly account: string;
  readonly mint: string;
  readonly decimals: number;
}

/** A confirmed transaction, reduced to what a history reader needs. */
export interface RawTransaction {
  readonly signature: string;
  readonly slot: bigint;
  /** Block time in Unix seconds; `null` when the RPC does not know it. */
  readonly unixTimeSeconds: number | null;
  readonly failed: boolean;
  /** Top-level instructions, each with its tree of invoked instructions. */
  readonly instructions: readonly RawInstruction[];
  /** Every token account in the pre- and post-balance tables, once. */
  readonly tokenBalances: readonly RawTokenBalance[];
}

export interface SolanaHistoryPort {
  /**
   * Up to {@link MAX_SIGNATURES_PER_CALL} transactions that touched `address`,
   * newest first, starting after `before` when given.
   */
  getSignatures(address: string, before?: string): Promise<readonly SignatureInfo[]>;

  /** The confirmed transaction, or `null` when the RPC does not return it. */
  getTransaction(signature: string): Promise<RawTransaction | null>;
}

/** RPC limit for `getSignaturesForAddress`. */
export const MAX_SIGNATURES_PER_CALL = 1000;
