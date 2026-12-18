import type { Proof } from "@cashu/cashu-ts";
import {
  getPendingWalletMelts,
  recordPendingWalletMelt,
  removePendingWalletMelt,
  resolvePendingWalletMelt,
} from "../pending-wallet-melts";
import { storage, STORAGE_KEYS } from "@/utils/storage";

const mockLoadMint = jest.fn();
const mockCheckMeltQuote = jest.fn();
const mockCheckProofsStates = jest.fn();

jest.mock("@cashu/cashu-ts", () => ({
  Mint: jest.fn().mockImplementation((url: string) => ({ mintUrl: url })),
  Wallet: jest.fn().mockImplementation(() => ({
    loadMint: mockLoadMint,
    checkMeltQuoteBolt11: mockCheckMeltQuote,
    checkProofsStates: mockCheckProofsStates,
  })),
}));

jest.mock("@/utils/nostr/nostr-helper-functions", () => ({
  publishProofEvent: jest.fn().mockResolvedValue(undefined),
}));

const mkProof = (amount: number, secret: string): Proof =>
  ({ id: "ks1", amount, secret, C: "02abc" }) as unknown as Proof;

describe("pending-wallet-melts", () => {
  beforeEach(() => {
    window.localStorage.clear();
    jest.clearAllMocks();
    mockLoadMint.mockResolvedValue(undefined);
  });

  it("refuses records without an owner pubkey", () => {
    expect(() =>
      recordPendingWalletMelt({
        meltQuoteId: "q1",
        mintUrl: "https://mint.example",
        invoice: "lnbc1",
        ownerPubkey: "",
        status: "pending",
        recoverableProofs: [],
        quarantinedProofs: [],
        errorMessage: "pending",
      })
    ).toThrow(/owner identity/);
  });

  it("stores, upserts, and removes by meltQuoteId", () => {
    const proof = mkProof(10, "s1");
    recordPendingWalletMelt({
      meltQuoteId: "q1",
      mintUrl: "https://mint.example",
      invoice: "lnbc1",
      ownerPubkey: "owner-1",
      status: "pending",
      recoverableProofs: [],
      quarantinedProofs: [proof],
      errorMessage: "pending",
    });
    recordPendingWalletMelt({
      meltQuoteId: "q1",
      mintUrl: "https://mint.example",
      invoice: "lnbc1",
      ownerPubkey: "owner-1",
      status: "unknown",
      recoverableProofs: [],
      quarantinedProofs: [proof],
      errorMessage: "unknown",
    });

    expect(getPendingWalletMelts()).toHaveLength(1);
    expect(getPendingWalletMelts()[0]?.status).toBe("unknown");
    removePendingWalletMelt("q1");
    expect(getPendingWalletMelts()).toHaveLength(0);
  });

  it("refuses resolution for a different owner pubkey", async () => {
    const rec = recordPendingWalletMelt({
      meltQuoteId: "q-owner",
      mintUrl: "https://mint.example",
      invoice: "lnbc1",
      ownerPubkey: "owner-A",
      status: "pending",
      recoverableProofs: [mkProof(10, "k1")],
      quarantinedProofs: [mkProof(50, "s1")],
      errorMessage: "pending",
    });
    const res = await resolvePendingWalletMelt(
      rec,
      {} as any,
      {} as any,
      "owner-B"
    );
    expect(res).toEqual({ status: "not-owner" });
    expect(getPendingWalletMelts()).toHaveLength(1);
  });

  it("recovers unspent proofs on UNPAID quote, deduping existing tokens and clearing record", async () => {
    const keep = mkProof(12, "keep-1");
    const send = mkProof(52, "send-1");
    storage.setJson(STORAGE_KEYS.TOKENS, [keep]);
    const rec = recordPendingWalletMelt({
      meltQuoteId: "q-unpaid",
      mintUrl: "https://mint.example",
      invoice: "lnbc52",
      ownerPubkey: "owner-A",
      status: "pending",
      recoverableProofs: [keep],
      quarantinedProofs: [send],
      errorMessage: "pending",
    });
    mockCheckMeltQuote.mockResolvedValue({ state: "UNPAID" });
    mockCheckProofsStates.mockResolvedValue([{ state: "UNSPENT" }]);

    const res = await resolvePendingWalletMelt(
      rec,
      {} as any,
      {} as any,
      "owner-A"
    );
    expect(res).toEqual({ status: "recovered", recoveredAmount: 52 });
    expect(getPendingWalletMelts()).toHaveLength(0);
    expect(
      storage.getJson<Proof[]>(STORAGE_KEYS.TOKENS, []).map((p) => p.secret)
    ).toEqual(["keep-1", "send-1"]);
  });

  it("keeps record if wallet storage write cannot be verified", async () => {
    const send = mkProof(30, "unverified-send");
    const rec = recordPendingWalletMelt({
      meltQuoteId: "q-write-fail",
      mintUrl: "https://mint.example",
      invoice: "lnbc30",
      ownerPubkey: "owner-A",
      status: "pending",
      recoverableProofs: [],
      quarantinedProofs: [send],
      errorMessage: "pending",
    });
    mockCheckMeltQuote.mockResolvedValue({ state: "UNPAID" });
    mockCheckProofsStates.mockResolvedValue([{ state: "UNSPENT" }]);
    const origSetJson = storage.setJson.bind(storage);
    const spy = jest.spyOn(storage, "setJson").mockImplementation((k, v) => {
      if (k === STORAGE_KEYS.TOKENS) return;
      origSetJson(k, v);
    });

    const res = await resolvePendingWalletMelt(
      rec,
      {} as any,
      {} as any,
      "owner-A"
    );
    spy.mockRestore();
    expect(res.status).toBe("unknown");
    expect(getPendingWalletMelts()).toHaveLength(1);
  });
});
