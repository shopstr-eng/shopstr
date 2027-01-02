import {
  cashuAmountToNumber,
  summarizeMintBalances,
  sumProofAmounts,
} from "@/utils/cashu/proof-amount";

describe("proof-amount", () => {
  it("accepts cashu-ts Amount-like objects", () => {
    expect(cashuAmountToNumber({ toNumber: () => 21 })).toBe(21);
  });

  it("accepts JSON-restored numeric amounts", () => {
    expect(
      sumProofAmounts([
        { amount: 10 } as any,
        { amount: "20" } as any,
        { amount: { toNumber: () => 3 } } as any,
      ])
    ).toBe(33);
  });

  it("rejects invalid proof amounts", () => {
    expect(() => cashuAmountToNumber({})).toThrow("Invalid Cashu proof amount");
    expect(() => cashuAmountToNumber("not-a-number")).toThrow(
      "Invalid Cashu proof amount"
    );
  });

  describe("summarizeMintBalances", () => {
    it("attributes balances across multiple mints, marks active mint, and separates unmapped proofs", () => {
      const result = summarizeMintBalances({
        mints: ["https://mint-a.example", "https://mint-b.example"],
        proofs: [
          { id: "keyset-a1", amount: 300 },
          { id: "keyset-b1", amount: 700 },
          { id: "unknown-keyset", amount: 50 },
        ],
        mintKeysetIds: {
          "https://mint-a.example": ["keyset-a1"],
          "https://mint-b.example": ["keyset-b1"],
        },
        failedMints: { "https://mint-b.example": false },
      });

      expect(result).toEqual({
        totalBalance: 1050,
        activeMintBalance: 300,
        perMintBalances: [
          {
            mintUrl: "https://mint-a.example",
            balance: 300,
            isActive: true,
            isUnavailable: false,
          },
          {
            mintUrl: "https://mint-b.example",
            balance: 700,
            isActive: false,
            isUnavailable: false,
          },
        ],
        unmappedBalance: 50,
      });
    });

    it("tracks unavailable mints without failing other mints", () => {
      const result = summarizeMintBalances({
        mints: ["https://offline.example", "https://online.example"],
        proofs: [
          { id: "offline-keyset", amount: 250 },
          { id: "online-keyset", amount: 500 },
        ],
        mintKeysetIds: {
          "https://online.example": ["online-keyset"],
        },
        failedMints: { "https://offline.example": true },
      });

      expect(result).toEqual({
        totalBalance: 750,
        activeMintBalance: 0,
        perMintBalances: [
          {
            mintUrl: "https://offline.example",
            balance: 250 > 0 ? 0 : 0,
            isActive: true,
            isUnavailable: true,
          },
          {
            mintUrl: "https://online.example",
            balance: 500,
            isActive: false,
            isUnavailable: false,
          },
        ],
        unmappedBalance: 250,
      });
    });
  });
});
