import React from "react";
import { render, waitFor } from "@testing-library/react";
import type { Proof } from "@cashu/cashu-ts";
import { MintRecoveryBoot } from "../mint-recovery-boot";
import {
  NostrContext,
  SignerContext,
} from "@/components/utility-components/nostr-context-provider";
import {
  getPendingMintQuotes,
  recordPendingMintQuote,
} from "@/utils/cashu/pending-mint-operations";
import { publishProofEvent } from "@/utils/nostr/nostr-helper-functions";
import { storage, STORAGE_KEYS } from "@/utils/storage";
import { Transaction, TRANSACTION_TYPES } from "@/utils/types/types";
import type { NostrManager } from "@/utils/nostr/nostr-manager";
import type { NostrSigner } from "@/utils/nostr/signers/nostr-signer";

const mockLoadMint = jest.fn();
const mockCheckMintQuoteBolt11 = jest.fn();
const mockMintProofsBolt11 = jest.fn();

jest.mock("@cashu/cashu-ts", () => ({
  Mint: jest.fn().mockImplementation((mintUrl: string) => ({ mintUrl })),
  Wallet: jest.fn().mockImplementation(() => ({
    loadMint: mockLoadMint,
    checkMintQuoteBolt11: mockCheckMintQuoteBolt11,
    mintProofsBolt11: mockMintProofsBolt11,
  })),
}));

jest.mock("@/utils/nostr/nostr-helper-functions", () => ({
  publishProofEvent: jest.fn(),
}));

const mockPublishProofEvent = publishProofEvent as jest.MockedFunction<
  typeof publishProofEvent
>;

function makeProof(
  amount: number,
  secret: string,
  C: string,
  id = "keyset1"
): Proof {
  return { id, amount, secret, C } as unknown as Proof;
}

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function renderWithContexts(
  ui: React.ReactElement,
  overrides?: {
    signer?: NostrSigner;
    nostr?: NostrManager;
    pubkey?: string;
    isAuthStateResolved?: boolean;
    isLoggedIn?: boolean;
    strictMode?: boolean;
  }
) {
  const pubkey = overrides?.pubkey ?? "a".repeat(64);
  const signer = (overrides?.signer ?? {
    getPubKey: jest.fn().mockResolvedValue(pubkey),
  }) as unknown as NostrSigner;
  const nostr = (overrides?.nostr ?? {}) as unknown as NostrManager;

  return render(
    <NostrContext.Provider value={{ nostr }}>
      <SignerContext.Provider
        value={{
          signer,
          isAuthStateResolved: overrides?.isAuthStateResolved ?? true,
          isLoggedIn: overrides?.isLoggedIn ?? true,
          pubkey,
          npub: "npub1test",
          newSigner: jest.fn(),
        }}
      >
        {ui}
      </SignerContext.Provider>
    </NostrContext.Provider>,
    { reactStrictMode: overrides?.strictMode ?? false }
  );
}

describe("MintRecoveryBoot", () => {
  beforeEach(() => {
    window.localStorage.clear();
    jest.clearAllMocks();
    mockLoadMint.mockResolvedValue(undefined);
    mockCheckMintQuoteBolt11.mockResolvedValue({ state: "PAID" });
    mockPublishProofEvent.mockResolvedValue(undefined);
  });

  it("persists claimed proofs under React StrictMode without dropping them", async () => {
    recordPendingMintQuote({
      quoteId: "quote-strict-1",
      mintUrl: "https://mint.example",
      amount: 100,
      invoice: "lnbc100n1...",
      ownerPubkey: "a".repeat(64),
      status: "paid_unclaimed",
    });

    const claimedProofs: Proof[] = [makeProof(100, "secret-strict-1", "02abc")];
    const mintDeferred = createDeferred<Proof[]>();
    mockMintProofsBolt11.mockReturnValue(mintDeferred.promise);

    renderWithContexts(<MintRecoveryBoot />, { strictMode: true });

    await waitFor(() => {
      expect(mockMintProofsBolt11).toHaveBeenCalledTimes(1);
    });
    mintDeferred.resolve(claimedProofs);

    await waitFor(() => {
      expect(getPendingMintQuotes()).toHaveLength(0);
    });

    expect(mockMintProofsBolt11).toHaveBeenCalledTimes(1);
    expect(storage.getJson<Proof[]>(STORAGE_KEYS.TOKENS, [])).toEqual(
      claimedProofs
    );
    expect(storage.getJson<Transaction[]>(STORAGE_KEYS.HISTORY, [])).toEqual([
      expect.objectContaining({
        type: TRANSACTION_TYPES.MINT,
        amount: 100,
      }),
    ]);
    expect(mockPublishProofEvent).toHaveBeenCalledTimes(1);
    expect(mockPublishProofEvent).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      "https://mint.example",
      claimedProofs,
      "in",
      "100"
    );
  });

  it("still persists freshly-minted proofs when unmounted while mintProofsBolt11 is in flight", async () => {
    recordPendingMintQuote({
      quoteId: "quote-unmount-1",
      mintUrl: "https://mint.example",
      amount: 250,
      invoice: "lnbc250n1...",
      ownerPubkey: "a".repeat(64),
      status: "paid_unclaimed",
    });

    const mintDeferred = createDeferred<Proof[]>();
    mockMintProofsBolt11.mockReturnValue(mintDeferred.promise);

    const { unmount } = renderWithContexts(<MintRecoveryBoot />);

    await waitFor(() => {
      expect(mockMintProofsBolt11).toHaveBeenCalledWith(250, "quote-unmount-1");
    });

    // Unmount component while mintProofsBolt11 is in flight.
    unmount();

    const claimedProofs: Proof[] = [
      makeProof(250, "secret-unmount-1", "02def"),
    ];
    mintDeferred.resolve(claimedProofs);

    await waitFor(() => {
      expect(getPendingMintQuotes()).toHaveLength(0);
    });

    expect(storage.getJson<Proof[]>(STORAGE_KEYS.TOKENS, [])).toEqual(
      claimedProofs
    );
    expect(storage.getJson<Transaction[]>(STORAGE_KEYS.HISTORY, [])).toEqual([
      expect.objectContaining({
        type: TRANSACTION_TYPES.MINT,
        amount: 250,
      }),
    ]);
    expect(mockPublishProofEvent).toHaveBeenCalledTimes(1);
  });

  it("still persists proofs when signer/nostr references change while recovery is in flight", async () => {
    recordPendingMintQuote({
      quoteId: "quote-dep-change",
      mintUrl: "https://mint.example",
      amount: 50,
      invoice: "lnbc50n1...",
      ownerPubkey: "a".repeat(64),
      status: "paid_unclaimed",
    });

    const mintDeferred = createDeferred<Proof[]>();
    mockMintProofsBolt11.mockReturnValue(mintDeferred.promise);

    const signer1 = {
      getPubKey: jest.fn().mockResolvedValue("a".repeat(64)),
    } as unknown as NostrSigner;
    const signer2 = {
      getPubKey: jest.fn().mockResolvedValue("a".repeat(64)),
    } as unknown as NostrSigner;
    const nostr = {} as unknown as NostrManager;

    const { rerender } = renderWithContexts(<MintRecoveryBoot />, {
      signer: signer1,
      nostr,
    });

    await waitFor(() => {
      expect(mockMintProofsBolt11).toHaveBeenCalledWith(50, "quote-dep-change");
    });

    // Trigger effect cleanup by changing a dependency mid-claim.
    rerender(
      <NostrContext.Provider value={{ nostr }}>
        <SignerContext.Provider
          value={{
            signer: signer2,
            isAuthStateResolved: true,
            isLoggedIn: true,
            pubkey: "a".repeat(64),
            npub: "npub1test",
            newSigner: jest.fn(),
          }}
        >
          <MintRecoveryBoot />
        </SignerContext.Provider>
      </NostrContext.Provider>
    );

    const claimedProofs: Proof[] = [makeProof(50, "secret-dep-1", "02999")];
    mintDeferred.resolve(claimedProofs);

    await waitFor(() => {
      expect(getPendingMintQuotes()).toHaveLength(0);
    });

    expect(storage.getJson<Proof[]>(STORAGE_KEYS.TOKENS, [])).toEqual(
      claimedProofs
    );
    expect(mockPublishProofEvent).toHaveBeenCalledTimes(1);
  });

  it("marks quote claimed and keeps proofs in localStorage even if publishProofEvent throws", async () => {
    const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});
    recordPendingMintQuote({
      quoteId: "quote-publish-err",
      mintUrl: "https://mint.example",
      amount: 75,
      invoice: "lnbc75n1...",
      ownerPubkey: "a".repeat(64),
      status: "paid_unclaimed",
    });

    const claimedProofs: Proof[] = [makeProof(75, "secret-pub-err", "02777")];
    mockMintProofsBolt11.mockResolvedValue(claimedProofs);
    mockPublishProofEvent.mockRejectedValue(new Error("relay down"));

    renderWithContexts(<MintRecoveryBoot />);

    await waitFor(() => {
      expect(getPendingMintQuotes()).toHaveLength(0);
    });

    expect(storage.getJson<Proof[]>(STORAGE_KEYS.TOKENS, [])).toEqual(
      claimedProofs
    );
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining("proof event publish failed"),
      expect.any(Error)
    );
    warnSpy.mockRestore();
  });

  it("deduplicates proofs already present in localStorage", async () => {
    const existingProof = makeProof(100, "secret-dup", "02dup");
    storage.setJson(STORAGE_KEYS.TOKENS, [existingProof]);
    recordPendingMintQuote({
      quoteId: "quote-dup",
      mintUrl: "https://mint.example",
      amount: 100,
      invoice: "lnbc100n1...",
      ownerPubkey: "a".repeat(64),
      status: "paid_unclaimed",
    });

    mockMintProofsBolt11.mockResolvedValue([existingProof]);

    renderWithContexts(<MintRecoveryBoot />);

    await waitFor(() => {
      expect(getPendingMintQuotes()).toHaveLength(0);
    });

    expect(storage.getJson<Proof[]>(STORAGE_KEYS.TOKENS, [])).toEqual([
      existingProof,
    ]);
  });

  it("does not double-claim if unmounted and mounted fresh while recovery is in flight", async () => {
    recordPendingMintQuote({
      quoteId: "quote-remount-1",
      mintUrl: "https://mint.example",
      amount: 120,
      invoice: "lnbc120n1...",
      ownerPubkey: "a".repeat(64),
      status: "paid_unclaimed",
    });

    const mintDeferred = createDeferred<Proof[]>();
    mockMintProofsBolt11.mockReturnValue(mintDeferred.promise);

    const first = renderWithContexts(<MintRecoveryBoot />);

    await waitFor(() => {
      expect(mockMintProofsBolt11).toHaveBeenCalledTimes(1);
    });

    first.unmount();
    renderWithContexts(<MintRecoveryBoot />);

    const claimedProofs: Proof[] = [
      makeProof(120, "secret-remount-1", "02rem"),
    ];
    mintDeferred.resolve(claimedProofs);

    await waitFor(() => {
      expect(getPendingMintQuotes()).toHaveLength(0);
    });

    expect(mockMintProofsBolt11).toHaveBeenCalledTimes(1);
    expect(storage.getJson<Proof[]>(STORAGE_KEYS.TOKENS, [])).toEqual(
      claimedProofs
    );
  });

  it("does not run recovery before auth is resolved and logged in", async () => {
    recordPendingMintQuote({
      quoteId: "quote-logged-out",
      mintUrl: "https://mint.example",
      amount: 50,
      invoice: "lnbc50n1...",
      ownerPubkey: "a".repeat(64),
      status: "paid_unclaimed",
    });

    renderWithContexts(<MintRecoveryBoot />, {
      isAuthStateResolved: true,
      isLoggedIn: false,
    });

    await Promise.resolve();
    expect(mockMintProofsBolt11).not.toHaveBeenCalled();
    expect(getPendingMintQuotes()).toHaveLength(1);
  });

  it("refuses to claim another account's quote or a legacy unbound quote after LogOut", async () => {
    const userA = "a".repeat(64);
    const userB = "b".repeat(64);

    recordPendingMintQuote({
      quoteId: "quote-user-a",
      mintUrl: "https://mint.example",
      amount: 500,
      invoice: "lnbc5u1usera",
      ownerPubkey: userA,
      status: "paid_unclaimed",
    });
    recordPendingMintQuote({
      quoteId: "quote-legacy-unbound",
      mintUrl: "https://mint.example",
      amount: 200,
      invoice: "lnbc2u1legacy",
      status: "paid_unclaimed",
    });

    const proofA = makeProof(500, "secret-user-a", "02aaa");
    mockMintProofsBolt11.mockResolvedValue([proofA]);

    // Account B signs in on the same browser: neither User A's quote nor the legacy unbound quote is claimed
    const { unmount } = renderWithContexts(<MintRecoveryBoot />, {
      pubkey: userB,
    });
    await Promise.resolve();
    expect(mockMintProofsBolt11).not.toHaveBeenCalled();
    expect(storage.getJson<Proof[]>(STORAGE_KEYS.TOKENS, [])).toEqual([]);
    expect(getPendingMintQuotes()).toHaveLength(2);
    unmount();

    // Account A signs back in: recovers ONLY User A's quote, leaving legacy unbound quote untouched
    renderWithContexts(<MintRecoveryBoot />, { pubkey: userA });
    await waitFor(() => {
      expect(storage.getJson<Proof[]>(STORAGE_KEYS.TOKENS, [])).toEqual([
        proofA,
      ]);
    });
    expect(getPendingMintQuotes().map((q) => q.quoteId)).toEqual([
      "quote-legacy-unbound",
    ]);
  });

  it("preserves pending quote if wallet storage write fails read-back verification", async () => {
    const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});
    recordPendingMintQuote({
      quoteId: "quote-write-fail",
      mintUrl: "https://mint.example",
      amount: 300,
      invoice: "lnbc3u1fail",
      ownerPubkey: "a".repeat(64),
      status: "paid_unclaimed",
    });

    const claimedProofs: Proof[] = [makeProof(300, "secret-fail", "02fail")];
    mockMintProofsBolt11.mockResolvedValue(claimedProofs);

    const origSetJson = storage.setJson.bind(storage);
    const setJsonSpy = jest
      .spyOn(storage, "setJson")
      .mockImplementation((key, value) => {
        if (key === STORAGE_KEYS.TOKENS) return;
        origSetJson(key, value);
      });

    renderWithContexts(<MintRecoveryBoot />);

    await waitFor(() => {
      expect(mockMintProofsBolt11).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(getPendingMintQuotes()[0]?.attempts).toBe(1);
    });

    setJsonSpy.mockRestore();
    warnSpy.mockRestore();

    const remaining = getPendingMintQuotes();
    expect(remaining).toHaveLength(1);
    expect(remaining[0]?.status).toBe("paid_unclaimed");
    expect(storage.getJson<Proof[]>(STORAGE_KEYS.TOKENS, [])).toEqual([]);
  });
});
