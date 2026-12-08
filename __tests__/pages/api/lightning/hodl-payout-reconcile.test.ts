const applyRateLimitMock = jest.fn();
const verifyNip98RequestMock = jest.fn();
const getHodlOrderForActorMock = jest.fn();
const withHodlPayoutMock = jest.fn();
const trackPaymentMock = jest.fn();
const sendPaymentMock = jest.fn();
const lightningFetchMock = jest.fn();
const requestInvoiceMock = jest.fn();
const decodeInvoiceMock = jest.fn();
const nostrFetchWithStatusMock = jest.fn();
const nostrCloseMock = jest.fn();

jest.mock("@/utils/rate-limit", () => ({
  applyRateLimit: (...args: unknown[]) => applyRateLimitMock(...args),
}));

jest.mock("@/utils/nostr/nip98-auth", () => ({
  verifyNip98Request: (...args: unknown[]) => verifyNip98RequestMock(...args),
}));

jest.mock("@/utils/db/hodl-order-store", () => ({
  getHodlOrderForActor: (...args: unknown[]) =>
    getHodlOrderForActorMock(...args),
}));

jest.mock("@/utils/db/hodl-payout-store", () => ({
  withHodlPayout: (...args: unknown[]) => withHodlPayoutMock(...args),
  listOwedHodlPayouts: jest.fn(),
}));

jest.mock("@/utils/lightning/lnd-payment-client", () => {
  class LndPaymentError extends Error {
    grpcCode?: number;
    constructor(message: string, grpcCode?: number) {
      super(message);
      this.name = "LndPaymentError";
      this.grpcCode = grpcCode;
    }
  }
  return {
    LndPaymentError,
    getLndPaymentClient: () => ({
      trackPayment: (...args: unknown[]) => trackPaymentMock(...args),
      sendPayment: (...args: unknown[]) => sendPaymentMock(...args),
    }),
  };
});

jest.mock("@getalby/lightning-tools", () => ({
  Invoice: jest
    .fn()
    .mockImplementation((args: { pr: string }) => decodeInvoiceMock(args.pr)),
  LightningAddress: jest.fn().mockImplementation((address: string) => ({
    address,
    fetch: (...args: unknown[]) => lightningFetchMock(...args),
    requestInvoice: (...args: unknown[]) => requestInvoiceMock(...args),
  })),
}));

jest.mock("@/utils/nostr/nostr-manager", () => ({
  NostrManager: class {
    fetchWithStatus(...args: unknown[]) {
      return nostrFetchWithStatusMock(...args);
    }
    close() {
      nostrCloseMock();
    }
  },
}));

jest.mock("@/utils/nostr/relay-config", () => ({
  getDefaultRelays: () => ["wss://relay.example"],
  withBlastr: (relays: string[]) => relays,
}));

import handler from "@/pages/api/lightning/hodl-payout-reconcile";

const PAYMENT_HASH = "a".repeat(64);
const PAYOUT_INVOICE_HASH = "c".repeat(64);
const SENSITIVE_PREIMAGE = "f".repeat(64);
const BUYER_PUBKEY = "1".repeat(64);
const SELLER_PUBKEY = "2".repeat(64);
const ARBITER_PUBKEY = "3".repeat(64);
const STRANGER_PUBKEY = "9".repeat(64);
const RECORDED_INVOICE = "lnbc420n1recordedinvoice";

function makeOrder(overrides: Record<string, unknown> = {}) {
  return {
    paymentHash: PAYMENT_HASH,
    buyerPubkey: BUYER_PUBKEY,
    sellerPubkey: SELLER_PUBKEY,
    arbiterPubkey: ARBITER_PUBKEY,
    amountSats: 42,
    status: "settled",
    payoutStatus: "pending",
    createdAt: 1_700_000_000,
    details: null,
    ...overrides,
  };
}

function makePayoutRow(overrides: Record<string, unknown> = {}) {
  const row: any = {
    orderStatus: "settled",
    sellerNostrPubkey: SELLER_PUBKEY,
    amountSats: 42,
    status: "pending",
    invoice: RECORDED_INVOICE,
    attemptCount: 1,
    saveInvoice: jest.fn(async (inv: string) => {
      row.invoice = inv;
    }),
    recordAttempt: jest.fn(async () => {
      row.attemptCount += 1;
    }),
    finish: jest.fn(async (status: string, reason: string | null) => {
      row.status = status;
      row.lastError = reason;
    }),
    ...overrides,
  };
  return row;
}

function createResponse() {
  return {
    setHeader: jest.fn(),
    statusCode: 200,
    jsonBody: undefined as unknown,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.jsonBody = payload;
      return this;
    },
  };
}

function createRequest(
  body: unknown = { paymentHash: PAYMENT_HASH },
  method = "POST"
) {
  return {
    method,
    headers: { authorization: "Nostr signed-event" },
    body,
  } as any;
}

describe("/api/lightning/hodl-payout-reconcile", () => {
  const originalProvider = process.env.HODL_INVOICE_PROVIDER;
  let consoleErrorSpy: jest.SpyInstance;
  let consoleLogSpy: jest.SpyInstance;
  let consoleWarnSpy: jest.SpyInstance;
  let payoutRow: ReturnType<typeof makePayoutRow>;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.HODL_INVOICE_PROVIDER = "lnd";

    consoleErrorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    consoleLogSpy = jest.spyOn(console, "log").mockImplementation(() => {});
    consoleWarnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});

    applyRateLimitMock.mockReturnValue(true);
    verifyNip98RequestMock.mockResolvedValue({
      ok: true,
      pubkey: SELLER_PUBKEY,
    });
    getHodlOrderForActorMock.mockResolvedValue(makeOrder());

    payoutRow = makePayoutRow();
    withHodlPayoutMock.mockImplementation(async (_hash, work) =>
      work(payoutRow)
    );
    decodeInvoiceMock.mockImplementation((pr: string) => ({
      paymentRequest: pr,
      paymentHash: PAYOUT_INVOICE_HASH,
      satoshi: 42,
      hasExpired: () => false,
    }));
    trackPaymentMock.mockResolvedValue({ status: "succeeded" });
    sendPaymentMock.mockResolvedValue({ status: "succeeded" });
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
    consoleLogSpy.mockRestore();
    consoleWarnSpy.mockRestore();
  });

  afterAll(() => {
    if (originalProvider === undefined) {
      delete process.env.HODL_INVOICE_PROVIDER;
    } else {
      process.env.HODL_INVOICE_PROVIDER = originalProvider;
    }
  });

  function expectNoSecretLeak(
    res: ReturnType<typeof createResponse>,
    secret = SENSITIVE_PREIMAGE
  ) {
    expect(JSON.stringify(res.jsonBody ?? null)).not.toContain(secret);
    for (const spy of [consoleErrorSpy, consoleLogSpy, consoleWarnSpy]) {
      const rendered = spy.mock.calls
        .flat()
        .map((item: unknown) =>
          item instanceof Error
            ? `${item.message}\n${item.stack ?? ""}`
            : typeof item === "string"
              ? item
              : JSON.stringify(item)
        )
        .join("\n");
      expect(rendered).not.toContain(secret);
    }
  }

  it("sets Cache-Control: private, no-store", async () => {
    const res = createResponse();
    await handler(createRequest(), res as any);

    expect(res.setHeader).toHaveBeenCalledWith(
      "Cache-Control",
      "private, no-store"
    );
  });

  it.each(["GET", "PUT", "DELETE", "PATCH"])(
    "rejects %s requests with 405",
    async (method) => {
      const res = createResponse();
      await handler(createRequest(undefined, method), res as any);

      expect(res.statusCode).toBe(405);
      expect(res.jsonBody).toEqual({ error: "Method not allowed" });
      expect(applyRateLimitMock).not.toHaveBeenCalled();
      expect(verifyNip98RequestMock).not.toHaveBeenCalled();
      expect(withHodlPayoutMock).not.toHaveBeenCalled();
    }
  );

  it("stops at the rate limiter without authenticating or touching storage", async () => {
    applyRateLimitMock.mockReturnValue(false);
    const req = createRequest();
    const res = createResponse();

    await handler(req, res as any);

    expect(applyRateLimitMock).toHaveBeenCalledWith(
      req,
      res,
      "hodl-payout-reconcile",
      { limit: 10, windowMs: 60_000 }
    );
    expect(verifyNip98RequestMock).not.toHaveBeenCalled();
    expect(getHodlOrderForActorMock).not.toHaveBeenCalled();
    expect(withHodlPayoutMock).not.toHaveBeenCalled();
  });

  it("rejects unauthenticated or tampered NIP-98 requests with 401", async () => {
    verifyNip98RequestMock.mockResolvedValue({
      ok: false,
      error: "Missing NIP-98 authorization header",
    });
    const req = createRequest();
    const res = createResponse();

    await handler(req, res as any);

    expect(verifyNip98RequestMock).toHaveBeenCalledWith(req, "POST");
    expect(res.statusCode).toBe(401);
    expect(res.jsonBody).toEqual({
      error: "Missing NIP-98 authorization header",
    });
    expect(getHodlOrderForActorMock).not.toHaveBeenCalled();
    expect(withHodlPayoutMock).not.toHaveBeenCalled();
  });

  it.each([
    ["a null body", null],
    ["an undefined body", undefined],
    ["a primitive body", "not-json"],
    ["an array body", [PAYMENT_HASH]],
    [
      "an array body carrying a paymentHash property",
      Object.assign([], { paymentHash: PAYMENT_HASH }),
    ],
    ["an empty object", {}],
    ["a non-string paymentHash", { paymentHash: 12345 }],
    ["a short paymentHash", { paymentHash: "a".repeat(63) }],
    ["a non-hex paymentHash", { paymentHash: "g".repeat(64) }],
    [
      "a body trying to override the payout destination",
      { paymentHash: PAYMENT_HASH, address: "attacker@evil.example" },
    ],
    [
      "a body trying to replace the recorded payout invoice",
      { paymentHash: PAYMENT_HASH, invoice: "lnbc1attacker" },
    ],
    [
      "a body trying to clear an uncertain/abandoned status",
      { paymentHash: PAYMENT_HASH, clear: true },
    ],
  ])("rejects %s with 400 before touching storage", async (_label, body) => {
    const res = createResponse();
    await handler(
      {
        method: "POST",
        headers: { authorization: "Nostr signed-event" },
        body,
      } as any,
      res as any
    );

    expect(res.statusCode).toBe(400);
    expect(res.jsonBody).toEqual({ error: "Invalid request" });
    expect(getHodlOrderForActorMock).not.toHaveBeenCalled();
    expect(withHodlPayoutMock).not.toHaveBeenCalled();
  });

  describe("authorization and order lifecycle gates", () => {
    it("allows the committed seller to reconcile a settled order", async () => {
      const res = createResponse();
      await handler(createRequest(), res as any);

      expect(res.statusCode).toBe(200);
      expect(res.jsonBody).toEqual({ status: "already_paid" });
      expect(payoutRow.finish).toHaveBeenCalledWith("paid", null);
    });

    it("allows the committed arbiter to reconcile a settled order", async () => {
      verifyNip98RequestMock.mockResolvedValue({
        ok: true,
        pubkey: ARBITER_PUBKEY,
      });

      const res = createResponse();
      await handler(createRequest(), res as any);

      expect(res.statusCode).toBe(200);
      expect(res.jsonBody).toEqual({ status: "already_paid" });
    });

    it("normalizes uppercase paymentHash and pubkey casing before querying", async () => {
      verifyNip98RequestMock.mockResolvedValue({
        ok: true,
        pubkey: SELLER_PUBKEY.toUpperCase(),
      });

      const res = createResponse();
      await handler(
        createRequest({ paymentHash: PAYMENT_HASH.toUpperCase() }),
        res as any
      );

      expect(res.statusCode).toBe(200);
      expect(getHodlOrderForActorMock).toHaveBeenCalledWith(
        PAYMENT_HASH,
        SELLER_PUBKEY
      );
      expect(withHodlPayoutMock).toHaveBeenCalledWith(
        PAYMENT_HASH,
        expect.any(Function)
      );
    });

    it("returns 404 — not 403 — when the buyer requests seller payout reconciliation", async () => {
      verifyNip98RequestMock.mockResolvedValue({
        ok: true,
        pubkey: BUYER_PUBKEY,
      });
      getHodlOrderForActorMock.mockResolvedValue(makeOrder());

      const res = createResponse();
      await handler(createRequest(), res as any);

      expect(res.statusCode).toBe(404);
      expect(res.jsonBody).toEqual({ error: "No such order" });
      expect(withHodlPayoutMock).not.toHaveBeenCalled();
    });

    it("returns 404 when a stranger or nonexistent paymentHash is queried", async () => {
      verifyNip98RequestMock.mockResolvedValue({
        ok: true,
        pubkey: STRANGER_PUBKEY,
      });
      getHodlOrderForActorMock.mockResolvedValue(null);

      const res = createResponse();
      await handler(createRequest(), res as any);

      expect(res.statusCode).toBe(404);
      expect(res.jsonBody).toEqual({ error: "No such order" });
      expect(withHodlPayoutMock).not.toHaveBeenCalled();
    });

    it.each(["open", "accepted", "cancelled"])(
      "returns 409 without touching payouts when the escrow order status is %s",
      async (status) => {
        getHodlOrderForActorMock.mockResolvedValue(makeOrder({ status }));

        const res = createResponse();
        await handler(createRequest(), res as any);

        expect(res.statusCode).toBe(409);
        expect(res.jsonBody).toEqual({
          error: "Escrow has not been released",
        });
        expect(withHodlPayoutMock).not.toHaveBeenCalled();
        expect(sendPaymentMock).not.toHaveBeenCalled();
      }
    );
  });

  describe("payout reconciliation safety invariants", () => {
    it("never clears, replaces, or resends an uncertain in-flight payout", async () => {
      trackPaymentMock.mockResolvedValue({ status: "unknown" });

      const res = createResponse();
      await handler(createRequest(), res as any);

      expect(res.statusCode).toBe(200);
      expect(res.jsonBody).toEqual({ status: "unverified" });
      expect(payoutRow.invoice).toBe(RECORDED_INVOICE);
      expect(payoutRow.saveInvoice).not.toHaveBeenCalled();
      expect(requestInvoiceMock).not.toHaveBeenCalled();
      expect(sendPaymentMock).not.toHaveBeenCalled();
      expect(payoutRow.finish).toHaveBeenCalledWith(
        "pending",
        "Payment still in flight"
      );
    });

    it("never clears or replaces the recorded invoice when LND tracking is unreachable", async () => {
      trackPaymentMock.mockRejectedValue(
        new Error(`LND unavailable ${SENSITIVE_PREIMAGE}`)
      );

      const res = createResponse();
      await handler(createRequest(), res as any);

      expect(res.statusCode).toBe(200);
      expect(res.jsonBody).toEqual({ status: "unverified" });
      expect(payoutRow.invoice).toBe(RECORDED_INVOICE);
      expect(payoutRow.saveInvoice).not.toHaveBeenCalled();
      expect(requestInvoiceMock).not.toHaveBeenCalled();
      expect(sendPaymentMock).not.toHaveBeenCalled();
      expectNoSecretLeak(res);
    });

    it("keeps an abandoned payout abandoned without resending or mutating destination when unpaid in LND", async () => {
      payoutRow = makePayoutRow({ status: "abandoned" });
      trackPaymentMock.mockResolvedValue({ status: "not_found" });

      const res = createResponse();
      await handler(createRequest(), res as any);

      expect(res.statusCode).toBe(200);
      expect(res.jsonBody).toEqual({ status: "abandoned" });
      expect(payoutRow.invoice).toBe(RECORDED_INVOICE);
      expect(payoutRow.saveInvoice).not.toHaveBeenCalled();
      expect(nostrFetchWithStatusMock).not.toHaveBeenCalled();
      expect(requestInvoiceMock).not.toHaveBeenCalled();
      expect(sendPaymentMock).not.toHaveBeenCalled();
      expect(payoutRow.finish).toHaveBeenCalledWith(
        "abandoned",
        expect.stringContaining("Do not replace its recorded invoice")
      );
    });

    it("reconciles an abandoned payout to paid if LND later confirms the recorded invoice succeeded", async () => {
      payoutRow = makePayoutRow({ status: "abandoned" });
      trackPaymentMock.mockResolvedValue({ status: "succeeded" });

      const res = createResponse();
      await handler(createRequest(), res as any);

      expect(res.statusCode).toBe(200);
      expect(res.jsonBody).toEqual({ status: "already_paid" });
      expect(payoutRow.finish).toHaveBeenCalledWith("paid", null);
      expect(sendPaymentMock).not.toHaveBeenCalled();
      expect(requestInvoiceMock).not.toHaveBeenCalled();
    });

    it("retries the exact recorded invoice without fetching a new destination after a definitive LND failure", async () => {
      trackPaymentMock.mockResolvedValue({ status: "failed" });
      sendPaymentMock.mockResolvedValue({ status: "succeeded" });

      const res = createResponse();
      await handler(createRequest(), res as any);

      expect(res.statusCode).toBe(200);
      expect(res.jsonBody).toEqual({ status: "paid" });
      expect(nostrFetchWithStatusMock).not.toHaveBeenCalled();
      expect(requestInvoiceMock).not.toHaveBeenCalled();
      expect(sendPaymentMock).toHaveBeenCalledWith({
        paymentRequest: RECORDED_INVOICE,
        feeLimitSat: 10,
      });
      expect(Object.keys(res.jsonBody as object)).toEqual(["status"]);
    });

    it("returns 503 without leaking secrets when order store lookup throws", async () => {
      getHodlOrderForActorMock.mockRejectedValue(
        new Error(`decryption failed for key ${SENSITIVE_PREIMAGE}`)
      );

      const res = createResponse();
      await handler(createRequest(), res as any);

      expect(res.statusCode).toBe(503);
      expect(res.jsonBody).toEqual({
        error: "Payout reconciliation temporarily unavailable",
      });
      expectNoSecretLeak(res);
    });

    it("never leaks recorded invoices, payment hashes, or preimages in the response or logs when payout store throws", async () => {
      withHodlPayoutMock.mockRejectedValue(
        new Error(
          `pg error preimage=${SENSITIVE_PREIMAGE} inv=${RECORDED_INVOICE}`
        )
      );

      const res = createResponse();
      await handler(createRequest(), res as any);

      expect(res.statusCode).toBe(200);
      expect(res.jsonBody).toEqual({ status: "unverified" });
      expectNoSecretLeak(res, SENSITIVE_PREIMAGE);
      expectNoSecretLeak(res, RECORDED_INVOICE);
    });
  });
});
