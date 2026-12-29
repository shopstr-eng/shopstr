import React from "react";
import { act, render, waitFor } from "@testing-library/react";
import type { Proof } from "@cashu/cashu-ts";
import { MintRecoveryBoot } from "../mint-recovery-boot";
import {
  NostrContext,
  SignerContext,
} from "@/components/utility-components/nostr-context-provider";
import {
  CashuWalletContext,
  CashuWalletContextInterface,
} from "@/utils/context/context";
import {
  getPendingMintQuotes,
  recordPendingMintQuote,
  requestMintRecovery,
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

const defaultSigner = {
  getPubKey: jest.fn().mockResolvedValue("a".repeat(64)),
} as unknown as NostrSigner;
const defaultNostr = {} as unknown as NostrManager;

type Overrides = {
  signer?: NostrSigner;
  nostr?: NostrManager;
  isAuthStateResolved?: boolean;
  isLoggedIn?: boolean;
  pubkey?: string;
  strictMode?: boolean;
  wallet?: Partial<CashuWalletContextInterface>;
};

function withContexts(ui: React.ReactElement, overrides?: Overrides) {
  const signer =
    overrides?.signer ??
    (overrides?.pubkey
      ? ({
          getPubKey: jest.fn().mockResolvedValue(overrides.pubkey),
        } as unknown as NostrSigner)
      : defaultSigner);
  const nostr = overrides?.nostr ?? defaultNostr;

  return (
    <NostrContext.Provider value={{ nostr }}>
      <SignerContext.Provider
        value={{
          signer,
          isAuthStateResolved: overrides?.isAuthStateResolved ?? true,
          isLoggedIn: overrides?.isLoggedIn ?? true,
          pubkey: overrides?.pubkey ?? "a".repeat(64),
          npub: "npub1test",
          newSigner: jest.fn(),
        }}
      >
        <CashuWalletContext.Provider
          value={{
            proofEvents: [],
            cashuMints: [],
            cashuProofs: [],
            isLoading: false,
            ...overrides?.wallet,
          }}
        >
          {ui}
        </CashuWalletContext.Provider>
      </SignerContext.Provider>
    </NostrContext.Provider>
  );
}

function renderWithContexts(ui: React.ReactElement, overrides?: Overrides) {
  return render(withContexts(ui, overrides), {
    reactStrictMode: overrides?.strictMode ?? false,
  });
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
      status: "paid_unclaimed",
    });

    const mintDeferred = createDeferred<Proof[]>();
    mockMintProofsBolt11.mockReturnValue(mintDeferred.promise);

    const { unmount } = renderWithContexts(<MintRecoveryBoot />);

    await waitFor(() => {
      expect(mockMintProofsBolt11).toHaveBeenCalledWith(
        250,
        "quote-unmount-1",
        undefined,
        { type: "random" }
      );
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
      expect(mockMintProofsBolt11).toHaveBeenCalledWith(
        50,
        "quote-dep-change",
        undefined,
        { type: "random" }
      );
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

  it("waits for the wallet and claims a quote paid while it was loading", async () => {
    mockMintProofsBolt11.mockResolvedValue([
      makeProof(100, "secret-waits", "02abc"),
    ]);
    const wallet = { isLoading: true };
    const view = renderWithContexts(<MintRecoveryBoot />, { wallet });

    // Started after the page was opened, when there was nothing to recover.
    recordPendingMintQuote({
      quoteId: "quote-waits",
      mintUrl: "https://mint.example",
      amount: 100,
      invoice: "lnbc100n1...",
      status: "paid_unclaimed",
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(mockLoadMint).not.toHaveBeenCalled();

    view.rerender(withContexts(<MintRecoveryBoot />, { wallet: {} }));
    await waitFor(() => expect(getPendingMintQuotes()).toHaveLength(0));
    expect(mockMintProofsBolt11).toHaveBeenCalledTimes(1);
  });

  it("runs again when a claim is handed over later", async () => {
    mockMintProofsBolt11.mockResolvedValue([
      makeProof(100, "secret-later", "02abc"),
    ]);
    renderWithContexts(<MintRecoveryBoot />);
    recordPendingMintQuote({
      quoteId: "quote-later",
      mintUrl: "https://mint.example",
      amount: 100,
      invoice: "lnbc100n1...",
      status: "paid_unclaimed",
    });
    act(() => requestMintRecovery());
    await waitFor(() => expect(getPendingMintQuotes()).toHaveLength(0));
    expect(mockMintProofsBolt11).toHaveBeenCalledTimes(1);
  });

  it("re-runs recovery on account switch while skipping quotes owned by the previous account", async () => {
    const pubkeyA = "a".repeat(64);
    const pubkeyB = "b".repeat(64);
    recordPendingMintQuote({
      quoteId: "quote-account-a",
      mintUrl: "https://mint.example",
      amount: 100,
      invoice: "lnbc100...",
      ownerPubkey: pubkeyA,
      status: "paid_unclaimed",
    });

    const signerA = {
      getPubKey: jest.fn().mockResolvedValue(pubkeyA),
    } as unknown as NostrSigner;
    const signerB = {
      getPubKey: jest.fn().mockResolvedValue(pubkeyB),
    } as unknown as NostrSigner;
    const nostr = {} as unknown as NostrManager;

    mockMintProofsBolt11.mockResolvedValue([
      makeProof(100, "secret-acct-a", "02aaa"),
    ]);

    const { rerender } = renderWithContexts(<MintRecoveryBoot />, {
      signer: signerA,
      nostr,
      pubkey: pubkeyA,
    });

    await waitFor(() => {
      expect(getPendingMintQuotes()).toHaveLength(0);
    });

    // Now account A leaves a new quote and user switches to account B in the
    // same SPA session: B must run its own pass and must NOT claim A's quote.
    recordPendingMintQuote({
      quoteId: "quote-account-a-later",
      mintUrl: "https://mint.example",
      amount: 200,
      invoice: "lnbc200...",
      ownerPubkey: pubkeyA,
      status: "paid_unclaimed",
    });
    recordPendingMintQuote({
      quoteId: "quote-account-b",
      mintUrl: "https://mint.example",
      amount: 300,
      invoice: "lnbc300...",
      ownerPubkey: pubkeyB,
      status: "paid_unclaimed",
    });
    mockMintProofsBolt11.mockResolvedValue([
      makeProof(300, "secret-acct-b", "02bbb"),
    ]);

    rerender(
      withContexts(<MintRecoveryBoot />, {
        signer: signerB,
        nostr,
        pubkey: pubkeyB,
      })
    );

    await waitFor(() => {
      expect(getPendingMintQuotes().map((q) => q.quoteId)).toEqual([
        "quote-account-a-later",
      ]);
    });
    expect(mockCheckMintQuoteBolt11).not.toHaveBeenCalledWith(
      "quote-account-a-later"
    );
  });

  it("resets session state on logout and recovers again on re-login", async () => {
    const pubkeyA = "a".repeat(64);
    const signerA = {
      getPubKey: jest.fn().mockResolvedValue(pubkeyA),
    } as unknown as NostrSigner;
    const nostr = {} as unknown as NostrManager;

    const { rerender } = renderWithContexts(<MintRecoveryBoot />, {
      signer: signerA,
      nostr,
      pubkey: pubkeyA,
    });

    // Logout
    rerender(
      withContexts(<MintRecoveryBoot />, {
        signer: undefined,
        nostr,
        isLoggedIn: false,
        pubkey: undefined,
      })
    );

    recordPendingMintQuote({
      quoteId: "quote-relogin",
      mintUrl: "https://mint.example",
      amount: 150,
      invoice: "lnbc150...",
      ownerPubkey: pubkeyA,
      status: "paid_unclaimed",
    });
    mockMintProofsBolt11.mockResolvedValue([
      makeProof(150, "secret-relogin", "02rel"),
    ]);

    // Re-login with same pubkey
    rerender(
      withContexts(<MintRecoveryBoot />, {
        signer: signerA,
        nostr,
        pubkey: pubkeyA,
      })
    );

    await waitFor(() => {
      expect(getPendingMintQuotes()).toHaveLength(0);
    });
    expect(mockMintProofsBolt11).toHaveBeenCalledWith(
      150,
      "quote-relogin",
      undefined,
      { type: "random" }
    );
  });

  it("retries failed recovery with bounded backoff and stops after max retries", async () => {
    jest.useFakeTimers();
    const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});
    try {
      recordPendingMintQuote({
        quoteId: "quote-retry-cap",
        mintUrl: "https://mint.example",
        amount: 90,
        invoice: "lnbc90...",
        ownerPubkey: "a".repeat(64),
        status: "paid_unclaimed",
      });

      mockCheckMintQuoteBolt11.mockRejectedValue(
        new Error("Mint offline (400)")
      );

      renderWithContexts(<MintRecoveryBoot />);

      await waitFor(() => {
        expect(mockCheckMintQuoteBolt11).toHaveBeenCalledTimes(1);
      });

      // Backoff schedule: 5s, 10s, 20s (3 bounded retries => 4 total attempts)
      for (const delay of [5_000, 10_000, 20_000, 40_000]) {
        await act(async () => {
          jest.advanceTimersByTime(delay);
          await Promise.resolve();
          await Promise.resolve();
        });
      }

      expect(mockCheckMintQuoteBolt11).toHaveBeenCalledTimes(4);
    } finally {
      warnSpy.mockRestore();
      jest.useRealTimers();
    }
  });

  it("recovers quotes added after an empty boot when requestMintRecovery is called", async () => {
    renderWithContexts(<MintRecoveryBoot />);

    recordPendingMintQuote({
      quoteId: "quote-after-empty-boot",
      mintUrl: "https://mint.example",
      amount: 80,
      invoice: "lnbc80...",
      ownerPubkey: "a".repeat(64),
      status: "paid_unclaimed",
    });
    mockMintProofsBolt11.mockResolvedValue([
      makeProof(80, "secret-after-empty", "02aft"),
    ]);

    act(() => {
      requestMintRecovery();
    });

    await waitFor(() => {
      expect(getPendingMintQuotes()).toHaveLength(0);
    });
    expect(mockMintProofsBolt11).toHaveBeenCalledWith(
      80,
      "quote-after-empty-boot",
      undefined,
      { type: "random" }
    );
  });
});
