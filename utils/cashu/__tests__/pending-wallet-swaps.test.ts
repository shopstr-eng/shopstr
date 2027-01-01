/** @jest-environment jsdom */
import {
  OutputData,
  type Proof,
  type SerializedOutputData,
  type Wallet as CashuWallet,
} from "@cashu/cashu-ts";
import { storage, STORAGE_KEYS } from "@/utils/storage";
import {
  dismissPendingWalletSwap,
  getPendingWalletSwaps,
  getQuarantinedSwapProofKeys,
  reconcilePendingWalletSwaps,
  recordPendingWalletSwap,
} from "../pending-wallet-swaps";

const mkProof = (secret: string, amount = 100): Proof =>
  ({
    id: "keyset-1",
    amount,
    secret,
    C: `C-${secret}`,
  }) as unknown as Proof;

const mkSerializedOutput = (
  b_: string,
  amount = "100"
): SerializedOutputData => ({
  blindedMessage: { amount, B_: b_, id: "keyset-1" },
  blindingFactor: "123",
  secret: `out-${b_}`,
});

describe("pending-wallet-swaps", () => {
  const OWNER_A = "a".repeat(64);
  const OWNER_B = "b".repeat(64);
  const MINT_URL = "https://mint.example";

  beforeEach(() => {
    window.localStorage.clear();
    jest.restoreAllMocks();
  });

  it("refuses to record without ownerPubkey, empty proofs, or proofs lacking proofKey", () => {
    expect(() =>
      recordPendingWalletSwap({
        mintUrl: MINT_URL,
        amount: 100,
        ownerPubkey: "",
        quarantinedProofs: [mkProof("s1")],
        errorMessage: "ambiguous",
      })
    ).toThrow(/without an owner identity/);

    expect(() =>
      recordPendingWalletSwap({
        mintUrl: MINT_URL,
        amount: 100,
        ownerPubkey: OWNER_A,
        quarantinedProofs: [],
        errorMessage: "ambiguous",
      })
    ).toThrow(/empty pending wallet swap/);

    expect(() =>
      recordPendingWalletSwap({
        mintUrl: MINT_URL,
        amount: 100,
        ownerPubkey: OWNER_A,
        quarantinedProofs: [{ id: "k", amount: 10 } as unknown as Proof],
        errorMessage: "ambiguous",
      })
    ).toThrow(/without a secret or commitment/);

    expect(getPendingWalletSwaps()).toEqual([]);
  });

  it("enforces ownerPubkey isolation during reconcilePendingWalletSwaps", async () => {
    const proofA = mkProof("secret-a", 100);
    const proofB = mkProof("secret-b", 200);
    recordPendingWalletSwap({
      mintUrl: MINT_URL,
      amount: 100,
      ownerPubkey: OWNER_A,
      quarantinedProofs: [proofA],
      errorMessage: "unknown",
    });
    recordPendingWalletSwap({
      mintUrl: MINT_URL,
      amount: 200,
      ownerPubkey: OWNER_B,
      quarantinedProofs: [proofB],
      errorMessage: "unknown",
    });

    const wallet = {
      checkProofsStates: jest.fn().mockResolvedValue([{ state: "UNSPENT" }]),
    } as unknown as CashuWallet;

    const result = await reconcilePendingWalletSwaps({
      ownerPubkey: OWNER_B,
      mintUrl: MINT_URL,
      wallet,
    });

    expect(result).toEqual({
      restored: 1,
      restoredSats: 200,
      recoveredOutputs: 0,
      recoveredOutputSats: 0,
      spentUnrecovered: 0,
      spentUnrecoveredSats: 0,
      keptPending: 0,
    });
    expect(wallet.checkProofsStates).toHaveBeenCalledTimes(1);
    expect(wallet.checkProofsStates).toHaveBeenCalledWith([proofB]);
    expect(storage.getJson<Proof[]>(STORAGE_KEYS.TOKENS, [])).toEqual([proofB]);
    expect(getPendingWalletSwaps().map((r) => r.ownerPubkey)).toEqual([
      OWNER_A,
    ]);
  });

  it("restores UNSPENT proofs, heals pre-existing duplicates, and clears the record", async () => {
    const proof = mkProof("secret-dup", 150);
    storage.setJson(STORAGE_KEYS.TOKENS, [proof, proof]);
    recordPendingWalletSwap({
      mintUrl: MINT_URL,
      amount: 150,
      ownerPubkey: OWNER_A,
      quarantinedProofs: [proof],
      errorMessage: "unknown",
    });

    const wallet = {
      checkProofsStates: jest.fn().mockResolvedValue([{ state: "UNSPENT" }]),
    } as unknown as CashuWallet;

    const result = await reconcilePendingWalletSwaps({
      ownerPubkey: OWNER_A,
      mintUrl: MINT_URL,
      wallet,
    });

    expect(result).toEqual({
      restored: 1,
      restoredSats: 150,
      recoveredOutputs: 0,
      recoveredOutputSats: 0,
      spentUnrecovered: 0,
      spentUnrecoveredSats: 0,
      keptPending: 0,
    });
    expect(storage.getJson<Proof[]>(STORAGE_KEYS.TOKENS, [])).toEqual([proof]);
    expect(getPendingWalletSwaps()).toEqual([]);
  });

  it("keeps the quarantine record if storage.setJson fails read-back verification", async () => {
    const proof = mkProof("secret-fail-write", 100);
    recordPendingWalletSwap({
      mintUrl: MINT_URL,
      amount: 100,
      ownerPubkey: OWNER_A,
      quarantinedProofs: [proof],
      errorMessage: "unknown",
    });

    const setJsonSpy = jest.spyOn(storage, "setJson").mockImplementation(() => {
      // Simulate storage quota failure leaving TOKENS unchanged.
    });

    const wallet = {
      checkProofsStates: jest.fn().mockResolvedValue([{ state: "UNSPENT" }]),
    } as unknown as CashuWallet;

    const result = await reconcilePendingWalletSwaps({
      ownerPubkey: OWNER_A,
      mintUrl: MINT_URL,
      wallet,
    });

    expect(result.keptPending).toBe(1);
    expect(result.restored).toBe(0);
    expect(getPendingWalletSwaps({ ownerPubkey: OWNER_A })).toHaveLength(1);
    setJsonSpy.mockRestore();
  });

  it("retains SPENT records without outputs as spent_unrecovered with exact spentAmount while keeping PENDING records", async () => {
    const spentProof = mkProof("secret-spent", 100);
    const pendingProof = mkProof("secret-pending", 200);
    recordPendingWalletSwap({
      swapId: "swap-spent",
      mintUrl: MINT_URL,
      amount: 100,
      ownerPubkey: OWNER_A,
      quarantinedProofs: [spentProof],
      errorMessage: "unknown",
    });
    recordPendingWalletSwap({
      swapId: "swap-pending",
      mintUrl: MINT_URL,
      amount: 200,
      ownerPubkey: OWNER_A,
      quarantinedProofs: [pendingProof],
      errorMessage: "unknown",
    });

    const wallet = {
      checkProofsStates: jest
        .fn()
        .mockResolvedValueOnce([{ state: "SPENT" }])
        .mockResolvedValueOnce([{ state: "PENDING" }]),
    } as unknown as CashuWallet;

    const result = await reconcilePendingWalletSwaps({
      ownerPubkey: OWNER_A,
      mintUrl: MINT_URL,
      wallet,
    });

    expect(result).toEqual({
      restored: 0,
      restoredSats: 0,
      recoveredOutputs: 0,
      recoveredOutputSats: 0,
      spentUnrecovered: 1,
      spentUnrecoveredSats: 100,
      keptPending: 1,
    });
    expect(storage.getJson<Proof[]>(STORAGE_KEYS.TOKENS, [])).toEqual([]);
    const remaining = getPendingWalletSwaps({ ownerPubkey: OWNER_A });
    expect(remaining).toHaveLength(2);
    const spentRecord = remaining.find((r) => r.swapId === "swap-spent")!;
    expect(spentRecord.status).toBe("spent_unrecovered");
    expect(spentRecord.spentAmount).toBe(100);
    // spent_unrecovered keys remain quarantined from reloads until dismissed
    expect(getQuarantinedSwapProofKeys(OWNER_A).has("secret-spent")).toBe(true);

    expect(dismissPendingWalletSwap("swap-spent", OWNER_B)).toBe(false);
    expect(dismissPendingWalletSwap("swap-spent", OWNER_A)).toBe(true);
    expect(
      getPendingWalletSwaps({ ownerPubkey: OWNER_A }).map((r) => r.swapId)
    ).toEqual(["swap-pending"]);
  });

  it("restores UNSPENT proofs immediately even when sibling proofs are PENDING or SPENT", async () => {
    const unspentProof = mkProof("mixed-unspent", 500);
    const pendingProof = mkProof("mixed-pending", 10);
    const spentProof = mkProof("mixed-spent", 20);
    recordPendingWalletSwap({
      swapId: "swap-mixed",
      mintUrl: MINT_URL,
      amount: 30,
      ownerPubkey: OWNER_A,
      quarantinedProofs: [unspentProof, pendingProof, spentProof],
      errorMessage: "unknown",
    });

    const wallet = {
      checkProofsStates: jest
        .fn()
        .mockResolvedValue([
          { state: "UNSPENT" },
          { state: "PENDING" },
          { state: "SPENT" },
        ]),
    } as unknown as CashuWallet;

    const result = await reconcilePendingWalletSwaps({
      ownerPubkey: OWNER_A,
      mintUrl: MINT_URL,
      wallet,
    });

    expect(result.restored).toBe(1);
    expect(result.restoredSats).toBe(500);
    expect(result.keptPending).toBe(1);
    expect(storage.getJson<Proof[]>(STORAGE_KEYS.TOKENS, [])).toEqual([
      unspentProof,
    ]);
    const records = getPendingWalletSwaps({ ownerPubkey: OWNER_A });
    expect(records).toHaveLength(1);
    expect(records[0]!.status).toBe("quarantined");
    expect(records[0]!.quarantinedProofs).toEqual([pendingProof, spentProof]);
  });

  it("recovers UNSPENT swap outputs via NUT-09 restore when inputs are SPENT", async () => {
    const spentInput = mkProof("nut09-input", 100);
    const keepOut = mkSerializedOutput("02keep", "60");
    const sendOut = mkSerializedOutput("02send", "40");
    const recoveredKeep = mkProof("recovered-keep", 60);
    const recoveredSend = mkProof("recovered-send", 40);

    recordPendingWalletSwap({
      swapId: "swap-nut09",
      mintUrl: MINT_URL,
      amount: 40,
      ownerPubkey: OWNER_A,
      quarantinedProofs: [spentInput],
      errorMessage: "timeout",
      pendingOutputs: {
        keysetId: "keyset-1",
        keepOutputs: [keepOut],
        sendOutputs: [sendOut],
      },
    });

    jest.spyOn(OutputData, "deserialize").mockImplementation(
      (s: any) =>
        ({
          blindedMessage: s.blindedMessage,
          toProof: jest.fn(() =>
            s.blindedMessage.B_ === "02keep" ? recoveredKeep : recoveredSend
          ),
        }) as any
    );

    const wallet = {
      getKeyset: jest.fn(() => ({ id: "keyset-1", keys: {} })),
      mint: {
        // Returned out-of-order subset: verify indexing via response.outputs[i].B_ -> signatures[i]
        restore: jest.fn().mockResolvedValue({
          outputs: [sendOut.blindedMessage, keepOut.blindedMessage],
          signatures: [
            { C_: "sig-send", amount: 40, id: "keyset-1" },
            { C_: "sig-keep", amount: 60, id: "keyset-1" },
          ],
        }),
      },
      checkProofsStates: jest
        .fn()
        // First call checks quarantined inputs
        .mockResolvedValueOnce([{ state: "SPENT" }])
        // Second call checks reconstructed outputs (keep UNSPENT, send already SPENT)
        .mockResolvedValueOnce([{ state: "UNSPENT" }, { state: "SPENT" }]),
    } as unknown as CashuWallet;

    const result = await reconcilePendingWalletSwaps({
      ownerPubkey: OWNER_A,
      mintUrl: MINT_URL,
      wallet,
    });

    expect(result).toEqual({
      restored: 0,
      restoredSats: 0,
      recoveredOutputs: 1,
      recoveredOutputSats: 60,
      spentUnrecovered: 0,
      spentUnrecoveredSats: 0,
      keptPending: 0,
    });
    expect(storage.getJson<Proof[]>(STORAGE_KEYS.TOKENS, [])).toEqual([
      recoveredKeep,
    ]);
    expect(getPendingWalletSwaps({ ownerPubkey: OWNER_A })).toEqual([]);
  });

  it("keeps status quarantined when NUT-09 output checkProofsStates fails transiently or sees PENDING", async () => {
    const spentInput = mkProof("nut09-retry-input", 100);
    const keepOut = mkSerializedOutput("02keep-pending", "100");
    const recoveredKeep = mkProof("recovered-pending", 100);

    recordPendingWalletSwap({
      swapId: "swap-nut09-retry",
      mintUrl: MINT_URL,
      amount: 100,
      ownerPubkey: OWNER_A,
      quarantinedProofs: [spentInput],
      errorMessage: "timeout",
      pendingOutputs: {
        keysetId: "keyset-1",
        keepOutputs: [keepOut],
        sendOutputs: [],
      },
    });

    jest.spyOn(OutputData, "deserialize").mockImplementation(
      (s: any) =>
        ({
          blindedMessage: s.blindedMessage,
          toProof: jest.fn(() => recoveredKeep),
        }) as any
    );

    const wallet = {
      getKeyset: jest.fn(() => ({ id: "keyset-1", keys: {} })),
      mint: {
        restore: jest.fn().mockResolvedValue({
          outputs: [keepOut.blindedMessage],
          signatures: [{ C_: "sig-keep", amount: 100, id: "keyset-1" }],
        }),
      },
      checkProofsStates: jest
        .fn()
        // Inputs confirmed SPENT
        .mockResolvedValueOnce([{ state: "SPENT" }])
        // Follow-up state check on restored output returns PENDING
        .mockResolvedValueOnce([{ state: "PENDING" }]),
    } as unknown as CashuWallet;

    const result = await reconcilePendingWalletSwaps({
      ownerPubkey: OWNER_A,
      mintUrl: MINT_URL,
      wallet,
    });

    expect(result.keptPending).toBe(1);
    expect(result.spentUnrecovered).toBe(0);
    const records = getPendingWalletSwaps({ ownerPubkey: OWNER_A });
    expect(records).toHaveLength(1);
    expect(records[0]!.status).toBe("quarantined");
    expect(records[0]!.pendingOutputs).toBeDefined();
  });

  it("deduplicates concurrent reconcilePendingWalletSwaps calls per (ownerPubkey, mintUrl)", async () => {
    const proof = mkProof("secret-concurrent", 100);
    recordPendingWalletSwap({
      mintUrl: MINT_URL,
      amount: 100,
      ownerPubkey: OWNER_A,
      quarantinedProofs: [proof],
      errorMessage: "unknown",
    });

    let resolveStates!: (states: Array<{ state: string }>) => void;
    const statesPromise = new Promise<Array<{ state: string }>>((resolve) => {
      resolveStates = resolve;
    });
    const wallet = {
      checkProofsStates: jest.fn().mockReturnValue(statesPromise),
    } as unknown as CashuWallet;

    const first = reconcilePendingWalletSwaps({
      ownerPubkey: OWNER_A,
      mintUrl: MINT_URL,
      wallet,
    });
    const second = reconcilePendingWalletSwaps({
      ownerPubkey: OWNER_A,
      mintUrl: MINT_URL,
      wallet,
    });

    resolveStates([{ state: "UNSPENT" }]);
    const [r1, r2] = await Promise.all([first, second]);

    expect(r1).toEqual({
      restored: 1,
      restoredSats: 100,
      recoveredOutputs: 0,
      recoveredOutputSats: 0,
      spentUnrecovered: 0,
      spentUnrecoveredSats: 0,
      keptPending: 0,
    });
    expect(r2).toEqual(r1);
    expect(wallet.checkProofsStates).toHaveBeenCalledTimes(1);
    expect(storage.getJson<Proof[]>(STORAGE_KEYS.TOKENS, [])).toEqual([proof]);
  });
});
