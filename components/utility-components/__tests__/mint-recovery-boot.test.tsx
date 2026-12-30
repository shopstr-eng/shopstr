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
  strictMode?: boolean;
  wallet?: Partial<CashuWalletContextInterface>;
};

function withContexts(ui: React.ReactElement, overrides?: Overrides) {
  const signer = overrides?.signer ?? defaultSigner;
  const nostr = overrides?.nostr ?? defaultNostr;

  return (
    <NostrContext.Provider value={{ nostr }}>
      <SignerContext.Provider
        value={{
          signer,
          isAuthStateResolved: overrides?.isAuthStateResolved ?? true,
          isLoggedIn: overrides?.isLoggedIn ?? true,
          pubkey: "a".repeat(64),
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
});
