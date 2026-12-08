/** @jest-environment node */
const assertHodlCheckoutReadyMock = jest.fn();
const registerHodlEscrowOrderMock = jest.fn();
const fetchProductByIdFromDbMock = jest.fn();
const fetchProductByDTagAndPubkeyMock = jest.fn();
const fetchShopProfileByPubkeyFromDbMock = jest.fn();
const validateDiscountCodeMock = jest.fn();
const getInitializedDbPoolMock = jest.fn();
const getSatoshiValueMock = jest.fn();
const createHoldInvoiceMock = jest.fn();
const getHodlInvoiceProviderMock = jest.fn();

jest.mock("@/utils/lightning/hodl-checkout-readiness", () => ({
  assertHodlCheckoutReady: (...args: unknown[]) =>
    assertHodlCheckoutReadyMock(...args),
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
    getInitializedDbPool: (...args: unknown[]) =>
      getInitializedDbPoolMock(...args),
    registerHodlEscrowOrder: (...args: unknown[]) =>
      registerHodlEscrowOrderMock(...args),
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

jest.mock("@/utils/lightning/hodl-invoice-provider-registry", () => ({
  ...jest.requireActual("@/utils/lightning/hodl-invoice-provider-registry"),
  getHodlInvoiceProvider: (...args: unknown[]) =>
    getHodlInvoiceProviderMock(...args),
}));

import {
  createHodlOrder,
  parseRequestBody,
  quoteHodlOrder,
  type HodlOrderRequestBody,
} from "../hodl-registration";
import { withHodlCheckout } from "@/utils/db/hodl-checkout-store";
import { DatabaseUnavailableError } from "@/utils/db/db-service";
import { HodlInvoiceProviderUnavailableError } from "@/utils/lightning/hodl-invoice-provider-registry";
import { PricingValidationError } from "@/utils/payments/listing-pricing";
import { paymentHashFromPreimage } from "@/utils/lightning/payment-hash";

const BUYER_PUBKEY = "1".repeat(64);
const OTHER_BUYER_PUBKEY = "4".repeat(64);
const SELLER_PUBKEY = "2".repeat(64);
const ARBITER_PUBKEY = "a".repeat(64);
const PRODUCT_ID = "d".repeat(64);
const OTHER_PRODUCT_ID = "e".repeat(64);
const CHECKOUT_ID = "550e8400-e29b-41d4-a716-446655440000";
const INVOICE = "lnbc420n1pjhodlregistration";

function makeProductEvent(
  overrides: {
    id?: string;
    pubkey?: unknown;
    priceTag?: string[];
    currency?: string;
    extraTags?: string[][];
  } = {}
) {
  const priceTag = overrides.priceTag ?? [
    "price",
    "42",
    overrides.currency ?? "sats",
  ];
  return {
    id: overrides.id ?? PRODUCT_ID,
    pubkey: overrides.pubkey !== undefined ? overrides.pubkey : SELLER_PUBKEY,
    created_at: 1_700_000_000,
    kind: 30402,
    content: "",
    sig: "sig",
    tags: [
      ["title", "Hardware Wallet"],
      ["d", "hw-wallet-d"],
      priceTag,
      ...(overrides.extraTags ?? []),
    ],
  };
}

function setListing(event: unknown) {
  fetchProductByIdFromDbMock.mockResolvedValue(event);
  fetchProductByDTagAndPubkeyMock.mockResolvedValue(event);
}

describe("utils/lightning/hodl-registration", () => {
  const originalArbiterPubkey = process.env.ARBITER_NOSTR_PUBKEY;
  const originalPublicArbiterPubkey =
    process.env.NEXT_PUBLIC_ARBITER_NOSTR_PUBKEY;
  const originalEncryptionKey = process.env.HODL_ESCROW_ENCRYPTION_KEY;
  const originalCltvDelta = process.env.HODL_HOLD_CLTV_DELTA;
  const originalAllowShipping = process.env.NEXT_PUBLIC_HODL_ALLOW_SHIPPING;

  let consoleErrorSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    consoleErrorSpy = jest.spyOn(console, "error").mockImplementation(() => {});

    process.env.ARBITER_NOSTR_PUBKEY = ARBITER_PUBKEY;
    delete process.env.NEXT_PUBLIC_ARBITER_NOSTR_PUBKEY;
    process.env.HODL_ESCROW_ENCRYPTION_KEY = "11".repeat(32);
    delete process.env.HODL_HOLD_CLTV_DELTA;
    delete process.env.NEXT_PUBLIC_HODL_ALLOW_SHIPPING;

    assertHodlCheckoutReadyMock.mockResolvedValue(undefined);
    setListing(makeProductEvent());
    fetchShopProfileByPubkeyFromDbMock.mockResolvedValue(null);
    validateDiscountCodeMock.mockResolvedValue({
      valid: true,
      discount_percentage: 10,
    });
    getSatoshiValueMock.mockResolvedValue(20_000);
    createHoldInvoiceMock.mockImplementation(
      async ({ paymentHash }: { paymentHash: string }) => ({
        invoice: INVOICE,
        paymentHash,
      })
    );
    getHodlInvoiceProviderMock.mockReturnValue({
      createHoldInvoice: createHoldInvoiceMock,
    });
    registerHodlEscrowOrderMock.mockResolvedValue("created");
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
  });

  afterAll(() => {
    const restore = (key: string, val: string | undefined) => {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    };
    restore("ARBITER_NOSTR_PUBKEY", originalArbiterPubkey);
    restore("NEXT_PUBLIC_ARBITER_NOSTR_PUBKEY", originalPublicArbiterPubkey);
    restore("HODL_ESCROW_ENCRYPTION_KEY", originalEncryptionKey);
    restore("HODL_HOLD_CLTV_DELTA", originalCltvDelta);
    restore("NEXT_PUBLIC_HODL_ALLOW_SHIPPING", originalAllowShipping);
  });

  describe("parseRequestBody", () => {
    it("normalizes uppercase productId, trims optional strings, and omits blank strings", () => {
      const parsed = parseRequestBody({
        productId: PRODUCT_ID.toUpperCase(),
        checkoutId: CHECKOUT_ID,
        quantity: 3,
        amountSats: 126,
        formType: "contact",
        selectedSize: "  M  ",
        selectedVolume: "   ",
        selectedWeight: "",
        selectedBulkOption: 2,
        discountCode: "  SAVE10 ",
        fulfillment: {
          contact: "  alice@nostr  ",
          pickupLocation: "   ",
          additionalInfo: "Leave at counter",
        },
      });

      expect(parsed).toEqual({
        productId: PRODUCT_ID,
        checkoutId: CHECKOUT_ID,
        quantity: 3,
        amountSats: 126,
        formType: "contact",
        selectedSize: "M",
        selectedBulkOption: 2,
        discountCode: "SAVE10",
        fulfillment: {
          contact: "alice@nostr",
          additionalInfo: "Leave at counter",
        },
      });
    });

    it("accepts boundary quantities 1 and 10000", () => {
      expect(
        parseRequestBody({ productId: PRODUCT_ID, amountSats: 42, quantity: 1 })
          ?.quantity
      ).toBe(1);
      expect(
        parseRequestBody({
          productId: PRODUCT_ID,
          amountSats: 42,
          quantity: 10_000,
        })?.quantity
      ).toBe(10_000);
    });

    it.each([
      ["null", null],
      ["undefined", undefined],
      ["primitive string", "body"],
      ["number", 123],
      ["array", []],
      [
        "unknown/privileged key",
        {
          productId: PRODUCT_ID,
          amountSats: 42,
          sellerNostrPubkey: SELLER_PUBKEY,
        },
      ],
      ["non-hex productId", { productId: "z".repeat(64), amountSats: 42 }],
      ["short productId", { productId: "a".repeat(63), amountSats: 42 }],
      ["zero amountSats", { productId: PRODUCT_ID, amountSats: 0 }],
      ["negative amountSats", { productId: PRODUCT_ID, amountSats: -1 }],
      ["NaN amountSats", { productId: PRODUCT_ID, amountSats: Number.NaN }],
      [
        "Infinity amountSats",
        { productId: PRODUCT_ID, amountSats: Number.POSITIVE_INFINITY },
      ],
      ["fractional amountSats", { productId: PRODUCT_ID, amountSats: 42.5 }],
      [
        "unsafe integer amountSats",
        { productId: PRODUCT_ID, amountSats: Number.MAX_SAFE_INTEGER + 1 },
      ],
      ["string amountSats", { productId: PRODUCT_ID, amountSats: "42" }],
      [
        "unknown formType",
        { productId: PRODUCT_ID, amountSats: 42, formType: "pickup" },
      ],
      [
        "non-string checkoutId",
        { productId: PRODUCT_ID, amountSats: 42, checkoutId: 123 },
      ],
      [
        "short checkoutId",
        { productId: PRODUCT_ID, amountSats: 42, checkoutId: "short-id" },
      ],
      [
        "uppercase checkoutId",
        {
          productId: PRODUCT_ID,
          amountSats: 42,
          checkoutId: CHECKOUT_ID.toUpperCase(),
        },
      ],
      ["zero quantity", { productId: PRODUCT_ID, amountSats: 42, quantity: 0 }],
      [
        "negative quantity",
        { productId: PRODUCT_ID, amountSats: 42, quantity: -3 },
      ],
      [
        "quantity above 10000",
        { productId: PRODUCT_ID, amountSats: 42, quantity: 10_001 },
      ],
      [
        "NaN quantity",
        { productId: PRODUCT_ID, amountSats: 42, quantity: Number.NaN },
      ],
      [
        "non-string selectedSize",
        { productId: PRODUCT_ID, amountSats: 42, selectedSize: 10 },
      ],
      [
        "non-string selectedVolume",
        { productId: PRODUCT_ID, amountSats: 42, selectedVolume: true },
      ],
      [
        "non-string selectedWeight",
        { productId: PRODUCT_ID, amountSats: 42, selectedWeight: {} },
      ],
      [
        "non-string discountCode",
        { productId: PRODUCT_ID, amountSats: 42, discountCode: [] },
      ],
      [
        "zero selectedBulkOption",
        { productId: PRODUCT_ID, amountSats: 42, selectedBulkOption: 0 },
      ],
      [
        "fractional selectedBulkOption",
        { productId: PRODUCT_ID, amountSats: 42, selectedBulkOption: 1.5 },
      ],
      [
        "malformed fulfillment array",
        { productId: PRODUCT_ID, amountSats: 42, fulfillment: [] },
      ],
      [
        "fulfillment with disallowed key",
        {
          productId: PRODUCT_ID,
          amountSats: 42,
          fulfillment: { secret: "nope" },
        },
      ],
      [
        "fulfillment field exceeding 4000 chars",
        {
          productId: PRODUCT_ID,
          amountSats: 42,
          fulfillment: { address: "x".repeat(4001) },
        },
      ],
    ])("returns null for %s", (_label, input) => {
      expect(parseRequestBody(input)).toBeNull();
    });
  });

  describe("quoteHodlOrder", () => {
    it("rejects malformed direct inputs before querying the database", async () => {
      await expect(
        quoteHodlOrder({
          productId: "bad-id",
          amountSats: 1,
          formType: "contact",
        })
      ).rejects.toThrow(PricingValidationError);

      await expect(
        quoteHodlOrder({
          productId: PRODUCT_ID,
          amountSats: Number.NaN,
          formType: "contact",
        })
      ).rejects.toThrow(PricingValidationError);

      expect(fetchProductByIdFromDbMock).not.toHaveBeenCalled();
    });

    it("enforces HODL_HOLD_CLTV_DELTA bounds (48–144) for all order types", async () => {
      process.env.HODL_HOLD_CLTV_DELTA = "47";
      await expect(
        quoteHodlOrder({
          productId: PRODUCT_ID,
          amountSats: 1,
          formType: "contact",
        })
      ).rejects.toThrow("HODL_HOLD_CLTV_DELTA must be 48–144 blocks");

      process.env.HODL_HOLD_CLTV_DELTA = "145";
      await expect(
        quoteHodlOrder({
          productId: PRODUCT_ID,
          amountSats: 1,
          formType: "contact",
        })
      ).rejects.toThrow("HODL_HOLD_CLTV_DELTA must be 48–144 blocks");

      process.env.HODL_HOLD_CLTV_DELTA = "48";
      await expect(
        quoteHodlOrder({
          productId: PRODUCT_ID,
          amountSats: 1,
          formType: "contact",
        })
      ).resolves.toMatchObject({ amountSats: 42 });
    });

    it("blocks shipping orders by default and prices them when NEXT_PUBLIC_HODL_ALLOW_SHIPPING=true", async () => {
      setListing(
        makeProductEvent({
          priceTag: ["price", "100", "sats"],
          extraTags: [["shipping", "Added Cost", "25", "sats"]],
        })
      );

      await expect(
        quoteHodlOrder({
          productId: PRODUCT_ID,
          amountSats: 1,
          formType: "shipping",
        })
      ).rejects.toThrow(PricingValidationError);

      process.env.NEXT_PUBLIC_HODL_ALLOW_SHIPPING = "true";
      const quoted = await quoteHodlOrder({
        productId: PRODUCT_ID,
        amountSats: 1,
        formType: "shipping",
      });
      expect(quoted.amountSats).toBe(125);
    });

    it("prices multi-quantity orders with size stock checks, discounts, and per-order free-shipping thresholds", async () => {
      process.env.NEXT_PUBLIC_HODL_ALLOW_SHIPPING = "true";
      setListing(
        makeProductEvent({
          priceTag: ["price", "500", "sats"],
          extraTags: [
            ["size", "L", "2"],
            ["shipping", "Added Cost", "50", "sats"],
          ],
        })
      );
      fetchShopProfileByPubkeyFromDbMock.mockResolvedValue({
        content: JSON.stringify({
          freeShippingThreshold: 800,
          freeShippingCurrency: "sats",
        }),
      });
      validateDiscountCodeMock.mockResolvedValue({
        valid: true,
        discount_percentage: 10,
      });

      await expect(
        quoteHodlOrder({
          productId: PRODUCT_ID,
          amountSats: 1,
          formType: "shipping",
          selectedSize: "L",
          quantity: 3,
        })
      ).rejects.toThrow("Insufficient stock for this quantity");

      const quoted = await quoteHodlOrder({
        productId: PRODUCT_ID,
        amountSats: 1,
        formType: "shipping",
        selectedSize: "L",
        quantity: 2,
        discountCode: "SAVE10",
      });
      // 2 * 500 = 1000 subtotal (>= 800 free-shipping threshold, so shipping waived); 10% off -> 900 sats
      expect(quoted.amountSats).toBe(900);
    });
  });

  describe("createHodlOrder", () => {
    const validBody: HodlOrderRequestBody = {
      productId: PRODUCT_ID,
      amountSats: 42,
      formType: "contact",
    };

    it.each(["", "not-a-pubkey", "1".repeat(63), null as unknown as string])(
      "rejects malformed buyerNostrPubkey (%s) with 400 before touching provider or DB",
      async (badBuyer) => {
        const result = await createHodlOrder(badBuyer, validBody);

        expect(result).toEqual({
          statusCode: 400,
          body: { error: "Invalid buyer pubkey" },
        });
        expect(fetchProductByIdFromDbMock).not.toHaveBeenCalled();
        expect(createHoldInvoiceMock).not.toHaveBeenCalled();
      }
    );

    it("prevents distinct-party bypass when buyerNostrPubkey is uppercase matching seller or arbiter", async () => {
      const sameAsSeller = await createHodlOrder(
        SELLER_PUBKEY.toUpperCase(),
        validBody
      );
      expect(sameAsSeller).toEqual({
        statusCode: 400,
        body: {
          error: "Escrow requires a distinct buyer, seller, and arbiter",
        },
      });

      const sameAsArbiter = await createHodlOrder(
        ARBITER_PUBKEY.toUpperCase(),
        validBody
      );
      expect(sameAsArbiter).toEqual({
        statusCode: 400,
        body: {
          error: "Escrow requires a distinct buyer, seller, and arbiter",
        },
      });

      expect(createHoldInvoiceMock).not.toHaveBeenCalled();
      expect(registerHodlEscrowOrderMock).not.toHaveBeenCalled();
    });

    it.each([Number.NaN, 0, -1, 20_000.5])(
      "rejects unparsed invalid amountSats (%s) on direct calls even for fiat listings",
      async (badAmount) => {
        setListing(makeProductEvent({ priceTag: ["price", "10", "USD"] }));
        const result = await createHodlOrder(BUYER_PUBKEY, {
          ...validBody,
          amountSats: badAmount,
        });

        expect(result.statusCode).toBe(400);
        expect(createHoldInvoiceMock).not.toHaveBeenCalled();
        expect(registerHodlEscrowOrderMock).not.toHaveBeenCalled();
      }
    );

    it.each(["47", "145", "NaN"])(
      "returns 503 (never throwing uncaught) when HODL_HOLD_CLTV_DELTA=%s is out of range",
      async (badDelta) => {
        process.env.HODL_HOLD_CLTV_DELTA = badDelta;

        const contactResult = await createHodlOrder(BUYER_PUBKEY, validBody);
        expect(contactResult).toEqual({
          statusCode: 503,
          body: { error: "Lightning escrow is not available" },
        });

        const shippingResult = await createHodlOrder(BUYER_PUBKEY, {
          ...validBody,
          formType: "shipping",
        });
        expect(shippingResult).toEqual({
          statusCode: 503,
          body: { error: "Lightning escrow is not available" },
        });
        expect(createHoldInvoiceMock).not.toHaveBeenCalled();
      }
    );

    it("rejects shipping orders with 400 unless NEXT_PUBLIC_HODL_ALLOW_SHIPPING=true", async () => {
      setListing(
        makeProductEvent({
          priceTag: ["price", "42", "sats"],
          extraTags: [["shipping", "Free", "0", "sats"]],
        })
      );

      const blocked = await createHodlOrder(BUYER_PUBKEY, {
        ...validBody,
        formType: "shipping",
      });
      expect(blocked.statusCode).toBe(400);
      expect(createHoldInvoiceMock).not.toHaveBeenCalled();

      process.env.NEXT_PUBLIC_HODL_ALLOW_SHIPPING = "true";
      const allowed = await createHodlOrder(BUYER_PUBKEY, {
        ...validBody,
        formType: "shipping",
      });
      expect(allowed.statusCode).toBe(201);
    });

    it("returns 500 when arbiter pubkey is unconfigured", async () => {
      delete process.env.ARBITER_NOSTR_PUBKEY;

      const result = await createHodlOrder(BUYER_PUBKEY, validBody);
      expect(result).toEqual({
        statusCode: 500,
        body: { error: "Escrow arbiter is not configured" },
      });
      expect(createHoldInvoiceMock).not.toHaveBeenCalled();
    });

    it("returns 503 for HodlInvoiceProviderUnavailableError and rethrows unexpected provider errors", async () => {
      getHodlInvoiceProviderMock.mockImplementationOnce(() => {
        throw new HodlInvoiceProviderUnavailableError("unconfigured");
      });
      await expect(createHodlOrder(BUYER_PUBKEY, validBody)).resolves.toEqual({
        statusCode: 503,
        body: { error: "Lightning escrow is not available" },
      });

      getHodlInvoiceProviderMock.mockImplementationOnce(() => {
        throw new TypeError("unexpected registry bug");
      });
      await expect(createHodlOrder(BUYER_PUBKEY, validBody)).rejects.toThrow(
        "unexpected registry bug"
      );
    });

    it("returns 500 when the cached listing has a malformed seller pubkey", async () => {
      fetchProductByIdFromDbMock.mockResolvedValue(
        makeProductEvent({ pubkey: "invalid-seller-pubkey" })
      );

      const result = await createHodlOrder(BUYER_PUBKEY, validBody);
      expect(result).toEqual({
        statusCode: 500,
        body: { error: "Listing has no valid seller" },
      });
      expect(createHoldInvoiceMock).not.toHaveBeenCalled();
    });

    it("maps ListingNotFoundError, DatabaseUnavailableError, and unexpected errors during re-pricing", async () => {
      // Initial seller check succeeds, then listing disappears before pricing read.
      fetchProductByIdFromDbMock
        .mockResolvedValueOnce(makeProductEvent())
        .mockResolvedValueOnce(null);
      await expect(createHodlOrder(BUYER_PUBKEY, validBody)).resolves.toEqual({
        statusCode: 404,
        body: { error: "Listing not found" },
      });

      // Initial seller check succeeds, then d-tag re-resolution hits DB outage.
      fetchProductByIdFromDbMock.mockResolvedValue(makeProductEvent());
      fetchProductByDTagAndPubkeyMock.mockRejectedValueOnce(
        new DatabaseUnavailableError("pool exhausted")
      );
      await expect(createHodlOrder(BUYER_PUBKEY, validBody)).resolves.toEqual({
        statusCode: 503,
        body: {
          error: "Service temporarily unavailable. Please try again.",
          reason: "database_unavailable",
        },
      });

      // Initial seller check succeeds, then re-pricing hits an unexpected error (e.g. exchange-rate provider outage).
      setListing(makeProductEvent({ priceTag: ["price", "10", "USD"] }));
      getSatoshiValueMock.mockRejectedValueOnce(new Error("fx rate failure"));
      const unexpected = await createHodlOrder(BUYER_PUBKEY, validBody);
      expect(unexpected).toEqual({
        statusCode: 500,
        body: { error: "Failed to price the escrow order" },
      });
      expect(createHoldInvoiceMock).not.toHaveBeenCalled();
    });

    it("fails closed with 503 when HODL_ESCROW_ENCRYPTION_KEY is missing or malformed", async () => {
      delete process.env.HODL_ESCROW_ENCRYPTION_KEY;

      const result = await createHodlOrder(BUYER_PUBKEY, validBody);
      expect(result).toEqual({
        statusCode: 503,
        body: {
          error: "Escrow storage is not configured",
          reason: "storage_unavailable",
        },
      });
      expect(assertHodlCheckoutReadyMock).not.toHaveBeenCalled();
      expect(createHoldInvoiceMock).not.toHaveBeenCalled();
    });

    it("fails closed with 503 when assertHodlCheckoutReady rejects", async () => {
      assertHodlCheckoutReadyMock.mockRejectedValueOnce(
        new Error("Seller Lightning address unreachable")
      );

      const result = await createHodlOrder(BUYER_PUBKEY, validBody);
      expect(result).toEqual({
        statusCode: 503,
        body: {
          error:
            "Lightning escrow is not ready. The seller must have a reachable Lightning address that can receive this amount, and the escrow service must be configured and synced.",
          reason: "escrow_not_ready",
        },
      });
      expect(createHoldInvoiceMock).not.toHaveBeenCalled();
    });

    it("forwards transactionClient, records order details, and never leaks preimage on success or DB failure", async () => {
      const fakeClient = { query: jest.fn() } as any;
      const created = await createHodlOrder(
        BUYER_PUBKEY.toUpperCase(),
        {
          ...validBody,
          quantity: 2,
          amountSats: 84,
          fulfillment: { contact: "nostr:alice" },
        },
        fakeClient
      );

      expect(created.statusCode).toBe(201);
      expect(registerHodlEscrowOrderMock).toHaveBeenCalledTimes(1);
      const [regArg, clientArg] = registerHodlEscrowOrderMock.mock.calls[0];
      expect(clientArg).toBe(fakeClient);
      expect(regArg.buyerNostrPubkey).toBe(BUYER_PUBKEY);
      expect(regArg.paymentHash).toBe(paymentHashFromPreimage(regArg.preimage));
      expect(regArg.details).toMatchObject({
        productId: PRODUCT_ID,
        quantity: 2,
        productAddress: `30402:${SELLER_PUBKEY}:hw-wallet-d`,
        productTitle: "Hardware Wallet",
        fulfillment: { contact: "nostr:alice" },
      });
      expect(JSON.stringify(created.body)).not.toContain(regArg.preimage);

      // Simulate DB write throwing an error carrying the preimage in its message.
      registerHodlEscrowOrderMock.mockImplementationOnce(
        async ({ preimage }: { preimage: string }) => {
          throw new Error(`pg bind failure preimage=${preimage}`);
        }
      );
      const failed = await createHodlOrder(BUYER_PUBKEY, validBody);
      expect(failed).toEqual({
        statusCode: 500,
        body: { error: "Failed to register hodl escrow order" },
      });
      const lastPreimage =
        registerHodlEscrowOrderMock.mock.calls[1][0].preimage;
      expect(JSON.stringify(failed.body)).not.toContain(lastPreimage);
      const logged = consoleErrorSpy.mock.calls.flat().join(" ");
      expect(logged).not.toContain(lastPreimage);
    });
  });

  describe("checkoutId idempotency vs. mutated payload rejection", () => {
    let checkoutRows: Map<string, { request_digest: string; response: any }>;

    beforeEach(() => {
      checkoutRows = new Map();
      const fakeClient = {
        on: jest.fn(),
        removeListener: jest.fn(),
        release: jest.fn(),
        query: jest.fn(async (sql: string, params?: any[]) => {
          if (sql.startsWith("SELECT request_digest,response")) {
            const key = `${params![0]}:${params![1]}`;
            const existing = checkoutRows.get(key);
            return { rows: existing ? [existing] : [] };
          }
          if (sql.startsWith("INSERT INTO hodl_checkout_requests")) {
            const key = `${params![0]}:${params![1]}`;
            checkoutRows.set(key, {
              request_digest: params![2],
              response: JSON.parse(params![3]),
            });
            return { rowCount: 1, rows: [] };
          }
          return { rows: [] };
        }),
      };
      getInitializedDbPoolMock.mockResolvedValue({
        connect: async () => fakeClient,
      });
    });

    it("returns the original committed invoice with reused=true on an identical checkoutId retry without creating a second invoice", async () => {
      const firstBody = parseRequestBody({
        productId: PRODUCT_ID.toUpperCase(),
        checkoutId: CHECKOUT_ID,
        quantity: 2,
        amountSats: 84,
        formType: "contact",
        fulfillment: { contact: "  buyer@nostr  ", address: "Pickup A" },
      })!;
      // Reordered keys and different optional whitespace normalize to the exact same digest.
      const retriedBody = parseRequestBody({
        fulfillment: { address: "Pickup A", contact: "buyer@nostr" },
        formType: "contact",
        amountSats: 84,
        quantity: 2,
        checkoutId: CHECKOUT_ID,
        productId: PRODUCT_ID,
        selectedVolume: "   ",
      })!;

      const first = await withHodlCheckout(
        BUYER_PUBKEY,
        firstBody.checkoutId!,
        firstBody,
        (client) => createHodlOrder(BUYER_PUBKEY, firstBody, client)
      );
      const second = await withHodlCheckout(
        BUYER_PUBKEY,
        retriedBody.checkoutId!,
        retriedBody,
        (client) => createHodlOrder(BUYER_PUBKEY, retriedBody, client)
      );

      expect(first.statusCode).toBe(201);
      expect(second.statusCode).toBe(201);
      expect(second.body).toEqual({ ...first.body, reused: true });
      expect(createHoldInvoiceMock).toHaveBeenCalledTimes(1);
      expect(registerHodlEscrowOrderMock).toHaveBeenCalledTimes(1);
    });

    it.each([
      ["mutated quantity", { quantity: 3, amountSats: 126 }],
      ["mutated amountSats", { amountSats: 42, quantity: 1 }],
      ["mutated productId", { productId: OTHER_PRODUCT_ID }],
      ["mutated fulfillment", { fulfillment: { contact: "different@nostr" } }],
      ["mutated discountCode", { discountCode: "SAVE10" }],
    ])(
      "rejects a retried checkoutId with 409 when the payload has %s",
      async (_label, mutation) => {
        const original = parseRequestBody({
          productId: PRODUCT_ID,
          checkoutId: CHECKOUT_ID,
          quantity: 2,
          amountSats: 84,
          formType: "contact",
          fulfillment: { contact: "buyer@nostr" },
        })!;

        const first = await withHodlCheckout(
          BUYER_PUBKEY,
          original.checkoutId!,
          original,
          (client) => createHodlOrder(BUYER_PUBKEY, original, client)
        );
        expect(first.statusCode).toBe(201);

        const mutated = parseRequestBody({
          ...original,
          ...mutation,
        })!;
        const second = await withHodlCheckout(
          BUYER_PUBKEY,
          mutated.checkoutId!,
          mutated,
          (client) => createHodlOrder(BUYER_PUBKEY, mutated, client)
        );

        expect(second.statusCode).toBe(409);
        expect(second.body).toEqual({
          error:
            "This checkout already has different details. Resume it from Orders or start a new checkout.",
        });
        expect(createHoldInvoiceMock).toHaveBeenCalledTimes(1);
        expect(registerHodlEscrowOrderMock).toHaveBeenCalledTimes(1);
      }
    );

    it("does not cache a failed attempt and isolates checkoutId per authenticated buyer", async () => {
      const body = parseRequestBody({
        productId: PRODUCT_ID,
        checkoutId: CHECKOUT_ID,
        amountSats: 42,
        formType: "contact",
      })!;

      createHoldInvoiceMock.mockRejectedValueOnce(new Error("LND offline"));
      const failed = await withHodlCheckout(
        BUYER_PUBKEY,
        body.checkoutId!,
        body,
        (client) => createHodlOrder(BUYER_PUBKEY, body, client)
      );
      expect(failed.statusCode).toBe(502);

      const recovered = await withHodlCheckout(
        BUYER_PUBKEY,
        body.checkoutId!,
        body,
        (client) => createHodlOrder(BUYER_PUBKEY, body, client)
      );
      expect(recovered.statusCode).toBe(201);

      const otherBuyer = await withHodlCheckout(
        OTHER_BUYER_PUBKEY,
        body.checkoutId!,
        body,
        (client) => createHodlOrder(OTHER_BUYER_PUBKEY, body, client)
      );
      expect(otherBuyer.statusCode).toBe(201);
      expect(otherBuyer.body.paymentHash).not.toBe(recovered.body.paymentHash);
    });
  });
});
