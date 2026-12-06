# ADR-0008: Reading fee collections from transaction history

- **Status:** Proposed
- **Date:** 2026-12-06

## Context

A position's result against holding needs the fees it has earned: those still owed
(read from account state, ADR-0004) and those already collected. Collected fees leave
no trace in the position account; after a collect, `fee_owed_a/b` drop to zero. The
only on-chain record is the transaction that collected them.

Until now the collected amounts were kept by hand outside the repository and updated
after each collect. That is the error-prone step: a missed collect understates the
result without any sign that it does.

Three facts about collect transactions shape the reader:

1. A collect can share a transaction with a liquidity withdrawal. The usual close flow
   is `collect_fees`, `decrease_liquidity`, `close_position` in one transaction, and
   both the collect and the withdrawal transfer from the same vaults to the same owner
   accounts. The vaults' balance change, or the set of all vault-to-owner transfers,
   is fees **plus capital**.
2. A collect can be invoked by another program (a router or a wallet's helper), so it
   is not always a top-level instruction.
3. The SOL leg is usually paid into a temporary wrapped-SOL account that is closed in
   the same transaction, so the owner's token balance tables may not show it at all.

## Decision

**A second read-only port, `SolanaHistoryPort`**, with two methods:
`getSignatures(address, before?)` (`getSignaturesForAddress`, ≤ 1000 per call) and
`getTransaction(signature)` (`getTransaction`, `encoding: 'json'`). It is separate from
`SolanaReadPort`: account state is read at one slot; history is a list of confirmed
past facts with no such constraint, and the state port's recorded fixtures stay
unchanged.

**Transaction versions up to 1.** Mainnet carries version 1 transactions, and the
RPC refuses to return one to a request capped at version 0, which would make a
position's whole history unreadable. `getTransaction` asks for
`maxSupportedTransactionVersion: 1`. `@solana/kit` 5.5 types the parameter as
`'legacy' | 0`, so the value is cast; kit stays at 5.x (ADR-0004). The `json` fields
the reader uses have the same shape in v1. A newer version is refused by the RPC, and
that error stops the read rather than skipping the transaction.

**Attribution by call tree.** The live port rebuilds each top-level instruction's tree
of invoked instructions from the inner instructions' `stackHeight`. A collect's amounts
are the SPL `transfer` / `transferChecked` instructions that **the collect itself**
invoked, from each vault to its owner account. A transaction whose inner instructions
lack `stackHeight` is refused (`InvalidTransactionError`): without the tree, a
withdrawal could be attributed to the collect.

**Decoding.** Whirlpool `collect_fees` and `collect_fees_v2` are recognised by their
discriminators and parsed with `parseCollectFeesInstruction` /
`parseCollectFeesV2Instruction` from `@orca-so/whirlpools-client` (read-side, allowed
by lint). The two SPL Token transfer layouts (tag 3: u64 amount; tag 12: u64 amount,
u8 decimals) are decoded in the adapter. Mint and decimals of each vault come from the
transaction's token balance tables; vaults always appear there.

**What a collect reading is.** `CollectReading`: the tokens the collect paid, in token
units, oriented to the pair of the `PositionReading` it was read for, with signature,
slot and block time. What the owner did afterwards (a swap of the collected tokens) is
not followed: it is a trading decision, not a result of providing liquidity, and it
cannot be attributed reliably once tokens mix with the rest of a wallet.

**Fail loudly on an incomplete history.** A listed transaction the RPC does not return,
a collect naming another pool, two transfers from one vault in one collect, a vault
without a balance entry, vaults of another pair or decimals that disagree with the
pair: each is an `InvalidTransactionError`, never a skipped collect.

## Consequences

- Collected fees are computed, not typed in. A consumer marks them to market or values
  them at collect time as it chooses; the reading carries the token amounts and the
  time.
- The whole history of the position account is read on every call: one
  `getTransaction` per transaction that touched it. Position accounts see few
  transactions (open, liquidity changes, collects, close), so this stays small; a
  position with heavy history would need a cache, which is a later decision.
- Only the given position account is scanned. Collects of an earlier position (closed
  and reopened as a new account) are not included; `reset_position_range` keeps the
  account, so its collects are.
- Rewards (`collect_reward`) are not read, consistent with ADR-0004 (rewards are not
  read in state either).
- No fixture recorder exists for the history port yet; its tests use synthetic
  transactions in the RPC's documented shapes.
- Lint does not see which RPC methods a port calls; adding a method to either port
  remains a review item (SECURITY.md).

## Amendment (2026-12-06): liquidity changes

Fees collected and then put back into the position are counted twice if only
collections are read: once as collected, once in the position's value. Telling
reinvested fees from new capital needs the liquidity changes as well.

- `readPositionEvents` reads, with the same call-tree attribution, `collect`
  (as above), `increaseLiquidity` (`increase_liquidity`, `increase_liquidity_v2`,
  `increase_liquidity_by_token_amounts_v2`: owner → vault transfers) and
  `decreaseLiquidity` (`decrease_liquidity`, `decrease_liquidity_v2`: vault → owner
  transfers). `readCollects` is now its `collect` events.
- `reposition_liquidity_v2` moves tokens both ways within one instruction and is
  refused (`InvalidTransactionError`) rather than split into a guessed pair of
  events.
- Whether added tokens came from collected fees or from elsewhere is not on chain.
  The events say what moved; the accounting rule is the consumer's.

## Alternatives considered

- **Vault or owner balance deltas.** Simplest, and wrong whenever a collect shares a
  transaction with a withdrawal or a swap through the same pool (fact 1); the owner's
  wrapped-SOL account often does not survive the transaction (fact 3).
- **All vault-to-owner transfers in the transaction.** Correct for a lone collect,
  fees plus capital in the close flow. A draft written before this ADR did exactly
  this (JOURNAL, 2026-12-06).
- **`jsonParsed` encoding.** The RPC would decode token transfers, but the adapter would
  trust a second decoder for the figures it reports and still have to decode Whirlpool
  instructions itself. Raw `json` keeps one decoding path under test.
- **`@solana-program/token` for the transfer layouts.** A new dependency for two fixed
  layouts, in a namespace the lint config treats as an instruction-builder source.
- **Keeping the amounts by hand.** The status quo this replaces.
