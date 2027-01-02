/**
 * @jest-environment jsdom
 */
import type { Proof, Wallet as CashuWallet } from "@cashu/cashu-ts";
import {
  getPendingMintQuotes,
  markMintQuoteClaimed,
  markMintQuotePaid,
  PAID_UNCLAIMED_MAX_AGE_MS,
  recordPendingMintQuote,
  recoverPendingMintQuotes,
  removePendingMintQuote,
  updatePendingMintQuote,
} from "../pending-mint-operations";

const STORAGE_KEY = "shopstr.pendingMintQuotes";

beforeEach(() => {
  window.localStorage.clear();
});

describe("pending-mint-operations CRUD", () => {
  it("records and reads pending quotes", () => {
    recordPendingMintQuote({
      quoteId: "q1",
      mintUrl: "https://mint.example",
      amount: 100,
      invoice: "lnbc...",
    });
    const all = getPendingMintQuotes();
    expect(all).toHaveLength(1);
    expect(all[0]!.quoteId).toBe("q1");
    expect(all[0]!.status).toBe("awaiting_payment");
  });

  it("upserts an existing quote without resetting createdAt", () => {
    const first = recordPendingMintQuote({
      quoteId: "q1",
      mintUrl: "https://mint.example",
      amount: 100,
      invoice: "lnbc1",
    });
    const second = recordPendingMintQuote({
      quoteId: "q1",
      mintUrl: "https://mint.example",
      amount: 100,
      invoice: "lnbc1",
      status: "paid_unclaimed",
    });
    expect(second.createdAt).toBe(first.createdAt);
    expect(second.status).toBe("paid_unclaimed");
    expect(getPendingMintQuotes()).toHaveLength(1);
  });

  it("marks paid and claimed", () => {
    recordPendingMintQuote({
      quoteId: "q1",
      mintUrl: "https://mint.example",
      amount: 100,
      invoice: "lnbc",
    });
    markMintQuotePaid("q1");
    expect(getPendingMintQuotes({ status: "paid_unclaimed" })).toHaveLength(1);
    markMintQuoteClaimed("q1");
    expect(getPendingMintQuotes()).toHaveLength(0);
  });

  it("removePendingMintQuote drops the record", () => {
    recordPendingMintQuote({
      quoteId: "q1",
      mintUrl: "https://m",
      amount: 1,
      invoice: "i",
    });
    removePendingMintQuote("q1");
    expect(getPendingMintQuotes()).toHaveLength(0);
  });

  it("updatePendingMintQuote merges patch", () => {
    recordPendingMintQuote({
      quoteId: "q1",
      mintUrl: "https://m",
      amount: 1,
      invoice: "i",
    });
    updatePendingMintQuote("q1", {
      attempts: 3,
      lastErrorMessage: "boom",
    });
    expect(getPendingMintQuotes()[0]!.attempts).toBe(3);
    expect(getPendingMintQuotes()[0]!.lastErrorMessage).toBe("boom");
  });

  it("filters by status and mintUrl", () => {
    recordPendingMintQuote({
      quoteId: "q1",
      mintUrl: "https://a",
      amount: 1,
      invoice: "i",
      status: "paid_unclaimed",
    });
    recordPendingMintQuote({
      quoteId: "q2",
      mintUrl: "https://b",
      amount: 1,
      invoice: "i",
    });
    expect(getPendingMintQuotes({ status: "paid_unclaimed" })).toHaveLength(1);
    expect(getPendingMintQuotes({ mintUrl: "https://b" })).toHaveLength(1);
  });

  it("survives corrupt localStorage payloads", () => {
    window.localStorage.setItem(STORAGE_KEY, "not-json{");
    expect(getPendingMintQuotes()).toEqual([]);
  });
});

describe("recoverPendingMintQuotes", () => {
  it("claims paid_unclaimed quotes", async () => {
    recordPendingMintQuote({
      quoteId: "q1",
      mintUrl: "https://m",
      amount: 100,
      invoice: "i",
      status: "paid_unclaimed",
    });
    const proofs = [{ id: "k", amount: 100, secret: "s", C: "c" }] as any;
    const wallet = {
      checkMintQuoteBolt11: jest.fn().mockResolvedValue({ state: "PAID" }),
      mintProofsBolt11: jest.fn().mockResolvedValue(proofs),
    } as any;
    const onProofsClaimed = jest.fn().mockResolvedValue(undefined);

    const result = await recoverPendingMintQuotes({
      buildWallet: async () => wallet,
      onProofsClaimed,
    });

    expect(result.recovered).toBe(1);
    expect(onProofsClaimed).toHaveBeenCalled();
    expect(getPendingMintQuotes()).toHaveLength(0);
  });

  it("counts UNPAID quotes as still pending", async () => {
    recordPendingMintQuote({
      quoteId: "q1",
      mintUrl: "https://m",
      amount: 100,
      invoice: "i",
    });
    const wallet = {
      checkMintQuoteBolt11: jest.fn().mockResolvedValue({ state: "UNPAID" }),
      mintProofsBolt11: jest.fn(),
    } as any;
    const result = await recoverPendingMintQuotes({
      buildWallet: async () => wallet,
      onProofsClaimed: jest.fn(),
    });
    expect(result.stillPending).toBe(1);
    expect(wallet.mintProofsBolt11).not.toHaveBeenCalled();
    expect(getPendingMintQuotes()).toHaveLength(1);
  });

  it("marks quote terminal when mint reports already-issued", async () => {
    recordPendingMintQuote({
      quoteId: "q1",
      mintUrl: "https://m",
      amount: 100,
      invoice: "i",
      status: "paid_unclaimed",
    });
    const wallet = {
      checkMintQuoteBolt11: jest
        .fn()
        .mockResolvedValueOnce({ state: "PAID" })
        .mockResolvedValueOnce({ state: "PAID" })
        .mockResolvedValue({ state: "ISSUED" }),
      mintProofsBolt11: jest
        .fn()
        .mockRejectedValue(new Error("quote already issued")),
    } as any;
    const result = await recoverPendingMintQuotes({
      buildWallet: async () => wallet,
      onProofsClaimed: jest.fn(),
      logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn() } as any,
    });
    expect(result.abandoned).toBe(1);
    const remaining = getPendingMintQuotes();
    expect(remaining).toHaveLength(1);
    expect(remaining[0]!.status).toBe("failed_terminal");
  });

  it("abandons quotes older than max age", async () => {
    recordPendingMintQuote({
      quoteId: "q1",
      mintUrl: "https://m",
      amount: 100,
      invoice: "i",
      status: "paid_unclaimed",
    });
    updatePendingMintQuote("q1", {
      createdAt: Date.now() - PAID_UNCLAIMED_MAX_AGE_MS - 1000,
    });
    const wallet = {
      checkMintQuoteBolt11: jest.fn(),
      mintProofsBolt11: jest.fn(),
    } as any;
    const result = await recoverPendingMintQuotes({
      buildWallet: async () => wallet,
      onProofsClaimed: jest.fn(),
    });
    expect(result.abandoned).toBe(1);
    expect(wallet.checkMintQuoteBolt11).not.toHaveBeenCalled();
  });

  it("preserves pending record when onProofsClaimed throws", async () => {
    recordPendingMintQuote({
      quoteId: "q1",
      mintUrl: "https://m",
      amount: 100,
      invoice: "i",
      status: "paid_unclaimed",
    });
    const proofs = [{ id: "k", amount: 100, secret: "s", C: "c" }] as any;
    const wallet = {
      checkMintQuoteBolt11: jest.fn().mockResolvedValue({ state: "PAID" }),
      mintProofsBolt11: jest.fn().mockResolvedValue(proofs),
    } as any;
    const result = await recoverPendingMintQuotes({
      buildWallet: async () => wallet,
      onProofsClaimed: jest
        .fn()
        .mockRejectedValue(new Error("nostr publish failed")),
      logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn() } as any,
    });
    expect(result.recovered).toBe(0);
    expect(result.failed).toBe(1);
    expect(getPendingMintQuotes()).toHaveLength(1);
  });

  it("returns zeroed result when no pending quotes", async () => {
    const result = await recoverPendingMintQuotes({
      buildWallet: jest.fn(),
      onProofsClaimed: jest.fn(),
    });
    expect(result).toEqual({
      total: 0,
      recovered: 0,
      failed: 0,
      stillPending: 0,
      abandoned: 0,
    });
  });

  it("deduplicates concurrent recovery passes so quotes are not claimed twice", async () => {
    recordPendingMintQuote({
      quoteId: "q-concurrent",
      mintUrl: "https://m",
      amount: 100,
      invoice: "i",
      status: "paid_unclaimed",
    });

    let resolveMint!: (proofs: Proof[]) => void;
    const mintPromise = new Promise<Proof[]>((resolve) => {
      resolveMint = resolve;
    });

    const wallet = {
      checkMintQuoteBolt11: jest.fn().mockResolvedValue({ state: "PAID" }),
      mintProofsBolt11: jest.fn().mockReturnValue(mintPromise),
    } as unknown as CashuWallet;
    const buildWallet = jest.fn().mockResolvedValue(wallet);
    const onProofsClaimed = jest.fn().mockResolvedValue(undefined);

    const first = recoverPendingMintQuotes({ buildWallet, onProofsClaimed });
    const second = recoverPendingMintQuotes({ buildWallet, onProofsClaimed });

    resolveMint([
      {
        id: "k",
        amount: 100,
        secret: "s-conc",
        C: "c-conc",
      } as unknown as Proof,
    ]);

    const [firstResult, secondResult] = await Promise.all([first, second]);
    expect(firstResult).toEqual(secondResult);
    expect(firstResult.recovered).toBe(1);
    expect(buildWallet).toHaveBeenCalledTimes(1);
    expect(wallet.mintProofsBolt11).toHaveBeenCalledTimes(1);
    expect(onProofsClaimed).toHaveBeenCalledTimes(1);
    expect(getPendingMintQuotes()).toHaveLength(0);
  });

  it("skips quotes bound to a different ownerPubkey while claiming matching and unbound quotes", async () => {
    recordPendingMintQuote({
      quoteId: "q-other-owner",
      mintUrl: "https://m",
      amount: 100,
      invoice: "i",
      ownerPubkey: "b".repeat(64),
      status: "paid_unclaimed",
    });
    recordPendingMintQuote({
      quoteId: "q-matching-owner",
      mintUrl: "https://m",
      amount: 50,
      invoice: "i",
      ownerPubkey: "a".repeat(64),
      status: "paid_unclaimed",
    });
    recordPendingMintQuote({
      quoteId: "q-legacy-unbound",
      mintUrl: "https://m",
      amount: 25,
      invoice: "i",
      status: "paid_unclaimed",
    });

    const proofs = [
      { id: "k", amount: 50, secret: "s-own", C: "c-own" },
    ] as any;
    const wallet = {
      checkMintQuoteBolt11: jest.fn().mockResolvedValue({ state: "PAID" }),
      mintProofsBolt11: jest.fn().mockResolvedValue(proofs),
    } as any;
    const onProofsClaimed = jest.fn().mockResolvedValue(undefined);

    const result = await recoverPendingMintQuotes({
      ownerPubkey: "a".repeat(64),
      buildWallet: async () => wallet,
      onProofsClaimed,
    });

    expect(result.total).toBe(2);
    expect(result.recovered).toBe(2);
    expect(wallet.checkMintQuoteBolt11).not.toHaveBeenCalledWith(
      "q-other-owner"
    );
    expect(getPendingMintQuotes().map((q) => q.quoteId)).toEqual([
      "q-other-owner",
    ]);
  });

  it("preserves existing ownerPubkey on re-record instead of overwriting it", () => {
    recordPendingMintQuote({
      quoteId: "q-bound",
      mintUrl: "https://m",
      amount: 100,
      invoice: "i",
      ownerPubkey: "a".repeat(64),
    });

    const updated = recordPendingMintQuote({
      quoteId: "q-bound",
      mintUrl: "https://m",
      amount: 100,
      invoice: "i",
      ownerPubkey: "b".repeat(64),
      status: "paid_unclaimed",
    });

    expect(updated.ownerPubkey).toBe("a".repeat(64));
    expect(getPendingMintQuotes()[0]?.ownerPubkey).toBe("a".repeat(64));
  });

  it("chains recovery for a different ownerPubkey instead of coalescing onto an in-flight pass for another account", async () => {
    const ownerA = "a".repeat(64);
    const ownerB = "b".repeat(64);

    recordPendingMintQuote({
      quoteId: "q-owner-a",
      mintUrl: "https://m",
      amount: 50,
      invoice: "i",
      ownerPubkey: ownerA,
      status: "paid_unclaimed",
    });
    recordPendingMintQuote({
      quoteId: "q-owner-b",
      mintUrl: "https://m",
      amount: 75,
      invoice: "i",
      ownerPubkey: ownerB,
      status: "paid_unclaimed",
    });

    let resolveCheckA!: (val: { state: string }) => void;
    const checkAPromise = new Promise<{ state: string }>((res) => {
      resolveCheckA = res;
    });

    const wallet = {
      checkMintQuoteBolt11: jest.fn((quoteId: string) =>
        quoteId === "q-owner-a"
          ? checkAPromise
          : Promise.resolve({ state: "PAID" })
      ),
      mintProofsBolt11: jest.fn((amount: number, quoteId: string) =>
        Promise.resolve([
          {
            id: "k",
            amount,
            secret: `sec-${quoteId}`,
            C: `c-${quoteId}`,
          } as unknown as Proof,
        ])
      ),
    } as any;
    const onProofsClaimed = jest.fn().mockResolvedValue(undefined);

    const passA = recoverPendingMintQuotes({
      ownerPubkey: ownerA,
      buildWallet: async () => wallet,
      onProofsClaimed,
    });
    const passB = recoverPendingMintQuotes({
      ownerPubkey: ownerB,
      buildWallet: async () => wallet,
      onProofsClaimed,
    });

    resolveCheckA({ state: "PAID" });
    const [resA, resB] = await Promise.all([passA, passB]);

    expect(resA.recovered).toBe(1);
    expect(resB.recovered).toBe(1);
    expect(getPendingMintQuotes()).toEqual([]);
  });
});
