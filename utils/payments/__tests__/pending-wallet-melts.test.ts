import {
  clearPendingWalletMelt,
  getPendingWalletMelts,
  recordPendingWalletMelt,
} from "../pending-wallet-melts";

describe("pending-wallet-melts", () => {
  beforeEach(() => {
    window.localStorage.clear();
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

  it("stores and upserts by meltQuoteId", () => {
    const proof = {
      id: "kid",
      amount: 10,
      secret: "s1",
      C: "C1",
    } as any;
    recordPendingWalletMelt({
      meltQuoteId: "q1",
      mintUrl: "https://mint.example",
      invoice: "lnbc1",
      ownerPubkey: "npub1",
      status: "pending",
      recoverableProofs: [],
      quarantinedProofs: [proof],
      errorMessage: "pending",
    });
    recordPendingWalletMelt({
      meltQuoteId: "q1",
      mintUrl: "https://mint.example",
      invoice: "lnbc1",
      ownerPubkey: "npub1",
      status: "unknown",
      recoverableProofs: [],
      quarantinedProofs: [proof],
      errorMessage: "unknown",
    });

    const records = getPendingWalletMelts();
    expect(records).toHaveLength(1);
    expect(records[0]?.status).toBe("unknown");
    expect(records[0]?.quarantinedProofs[0]?.secret).toBe("s1");
  });

  it("clears only the matching meltQuoteId record", () => {
    const proof = {
      id: "kid",
      amount: 10,
      secret: "s1",
      C: "C1",
    } as any;
    recordPendingWalletMelt({
      meltQuoteId: "q1",
      mintUrl: "https://mint.example",
      invoice: "lnbc1",
      ownerPubkey: "npub1",
      status: "pending",
      recoverableProofs: [],
      quarantinedProofs: [proof],
      errorMessage: "pending",
    });
    recordPendingWalletMelt({
      meltQuoteId: "q2",
      mintUrl: "https://mint.example",
      invoice: "lnbc2",
      ownerPubkey: "npub1",
      status: "pending",
      recoverableProofs: [],
      quarantinedProofs: [proof],
      errorMessage: "pending",
    });

    clearPendingWalletMelt("q1");

    const remaining = getPendingWalletMelts();
    expect(remaining).toHaveLength(1);
    expect(remaining[0]?.meltQuoteId).toBe("q2");

    clearPendingWalletMelt("non-existent");
    expect(getPendingWalletMelts()).toHaveLength(1);
  });
});
