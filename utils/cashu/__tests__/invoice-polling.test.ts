import {
  DEFAULT_INVOICE_EXPIRY_SECONDS,
  formatInvoiceCountdown,
  getInvoiceExpiresAtMs,
  getInvoicePollDelayMs,
  verifyAndCleanupCancelledMintQuote,
  waitForPollInterval,
} from "../invoice-polling";
import {
  getPendingMintQuotes,
  recordPendingMintQuote,
} from "../pending-mint-operations";

const mockCheckMintQuoteBolt11 = jest.fn();
const mockLoadMint = jest.fn();

jest.mock("@cashu/cashu-ts", () => ({
  Mint: jest.fn().mockImplementation((mintUrl: string) => ({ mintUrl })),
  Wallet: jest.fn().mockImplementation(() => ({
    loadMint: mockLoadMint,
    checkMintQuoteBolt11: mockCheckMintQuoteBolt11,
  })),
}));

const mockInvoiceCtor = jest.fn();
jest.mock("@getalby/lightning-tools", () => ({
  Invoice: function MockInvoice(args: { pr: string }) {
    return mockInvoiceCtor(args);
  },
}));

describe("invoice-polling helpers", () => {
  beforeEach(() => {
    localStorage.clear();
    jest.clearAllMocks();
    mockLoadMint.mockResolvedValue(undefined);
  });

  describe("getInvoiceExpiresAtMs", () => {
    it("decodes timestamp + expiry from BOLT-11 invoice", () => {
      mockInvoiceCtor.mockReturnValueOnce({
        timestamp: 1_700_000_000,
        expiry: 900,
      });
      expect(getInvoiceExpiresAtMs("lnbc_valid", 1_700_000_000_000)).toBe(
        1_700_000_900_000
      );
    });

    it("defaults BOLT-11 expiry to 3600s when invoice.expiry is missing", () => {
      mockInvoiceCtor.mockReturnValueOnce({ timestamp: 1_700_000_000 });
      expect(getInvoiceExpiresAtMs("lnbc_no_expiry", 1_700_000_000_000)).toBe(
        (1_700_000_000 + DEFAULT_INVOICE_EXPIRY_SECONDS) * 1000
      );
    });

    it("falls back to nowMs + 3600s when Invoice constructor throws", () => {
      mockInvoiceCtor.mockImplementationOnce(() => {
        throw new Error("invalid bolt11");
      });
      expect(getInvoiceExpiresAtMs("not_a_bolt11", 5_000)).toBe(
        5_000 + DEFAULT_INVOICE_EXPIRY_SECONDS * 1000
      );
    });
  });

  describe("getInvoicePollDelayMs", () => {
    it("applies progressive backoff and clamps to remainingMs", () => {
      expect(getInvoicePollDelayMs(0, 120_000)).toBe(2_000);
      expect(getInvoicePollDelayMs(59_999, 120_000)).toBe(2_000);
      expect(getInvoicePollDelayMs(60_000, 120_000)).toBe(5_000);
      expect(getInvoicePollDelayMs(299_999, 120_000)).toBe(5_000);
      expect(getInvoicePollDelayMs(300_000, 120_000)).toBe(15_000);
      expect(getInvoicePollDelayMs(300_000, 4_000)).toBe(4_000);
      expect(getInvoicePollDelayMs(0, 0)).toBe(0);
    });
  });

  describe("waitForPollInterval", () => {
    it("resolves true after delay and false immediately when aborted", async () => {
      jest.useFakeTimers();
      try {
        const controller = new AbortController();
        const p1 = waitForPollInterval(2_000, controller.signal);
        await jest.advanceTimersByTimeAsync(2_000);
        await expect(p1).resolves.toBe(true);

        const p2 = waitForPollInterval(15_000, controller.signal);
        controller.abort();
        await expect(p2).resolves.toBe(false);
      } finally {
        jest.useRealTimers();
      }
    });
  });

  describe("formatInvoiceCountdown", () => {
    it("formats MM:SS and H:MM:SS", () => {
      expect(formatInvoiceCountdown(0)).toBe("00:00");
      expect(formatInvoiceCountdown(65_000)).toBe("01:05");
      expect(formatInvoiceCountdown(3_600_000)).toBe("1:00:00");
    });
  });

  describe("verifyAndCleanupCancelledMintQuote", () => {
    it("removes the record when the mint confirms UNPAID", async () => {
      recordPendingMintQuote({
        quoteId: "q-unpaid",
        mintUrl: "https://mint.example",
        amount: 1000,
        invoice: "lnbc1000",
      });
      mockCheckMintQuoteBolt11.mockResolvedValueOnce({ state: "UNPAID" });

      const res = await verifyAndCleanupCancelledMintQuote({
        quoteId: "q-unpaid",
      });

      expect(res).toBe("unpaid_removed");
      expect(getPendingMintQuotes()).toEqual([]);
    });

    it("promotes to paid_unclaimed when the mint confirms PAID", async () => {
      recordPendingMintQuote({
        quoteId: "q-paid",
        mintUrl: "https://mint.example",
        amount: 1000,
        invoice: "lnbc1000",
      });
      mockCheckMintQuoteBolt11.mockResolvedValueOnce({ state: "PAID" });

      const res = await verifyAndCleanupCancelledMintQuote({
        quoteId: "q-paid",
      });

      expect(res).toBe("paid_preserved");
      expect(getPendingMintQuotes()).toEqual([
        expect.objectContaining({
          quoteId: "q-paid",
          status: "paid_unclaimed",
        }),
      ]);
    });

    it("preserves awaiting_payment when the mint check fails", async () => {
      recordPendingMintQuote({
        quoteId: "q-err",
        mintUrl: "https://mint.example",
        amount: 1000,
        invoice: "lnbc1000",
      });
      mockCheckMintQuoteBolt11.mockRejectedValue(new Error("offline"));

      const res = await verifyAndCleanupCancelledMintQuote({
        quoteId: "q-err",
      });

      expect(res).toBe("unknown_preserved");
      expect(getPendingMintQuotes()).toEqual([
        expect.objectContaining({
          quoteId: "q-err",
          status: "awaiting_payment",
        }),
      ]);
    });
  });
});
