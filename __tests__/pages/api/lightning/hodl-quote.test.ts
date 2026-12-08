const applyRateLimitMock = jest.fn();
const verifyNip98RequestMock = jest.fn();
const fetchProductByIdFromDbMock = jest.fn();
const fetchProductByDTagAndPubkeyMock = jest.fn();
const fetchShopProfileByPubkeyFromDbMock = jest.fn();
const validateDiscountCodeMock = jest.fn();
const getSatoshiValueMock = jest.fn();

jest.mock("@/utils/rate-limit", () => ({
  applyRateLimit: (...args: unknown[]) => applyRateLimitMock(...args),
}));

jest.mock("@/utils/nostr/nip98-auth", () => ({
  verifyNip98Request: (...args: unknown[]) => verifyNip98RequestMock(...args),
}));

jest.mock("@/utils/db/db-service", () => {
  class DatabaseUnavailableError extends Error {
    constructor(message = "Database unavailable") {
      super(message);
      this.name = "DatabaseUnavailableError";
    }
  }
  return {
    DatabaseUnavailableError,
    fetchProductByIdFromDb: (...args: unknown[]) =>
      fetchProductByIdFromDbMock(...args),
    fetchProductByDTagAndPubkey: (...args: unknown[]) =>
      fetchProductByDTagAndPubkeyMock(...args),
    fetchShopProfileByPubkeyFromDb: (...args: unknown[]) =>
      fetchShopProfileByPubkeyFromDbMock(...args),
    validateDiscountCode: (...args: unknown[]) =>
      validateDiscountCodeMock(...args),
  };
});

jest.mock("@getalby/lightning-tools", () => ({
  getSatoshiValue: (...args: unknown[]) => getSatoshiValueMock(...args),
}));

jest.mock("@cashu/cashu-ts", () => {
  class HttpResponseError extends Error {}
  class RateLimitError extends Error {}
  return { HttpResponseError, RateLimitError };
});

import handler from "@/pages/api/lightning/hodl-quote";
import { DatabaseUnavailableError } from "@/utils/db/db-service";

const BUYER_PUBKEY = "1".repeat(64);
const SELLER_PUBKEY = "2".repeat(64);
const PRODUCT_ID = "d".repeat(64);
const CHECKOUT_ID = "550e8400-e29b-41d4-a716-446655440000";

function makeProductEvent(
  overrides: {
    priceTag?: string[];
    currency?: string;
    extraTags?: string[][];
  } = {}
) {
  const priceTag = overrides.priceTag ?? [
    "price",
    "150",
    overrides.currency ?? "sats",
  ];
  return {
    id: PRODUCT_ID,
    pubkey: SELLER_PUBKEY,
    created_at: 1_700_000_000,
    kind: 30402,
    content: "",
    sig: "sig",
    tags: [
      ["title", "Escrow Cart Item"],
      ["d", "hodl-quote-item"],
      priceTag,
      ...(overrides.extraTags ?? []),
    ],
  };
}

function setListing(event: unknown) {
  fetchProductByIdFromDbMock.mockResolvedValue(event);
  fetchProductByDTagAndPubkeyMock.mockResolvedValue(event);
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
  body: unknown = { productId: PRODUCT_ID, formType: "contact" },
  method = "POST"
) {
  return {
    method,
    headers: { authorization: "Nostr signed-event" },
    body,
  } as any;
}

function createRawBodyRequest(body: unknown, method = "POST") {
  return {
    method,
    headers: { authorization: "Nostr signed-event" },
    body,
  } as any;
}

describe("/api/lightning/hodl-quote", () => {
  const originalCltvDelta = process.env.HODL_HOLD_CLTV_DELTA;
  const originalAllowShipping = process.env.NEXT_PUBLIC_HODL_ALLOW_SHIPPING;

  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.HODL_HOLD_CLTV_DELTA;
    delete process.env.NEXT_PUBLIC_HODL_ALLOW_SHIPPING;

    applyRateLimitMock.mockReturnValue(true);
    verifyNip98RequestMock.mockResolvedValue({
      ok: true,
      pubkey: BUYER_PUBKEY,
    });
    setListing(makeProductEvent());
    fetchShopProfileByPubkeyFromDbMock.mockResolvedValue(null);
    validateDiscountCodeMock.mockResolvedValue({
      valid: true,
      discount_percentage: 10,
    });
    getSatoshiValueMock.mockResolvedValue(25_000);
  });

  afterAll(() => {
    if (originalCltvDelta === undefined) {
      delete process.env.HODL_HOLD_CLTV_DELTA;
    } else {
      process.env.HODL_HOLD_CLTV_DELTA = originalCltvDelta;
    }
    if (originalAllowShipping === undefined) {
      delete process.env.NEXT_PUBLIC_HODL_ALLOW_SHIPPING;
    } else {
      process.env.NEXT_PUBLIC_HODL_ALLOW_SHIPPING = originalAllowShipping;
    }
  });

  it("sets private no-store caching on responses", async () => {
    const res = createResponse();
    await handler(createRequest(), res as any);

    expect(res.setHeader).toHaveBeenCalledWith(
      "Cache-Control",
      "private, no-store"
    );
  });

  it.each(["GET", "PUT", "DELETE", "PATCH"])(
    "rejects %s requests with 405 before rate-limiting or authenticating",
    async (method) => {
      const res = createResponse();
      await handler(createRequest(undefined, method), res as any);

      expect(res.statusCode).toBe(405);
      expect(res.jsonBody).toEqual({ error: "Method not allowed" });
      expect(applyRateLimitMock).not.toHaveBeenCalled();
      expect(verifyNip98RequestMock).not.toHaveBeenCalled();
      expect(fetchProductByIdFromDbMock).not.toHaveBeenCalled();
    }
  );

  it("stops immediately when rate-limited without authenticating", async () => {
    applyRateLimitMock.mockReturnValue(false);
    const req = createRequest();
    const res = createResponse();

    await handler(req, res as any);

    expect(applyRateLimitMock).toHaveBeenCalledWith(req, res, "hodl-quote", {
      limit: 100,
      windowMs: 60_000,
    });
    expect(verifyNip98RequestMock).not.toHaveBeenCalled();
    expect(fetchProductByIdFromDbMock).not.toHaveBeenCalled();
  });

  it("requires a valid NIP-98 POST authorization covering the body", async () => {
    verifyNip98RequestMock.mockResolvedValue({
      ok: false,
      error: "Authorization payload mismatch",
    });
    const req = createRequest();
    const res = createResponse();

    await handler(req, res as any);

    expect(verifyNip98RequestMock).toHaveBeenCalledWith(req, "POST");
    expect(res.statusCode).toBe(401);
    expect(res.jsonBody).toEqual({ error: "Authorization payload mismatch" });
    expect(fetchProductByIdFromDbMock).not.toHaveBeenCalled();
  });

  it.each([
    ["a null body", null],
    ["an undefined body", undefined],
    ["a string body", "not-an-object"],
    ["a numeric body", 42],
    ["an array body", []],
    [
      "an array body carrying productId properties",
      Object.assign([], { productId: PRODUCT_ID, formType: "contact" }),
    ],
    ["a missing productId", { formType: "contact" }],
    ["a malformed productId", { productId: "not-hex", formType: "contact" }],
    [
      "a caller-supplied zero amountSats",
      { productId: PRODUCT_ID, formType: "contact", amountSats: 0 },
    ],
    [
      "a caller-supplied negative amountSats",
      { productId: PRODUCT_ID, formType: "contact", amountSats: -150 },
    ],
    [
      "a caller-supplied NaN amountSats",
      { productId: PRODUCT_ID, formType: "contact", amountSats: Number.NaN },
    ],
    [
      "a caller-supplied positive amountSats",
      { productId: PRODUCT_ID, formType: "contact", amountSats: 150 },
    ],
    [
      "an unknown key",
      {
        productId: PRODUCT_ID,
        formType: "contact",
        arbiterNostrPubkey: "a".repeat(64),
      },
    ],
    ["an invalid formType", { productId: PRODUCT_ID, formType: "combined" }],
    [
      "a zero quantity",
      { productId: PRODUCT_ID, formType: "contact", quantity: 0 },
    ],
    [
      "a negative quantity",
      { productId: PRODUCT_ID, formType: "contact", quantity: -2 },
    ],
    [
      "a fractional quantity",
      { productId: PRODUCT_ID, formType: "contact", quantity: 1.5 },
    ],
    [
      "a quantity above 10000",
      { productId: PRODUCT_ID, formType: "contact", quantity: 10_001 },
    ],
    [
      "a malformed checkoutId",
      { productId: PRODUCT_ID, formType: "contact", checkoutId: "bad-id" },
    ],
    [
      "a non-string selectedSize",
      { productId: PRODUCT_ID, formType: "contact", selectedSize: 42 },
    ],
    [
      "an invalid fulfillment payload",
      {
        productId: PRODUCT_ID,
        formType: "contact",
        fulfillment: { unknownField: "value" },
      },
    ],
  ])(
    "rejects %s with 400 before touching the database",
    async (_label, body) => {
      const res = createResponse();
      await handler(createRawBodyRequest(body), res as any);

      expect(res.statusCode).toBe(400);
      expect(res.jsonBody).toEqual({ error: "Invalid checkout selections" });
      expect(fetchProductByIdFromDbMock).not.toHaveBeenCalled();
    }
  );

  it("quotes a single-item contact order and normalizes uppercase productId", async () => {
    const res = createResponse();
    await handler(
      createRequest({
        productId: PRODUCT_ID.toUpperCase(),
        formType: "contact",
        selectedVolume: "",
        discountCode: "   ",
      }),
      res as any
    );

    expect(res.statusCode).toBe(200);
    expect(res.jsonBody).toEqual({ amountSats: 150 });
    expect(fetchProductByIdFromDbMock).toHaveBeenCalledWith(PRODUCT_ID, {
      rethrow: true,
    });
  });

  it("quotes a multi-quantity cart line with discount code and checkout metadata", async () => {
    setListing(
      makeProductEvent({
        priceTag: ["price", "200", "sats"],
        extraTags: [["quantity", "5"]],
      })
    );
    validateDiscountCodeMock.mockResolvedValue({
      valid: true,
      discount_percentage: 10,
    });

    const res = createResponse();
    await handler(
      createRequest({
        productId: PRODUCT_ID,
        checkoutId: CHECKOUT_ID,
        quantity: 3,
        formType: "contact",
        discountCode: "SAVE10",
        fulfillment: { contact: "nostr:buyer", pickupLocation: "Downtown" },
      }),
      res as any
    );

    expect(res.statusCode).toBe(200);
    // 200 sats * 10% off = 180 sats unit * 3 = 540 sats
    expect(res.jsonBody).toEqual({ amountSats: 540 });
  });

  it("quotes a fiat-denominated listing using live satoshi conversion", async () => {
    setListing(makeProductEvent({ priceTag: ["price", "12.50", "USD"] }));
    getSatoshiValueMock.mockResolvedValue(25_000);

    const res = createResponse();
    await handler(createRequest(), res as any);

    expect(res.statusCode).toBe(200);
    expect(res.jsonBody).toEqual({ amountSats: 25_000 });
    expect(getSatoshiValueMock).toHaveBeenCalledWith({
      amount: 12.5,
      currency: "USD",
    });
  });

  it("re-resolves the latest listing event via d-tag rather than trusting a stale price", async () => {
    fetchProductByIdFromDbMock.mockResolvedValue(
      makeProductEvent({ priceTag: ["price", "150", "sats"] })
    );
    fetchProductByDTagAndPubkeyMock.mockResolvedValue(
      makeProductEvent({ priceTag: ["price", "450", "sats"] })
    );

    const res = createResponse();
    await handler(createRequest(), res as any);

    expect(res.statusCode).toBe(200);
    expect(res.jsonBody).toEqual({ amountSats: 450 });
  });

  describe("policy and shipping gates", () => {
    it("rejects shipping quotes with 400 when NEXT_PUBLIC_HODL_ALLOW_SHIPPING is not enabled", async () => {
      setListing(
        makeProductEvent({
          priceTag: ["price", "150", "sats"],
          extraTags: [["shipping", "Added Cost", "50", "sats"]],
        })
      );

      const res = createResponse();
      await handler(
        createRequest({ productId: PRODUCT_ID, formType: "shipping" }),
        res as any
      );

      expect(res.statusCode).toBe(400);
      expect(res.jsonBody).toEqual({
        error: "Lightning escrow supports pickup/contact orders only.",
      });
      expect(fetchProductByIdFromDbMock).not.toHaveBeenCalled();
    });

    it("allows shipping quotes and applies per-order shipping when NEXT_PUBLIC_HODL_ALLOW_SHIPPING=true", async () => {
      process.env.NEXT_PUBLIC_HODL_ALLOW_SHIPPING = "true";
      setListing(
        makeProductEvent({
          priceTag: ["price", "150", "sats"],
          extraTags: [["shipping", "Added Cost", "50", "sats"]],
        })
      );

      const res = createResponse();
      await handler(
        createRequest({
          productId: PRODUCT_ID,
          formType: "shipping",
          quantity: 2,
        }),
        res as any
      );

      expect(res.statusCode).toBe(200);
      expect(res.jsonBody).toEqual({ amountSats: 400 });
    });

    it.each(["47", "145", "0", "-10", "80.5", "not-a-number"])(
      "fails closed with 503 when HODL_HOLD_CLTV_DELTA=%s is outside 48–144, even for contact orders",
      async (cltv) => {
        process.env.HODL_HOLD_CLTV_DELTA = cltv;

        const res = createResponse();
        await handler(createRequest(), res as any);

        expect(res.statusCode).toBe(503);
        expect(res.jsonBody).toEqual({
          error: "Escrow quote temporarily unavailable",
        });
        expect(fetchProductByIdFromDbMock).not.toHaveBeenCalled();
      }
    );

    it.each(["48", "144"])(
      "accepts boundary HODL_HOLD_CLTV_DELTA=%s",
      async (cltv) => {
        process.env.HODL_HOLD_CLTV_DELTA = cltv;

        const res = createResponse();
        await handler(createRequest(), res as any);

        expect(res.statusCode).toBe(200);
        expect(res.jsonBody).toEqual({ amountSats: 150 });
      }
    );
  });

  describe("error mapping and privacy", () => {
    it("returns 404 when the listing does not exist", async () => {
      fetchProductByIdFromDbMock.mockResolvedValue(null);

      const res = createResponse();
      await handler(createRequest(), res as any);

      expect(res.statusCode).toBe(404);
      expect(res.jsonBody).toEqual({ error: "Listing not found" });
    });

    it("returns 400 with the safe validation message when stock is insufficient", async () => {
      setListing(
        makeProductEvent({
          priceTag: ["price", "150", "sats"],
          extraTags: [["quantity", "2"]],
        })
      );

      const res = createResponse();
      await handler(
        createRequest({
          productId: PRODUCT_ID,
          formType: "contact",
          quantity: 3,
        }),
        res as any
      );

      expect(res.statusCode).toBe(400);
      expect(res.jsonBody).toEqual({
        error: "Insufficient stock for this quantity",
      });
    });

    it("returns 400 when a discount code is invalid", async () => {
      validateDiscountCodeMock.mockResolvedValue({ valid: false });

      const res = createResponse();
      await handler(
        createRequest({
          productId: PRODUCT_ID,
          formType: "contact",
          discountCode: "EXPIRED",
        }),
        res as any
      );

      expect(res.statusCode).toBe(400);
      expect(res.jsonBody).toEqual({ error: "Invalid discount code" });
    });

    it("returns 503 without leaking internals on a database outage", async () => {
      fetchProductByIdFromDbMock.mockRejectedValue(
        new DatabaseUnavailableError("postgres://secret-password@db/shopstr")
      );

      const res = createResponse();
      await handler(createRequest(), res as any);

      expect(res.statusCode).toBe(503);
      expect(res.jsonBody).toEqual({
        error: "Escrow quote temporarily unavailable",
      });
      expect(JSON.stringify(res.jsonBody)).not.toContain("secret-password");
    });

    it("returns 503 without leaking internals when currency conversion fails", async () => {
      setListing(makeProductEvent({ priceTag: ["price", "10", "USD"] }));
      getSatoshiValueMock.mockRejectedValue(
        new Error("upstream token deadbeef".repeat(2))
      );

      const res = createResponse();
      await handler(createRequest(), res as any);

      expect(res.statusCode).toBe(503);
      expect(res.jsonBody).toEqual({
        error: "Escrow quote temporarily unavailable",
      });
      expect(JSON.stringify(res.jsonBody)).not.toContain("deadbeef");
    });
  });
});
