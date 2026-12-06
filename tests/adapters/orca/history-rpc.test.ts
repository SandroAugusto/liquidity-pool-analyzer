/**
 * The live history port, through the real `@solana/kit` RPC client, over a fake
 * transport. Response bodies follow the JSON-RPC shapes documented by Solana
 * for `getSignaturesForAddress` and `getTransaction` with `encoding: 'json'`;
 * every address, signature and amount in them is synthetic.
 */

import { getBase58Decoder } from '@solana/kit';
import type { RpcTransport } from '@solana/kit';
import { describe, expect, it } from 'vitest';

import { createRpcHistoryPortFromTransport } from '../../../src/adapters/orca/history-rpc.js';
import { InvalidTransactionError } from '../../../src/positions/index.js';
import { MINT, TOKEN_PROGRAM, fakeAddress } from './synthetic-chain.js';

interface Request {
  readonly method: string;
  readonly params: readonly unknown[];
}

function fakeTransport(respond: (request: Request) => unknown): {
  transport: RpcTransport;
  requests: Request[];
} {
  const requests: Request[] = [];
  const transport = (async ({ payload }: { payload: unknown }) => {
    const request = payload as Request & { id: number };
    requests.push(request);
    return Promise.resolve({ jsonrpc: '2.0', id: request.id, result: respond(request) });
  }) as RpcTransport;
  return { transport, requests };
}

const base58 = getBase58Decoder();

/** A well-formed, made-up transaction signature. */
function fakeSignature(byte: number): string {
  return base58.decode(new Uint8Array(64).fill(byte));
}

const SIG = fakeSignature(1);
const PROGRAM = fakeAddress(40);
const CALLEE = fakeAddress(41);
const SOURCE = fakeAddress(42);
const DESTINATION = fakeAddress(43);
const LOOKED_UP = fakeAddress(44);

interface Compiled {
  programIdIndex: number;
  accounts: number[];
  data: string;
  stackHeight?: number | null | undefined;
}

function compiled(
  programIdIndex: number,
  accounts: number[],
  bytes: number[],
  stackHeight?: number | null,
): Compiled {
  return { programIdIndex, accounts, data: base58.decode(Uint8Array.from(bytes)), stackHeight };
}

/**
 * Account list: 0 PROGRAM, 1 CALLEE, 2 TOKEN_PROGRAM, 3 SOURCE (static), then
 * 4 DESTINATION (lookup table, writable) and 5 LOOKED_UP (lookup table, readonly).
 */
function transactionResult(
  inner: Compiled[] | null,
  overrides: { meta?: unknown; err?: unknown } = {},
): unknown {
  return {
    slot: 500,
    blockTime: 1_700_000_000,
    version: 0,
    transaction: {
      signatures: [SIG],
      message: {
        accountKeys: [PROGRAM, CALLEE, TOKEN_PROGRAM, SOURCE],
        header: {
          numRequiredSignatures: 1,
          numReadonlySignedAccounts: 0,
          numReadonlyUnsignedAccounts: 2,
        },
        recentBlockhash: fakeAddress(45),
        instructions: [compiled(0, [3, 4], [7]), compiled(1, [], [8])],
        addressTableLookups: [],
      },
    },
    meta:
      overrides.meta !== undefined
        ? overrides.meta
        : {
            err: overrides.err ?? null,
            fee: 5000,
            preBalances: [],
            postBalances: [],
            // `null` is how the RPC says inner instructions were not recorded.
            innerInstructions: inner === null ? null : [{ index: 0, instructions: inner }],
            loadedAddresses: { writable: [DESTINATION], readonly: [LOOKED_UP] },
            preTokenBalances: [
              {
                accountIndex: 3,
                mint: MINT.SOL,
                uiTokenAmount: {
                  amount: '5',
                  decimals: 9,
                  uiAmount: 5e-9,
                  uiAmountString: '0.000000005',
                },
              },
            ],
            postTokenBalances: [
              {
                accountIndex: 3,
                mint: MINT.SOL,
                uiTokenAmount: { amount: '0', decimals: 9, uiAmount: 0, uiAmountString: '0' },
              },
              {
                accountIndex: 4,
                mint: MINT.SOL,
                uiTokenAmount: {
                  amount: '5',
                  decimals: 9,
                  uiAmount: 5e-9,
                  uiAmountString: '0.000000005',
                },
              },
            ],
            logMessages: [],
            rewards: [],
            status: { Ok: null },
          },
  };
}

describe('createRpcHistoryPortFromTransport', () => {
  it('lists signatures with the page size, commitment and cursor, mapping time and failure', async () => {
    const { transport, requests } = fakeTransport(() => [
      {
        signature: fakeSignature(2),
        slot: 9,
        blockTime: 1_700_000_001,
        err: null,
        memo: null,
        confirmationStatus: 'confirmed',
      },
      {
        signature: fakeSignature(3),
        slot: 8,
        blockTime: null,
        err: { InstructionError: [0, 'Custom'] },
        memo: null,
        confirmationStatus: 'finalized',
      },
    ]);
    const port = createRpcHistoryPortFromTransport(transport);

    const page = await port.getSignatures(SOURCE, SIG);

    expect(page).toEqual([
      { signature: fakeSignature(2), slot: 9n, unixTimeSeconds: 1_700_000_001, failed: false },
      { signature: fakeSignature(3), slot: 8n, unixTimeSeconds: null, failed: true },
    ]);
    expect(requests).toMatchObject([
      {
        method: 'getSignaturesForAddress',
        params: [SOURCE, { limit: 1000, commitment: 'confirmed', before: SIG }],
      },
    ]);

    await port.getSignatures(SOURCE);
    expect(requests[1]?.params[1]).toEqual({ limit: 1000, commitment: 'confirmed' });
  });

  it('resolves lookup-table accounts, rebuilds the call tree and merges token balances', async () => {
    // Top-level 0 invokes CALLEE (height 2), which invokes a token transfer (height 3);
    // then top-level 0 invokes the token program directly again (height 2).
    const { transport, requests } = fakeTransport(() =>
      transactionResult([
        compiled(1, [5], [1], 2),
        compiled(2, [3, 4], [3, 5, 0, 0, 0, 0, 0, 0, 0], 3),
        compiled(2, [3, 4], [3, 1, 0, 0, 0, 0, 0, 0, 0], 2),
      ]),
    );

    const tx = await createRpcHistoryPortFromTransport(transport).getTransaction(SIG);

    expect(requests[0]).toMatchObject({
      method: 'getTransaction',
      params: [
        SIG,
        { encoding: 'json', maxSupportedTransactionVersion: 1, commitment: 'confirmed' },
      ],
    });
    expect(tx).toEqual({
      signature: SIG,
      slot: 500n,
      unixTimeSeconds: 1_700_000_000,
      failed: false,
      instructions: [
        {
          programAddress: PROGRAM,
          accounts: [SOURCE, DESTINATION],
          data: Uint8Array.from([7]),
          children: [
            {
              programAddress: CALLEE,
              accounts: [LOOKED_UP],
              data: Uint8Array.from([1]),
              children: [
                {
                  programAddress: TOKEN_PROGRAM,
                  accounts: [SOURCE, DESTINATION],
                  data: Uint8Array.from([3, 5, 0, 0, 0, 0, 0, 0, 0]),
                  children: [],
                },
              ],
            },
            {
              programAddress: TOKEN_PROGRAM,
              accounts: [SOURCE, DESTINATION],
              data: Uint8Array.from([3, 1, 0, 0, 0, 0, 0, 0, 0]),
              children: [],
            },
          ],
        },
        { programAddress: CALLEE, accounts: [], data: Uint8Array.from([8]), children: [] },
      ],
      tokenBalances: [
        { account: SOURCE, mint: MINT.SOL, decimals: 9 },
        { account: DESTINATION, mint: MINT.SOL, decimals: 9 },
      ],
    });
  });

  it('reads a version 1 transaction, which the RPC refuses to a client capped at version 0', async () => {
    // Shape of a mainnet v1 response (December 2026): no addressTableLookups, a
    // transactionConfig, top-level instructions carrying stackHeight 1, and empty
    // loadedAddresses. Like the RPC, the fake answers -32015 when the request's
    // version cap is below 1.
    const v1 = {
      slot: 600,
      blockTime: 1_700_000_100,
      version: 1,
      transactionIndex: 3,
      transaction: {
        signatures: [SIG],
        message: {
          accountKeys: [PROGRAM, TOKEN_PROGRAM, SOURCE, DESTINATION],
          header: {
            numRequiredSignatures: 1,
            numReadonlySignedAccounts: 0,
            numReadonlyUnsignedAccounts: 2,
          },
          recentBlockhash: fakeAddress(45),
          transactionConfig: { computeUnitLimit: 200_000 },
          instructions: [compiled(0, [2, 3], [7], 1)],
        },
      },
      meta: {
        err: null,
        fee: 5000,
        computeUnitsConsumed: 1000,
        costUnits: 1500,
        preBalances: [],
        postBalances: [],
        innerInstructions: [
          { index: 0, instructions: [compiled(1, [2, 3], [3, 9, 0, 0, 0, 0, 0, 0, 0], 2)] },
        ],
        loadedAddresses: { writable: [], readonly: [] },
        preTokenBalances: [],
        postTokenBalances: [],
        logMessages: [],
        rewards: [],
        status: { Ok: null },
      },
    };
    const requests: Request[] = [];
    const transport = (async ({ payload }: { payload: unknown }) => {
      const request = payload as Request & { id: number };
      requests.push(request);
      const cap = (request.params[1] as { maxSupportedTransactionVersion?: number })
        .maxSupportedTransactionVersion;
      return Promise.resolve(
        cap === undefined || cap < 1
          ? {
              jsonrpc: '2.0',
              id: request.id,
              error: { code: -32015, message: 'Transaction version (1) is not supported' },
            }
          : { jsonrpc: '2.0', id: request.id, result: v1 },
      );
    }) as RpcTransport;

    const tx = await createRpcHistoryPortFromTransport(transport).getTransaction(SIG);

    expect(tx).toEqual({
      signature: SIG,
      slot: 600n,
      unixTimeSeconds: 1_700_000_100,
      failed: false,
      instructions: [
        {
          programAddress: PROGRAM,
          accounts: [SOURCE, DESTINATION],
          data: Uint8Array.from([7]),
          children: [
            {
              programAddress: TOKEN_PROGRAM,
              accounts: [SOURCE, DESTINATION],
              data: Uint8Array.from([3, 9, 0, 0, 0, 0, 0, 0, 0]),
              children: [],
            },
          ],
        },
      ],
      tokenBalances: [],
    });
  });

  it('reports a failed transaction and a transaction the RPC does not have', async () => {
    const failed = fakeTransport(() =>
      transactionResult([], { err: { InstructionError: [0, 'Custom'] } }),
    );
    await expect(
      createRpcHistoryPortFromTransport(failed.transport).getTransaction(SIG),
    ).resolves.toMatchObject({
      failed: true,
    });

    const missing = fakeTransport(() => null);
    await expect(
      createRpcHistoryPortFromTransport(missing.transport).getTransaction(SIG),
    ).resolves.toBeNull();
  });

  it.each([
    ['no transaction status', transactionResult([], { meta: null }), 'no transaction status'],
    // Unrecorded inner instructions are not "no transfers": read as an empty
    // tree, a collect would report zero fees (review of #9).
    [
      'inner instructions that were not recorded',
      transactionResult(null),
      'inner instructions were not recorded',
    ],
    [
      'an inner instruction without stackHeight',
      transactionResult([compiled(1, [], [1])]),
      'no stackHeight',
    ],
    [
      'an inner instruction whose caller is missing',
      transactionResult([compiled(1, [], [1], 3)]),
      'has no caller',
    ],
    [
      'an account index out of range',
      transactionResult([compiled(1, [6], [1], 2)]),
      'out of range',
    ],
  ])('refuses %s', async (_label, result, message) => {
    const { transport } = fakeTransport(() => result);

    const read = createRpcHistoryPortFromTransport(transport).getTransaction(SIG);

    await expect(read).rejects.toThrow(InvalidTransactionError);
    await expect(read).rejects.toThrow(message);
  });
});
