/** @jest-environment jsdom */
import type { Proof, Wallet as CashuWallet } from "@cashu/cashu-ts";
import { storage, STORAGE_KEYS } from "@/utils/storage";
import {
  getPendingWalletSwaps,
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

    expect(result).toEqual({ restored: 1, clearedSpent: 0, keptPending: 0 });
    expect(wallet.checkProofsStates).toHaveBeenCalledTimes(1);
    expect(wallet.checkProofsStates).toHaveBeenCalledWith([proofB]);
    expect(storage.getJson<Proof[]>(STORAGE_KEYS.TOKENS, [])).toEqual([proofB]);
    expect(getPendingWalletSwaps().map((r) => r.ownerPubkey)).toEqual([
      OWNER_A,
    ]);
  });

  it("restores UNSPENT proofs, heals pre-existing duplicates, and clears the record", async () => {
    const proof = mkProof("secret-dup", 150);
    // Simulate a pre-existing duplicate in TOKENS alongside a missing quarantine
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

    expect(result).toEqual({ restored: 1, clearedSpent: 0, keptPending: 0 });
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

    expect(result).toEqual({ restored: 0, clearedSpent: 0, keptPending: 1 });
    expect(getPendingWalletSwaps({ ownerPubkey: OWNER_A })).toHaveLength(1);
    setJsonSpy.mockRestore();
  });

  it("clears SPENT-only records without restoring spent proofs and keeps PENDING records", async () => {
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

    expect(result).toEqual({ restored: 0, clearedSpent: 1, keptPending: 1 });
    expect(storage.getJson<Proof[]>(STORAGE_KEYS.TOKENS, [])).toEqual([]);
    expect(getPendingWalletSwaps().map((r) => r.swapId)).toEqual([
      "swap-pending",
    ]);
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

    expect(r1).toEqual({ restored: 1, clearedSpent: 0, keptPending: 0 });
    expect(r2).toEqual(r1);
    expect(wallet.checkProofsStates).toHaveBeenCalledTimes(1);
    expect(storage.getJson<Proof[]>(STORAGE_KEYS.TOKENS, [])).toEqual([proof]);
  });
});
