import type { NextApiRequest, NextApiResponse } from "next";
import type { ApiKeyRecord } from "@/utils/mcp/auth";
import type { NostrEvent } from "@/utils/types/types";

const authenticateRequestMock = jest.fn();
const initializeApiKeysTableMock = jest.fn();
const applyRateLimitMock = jest.fn();
const recordRequestMock = jest.fn();

// The cached listing rows, newest first.
const listingRowsMock = jest.fn();
const fetchAllProfilesFromDbMock = jest.fn();
const fetchShopProfileByPubkeyFromDbMock = jest.fn();
const validateDiscountCodeMock = jest.fn();

const createMcpOrderMock = jest.fn();
const getMcpOrderMock = jest.fn();
const listMcpOrdersMock = jest.fn();
const listMcpOrdersAsSellerMock = jest.fn();
const formatOrderForResponseMock = jest.fn();
const updateMcpOrderPaymentMock = jest.fn();
const saveMcpLightningPaymentMock = jest.fn();
const reserveMcpIdempotencyKeyMock = jest.fn();
const completeMcpIdempotencyKeyMock = jest.fn();
const releaseMcpIdempotencyKeyMock = jest.fn();
const setMcpIdempotencyOrderIdMock = jest.fn();

const getTokenMetadataMock = jest.fn();
const registerOrderParticipantsMock = jest.fn();
const swapCashuPaymentMock = jest.fn();
const sendOrderPaymentDmMock = jest.fn();
const walletLoadMintMock = jest.fn();
const walletCreateMintQuoteBolt11Mock = jest.fn();

const getTrustedMintUrlMock = jest.fn();
const getSatoshiValueMock = jest.fn();
const assertMcpEncryptionConfiguredMock = jest.fn();

jest.mock("@/utils/mcp/secret-encryption", () => ({
  ...jest.requireActual("@/utils/mcp/secret-encryption"),
  assertMcpEncryptionConfigured: () => assertMcpEncryptionConfiguredMock(),
}));

jest.mock("@/utils/mcp/auth", () => ({
  authenticateRequest: (...args: unknown[]) => authenticateRequestMock(...args),
  initializeApiKeysTable: (...args: unknown[]) =>
    initializeApiKeysTableMock(...args),
}));

jest.mock("@/utils/rate-limit", () => ({
  applyRateLimit: (...args: unknown[]) => applyRateLimitMock(...args),
}));

jest.mock("@/utils/mcp/metrics", () => ({
  recordRequest: (...args: unknown[]) => recordRequestMock(...args),
}));

jest.mock("@/utils/db/db-service", () => ({
  // The three product queries behave like db-service over listingRowsMock.
  fetchAllProductsFromDb: async () => (await listingRowsMock()).slice(0, 500),
  fetchProductByIdFromDb: async (id: string) =>
    (await listingRowsMock()).find((row: NostrEvent) => row.id === id) ?? null,
  fetchProductByDTagAndPubkey: async (dTag: string, pubkey: string) =>
    (await listingRowsMock()).find(
      (row: NostrEvent) =>
        row.pubkey === pubkey &&
        row.tags.some((tag) => tag[0] === "d" && tag[1] === dTag)
    ) ?? null,
  DatabaseUnavailableError: class DatabaseUnavailableError extends Error {},
  fetchAllProfilesFromDb: (...args: unknown[]) =>
    fetchAllProfilesFromDbMock(...args),
  fetchShopProfileByPubkeyFromDb: (...args: unknown[]) =>
    fetchShopProfileByPubkeyFromDbMock(...args),
  validateDiscountCode: (...args: unknown[]) =>
    validateDiscountCodeMock(...args),
  registerOrderParticipants: (...args: unknown[]) =>
    registerOrderParticipantsMock(...args),
}));

jest.mock("@/utils/mcp/order-payment", () => ({
  ...jest.requireActual("@/utils/mcp/order-payment"),
  swapCashuPayment: (...args: unknown[]) => swapCashuPaymentMock(...args),
  sendOrderPaymentDm: (...args: unknown[]) => sendOrderPaymentDmMock(...args),
}));

jest.mock("@/mcp/tools/purchase-tools", () => ({
  createMcpOrder: (...args: unknown[]) => createMcpOrderMock(...args),
  getMcpOrder: (...args: unknown[]) => getMcpOrderMock(...args),
  listMcpOrders: (...args: unknown[]) => listMcpOrdersMock(...args),
  listMcpOrdersAsSeller: (...args: unknown[]) =>
    listMcpOrdersAsSellerMock(...args),
  formatOrderForResponse: (...args: unknown[]) =>
    formatOrderForResponseMock(...args),
  updateMcpOrderPayment: (...args: unknown[]) =>
    updateMcpOrderPaymentMock(...args),
  saveMcpLightningPayment: (...args: unknown[]) =>
    saveMcpLightningPaymentMock(...args),
  reserveMcpIdempotencyKey: (...args: unknown[]) =>
    reserveMcpIdempotencyKeyMock(...args),
  completeMcpIdempotencyKey: (...args: unknown[]) =>
    completeMcpIdempotencyKeyMock(...args),
  releaseMcpIdempotencyKey: (...args: unknown[]) =>
    releaseMcpIdempotencyKeyMock(...args),
  setMcpIdempotencyOrderId: (...args: unknown[]) =>
    setMcpIdempotencyOrderIdMock(...args),
}));

jest.mock("@cashu/cashu-ts", () => ({
  Mint: jest.fn().mockImplementation(() => ({})),
  Wallet: jest.fn().mockImplementation(() => ({
    loadMint: (...args: unknown[]) => walletLoadMintMock(...args),
    createMintQuoteBolt11: (...args: unknown[]) =>
      walletCreateMintQuoteBolt11Mock(...args),
  })),
  getTokenMetadata: (...args: unknown[]) => getTokenMetadataMock(...args),
}));

jest.mock("@/utils/cashu/trusted-mints", () => ({
  getTrustedMintUrl: (...args: unknown[]) => getTrustedMintUrlMock(...args),
}));

jest.mock("@getalby/lightning-tools", () => ({
  getSatoshiValue: (...args: unknown[]) => getSatoshiValueMock(...args),
}));

// --- Fixtures ---------------------------------------------------------------

const BUYER_PUBKEY = "b".repeat(64);
const SELLER_PUBKEY = "c".repeat(64);

function makeProductEvent(
  tags: string[][],
  overrides: Partial<NostrEvent> = {}
): NostrEvent {
  return {
    id: "product-1",
    pubkey: SELLER_PUBKEY,
    created_at: Math.floor(Date.now() / 1000),
    kind: 30402,
    tags:
      !tags || tags.some((tag) => tag[0] === "d")
        ? tags
        : [["d", "listing-1"], ...tags],
    content: "",
    sig: "sig",
    ...overrides,
  } as NostrEvent;
}

function makeApiKey(overrides: Partial<ApiKeyRecord> = {}): ApiKeyRecord {
  return {
    id: 1,
    key_prefix: "sk_test12",
    key_hash: "pbkdf2_sha256$1$salt$hash",
    name: "Test Agent",
    pubkey: BUYER_PUBKEY,
    permissions: "read_write",
    created_at: new Date().toISOString(),
    last_used_at: null,
    is_active: true,
    ...overrides,
  };
}

type MockResponse = {
  statusCode: number;
  jsonBody: unknown;
  headers: Record<string, string | number>;
  status(code: number): MockResponse;
  json(payload: unknown): MockResponse;
  setHeader(name: string, value: string | number): MockResponse;
  end(...args: unknown[]): MockResponse;
};

function createMockRequest(
  overrides: Partial<NextApiRequest> = {}
): NextApiRequest {
  return {
    method: "GET",
    headers: {
      host: "localhost:5000",
    },
    query: {},
    body: {},
    socket: {
      remoteAddress: "127.0.0.1",
      encrypted: false,
    },
    ...overrides,
  } as unknown as NextApiRequest;
}

function createMockResponse(): MockResponse {
  const res: MockResponse = {
    statusCode: 200,
    jsonBody: undefined,
    headers: {},
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.jsonBody = payload;
      // Real Next.js res.json() internally calls res.end(); the handler
      // relies on that to wire up its X-Response-Time/recordRequest hook.
      this.end();
      return this;
    },
    setHeader(name: string, value: string | number) {
      this.headers[name] = value;
      return this;
    },
    end() {
      return this;
    },
  };
  return res;
}

let handler: typeof import("@/pages/api/mcp/create-order").default;
let callOrder: string[];

beforeEach(async () => {
  jest.resetModules();
  jest.clearAllMocks();

  callOrder = [];

  applyRateLimitMock.mockReturnValue(true);
  recordRequestMock.mockImplementation(() => undefined);

  initializeApiKeysTableMock.mockImplementation(async () => {
    callOrder.push("initializeApiKeysTable");
  });
  authenticateRequestMock.mockImplementation(async () => {
    callOrder.push("authenticateRequest");
    return makeApiKey();
  });

  listingRowsMock.mockResolvedValue([]);
  fetchAllProfilesFromDbMock.mockResolvedValue([]);
  fetchShopProfileByPubkeyFromDbMock.mockResolvedValue(null);
  validateDiscountCodeMock.mockResolvedValue({ valid: false });

  getMcpOrderMock.mockResolvedValue(null);
  listMcpOrdersMock.mockResolvedValue([]);
  listMcpOrdersAsSellerMock.mockResolvedValue([]);
  formatOrderForResponseMock.mockImplementation((order: unknown) => order);

  walletLoadMintMock.mockResolvedValue(undefined);
  getSatoshiValueMock.mockReset();
  walletCreateMintQuoteBolt11Mock.mockResolvedValue({
    quote: "quote-1",
    request: "lnbc1...",
  });
  getTrustedMintUrlMock.mockReturnValue("https://mint.example.com");
  createMcpOrderMock.mockImplementation(
    async (
      orderId: string,
      apiKeyId: number | null,
      buyerPubkey: string,
      sellerPubkey: string,
      productId: string,
      productTitle: string | null,
      quantity: number,
      amountTotal: number,
      currency: string,
      shippingAddress: Record<string, string> | null,
      paymentRef: string | null
    ) => ({
      id: 1,
      order_id: orderId,
      api_key_id: apiKeyId,
      buyer_pubkey: buyerPubkey,
      seller_pubkey: sellerPubkey,
      product_id: productId,
      product_title: productTitle,
      quantity,
      amount_total: amountTotal,
      currency,
      shipping_address: shippingAddress,
      payment_ref: paymentRef,
      payment_status: "pending",
      order_status: "pending",
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
  );

  const mod = await import("@/pages/api/mcp/create-order");
  handler = mod.default;
  saveMcpLightningPaymentMock.mockResolvedValue(undefined);
  registerOrderParticipantsMock.mockResolvedValue("created");
  reserveMcpIdempotencyKeyMock.mockResolvedValue({
    state: "reserved",
    leaseUntil: "2026-12-21 15:00:00.123456+00",
  });
  completeMcpIdempotencyKeyMock.mockResolvedValue(undefined);
  releaseMcpIdempotencyKeyMock.mockResolvedValue(undefined);
  setMcpIdempotencyOrderIdMock.mockResolvedValue(undefined);
});

async function createOrder(
  body: Record<string, unknown>,
  headers: Record<string, string> = {}
) {
  const req = createMockRequest({
    method: "POST",
    body,
    headers: { host: "localhost:5000", ...headers },
  });
  const res = createMockResponse();
  await handler(req, res as unknown as NextApiResponse);
  return res;
}

describe("request gating & routing", () => {
  describe("rate limiting", () => {
    it("returns 429 without calling authenticateRequest when the per-IP limit (mcp-create-order:ip) is exceeded", async () => {
      applyRateLimitMock.mockImplementationOnce(
        (_req: unknown, res: MockResponse) => {
          res.status(429).json({ error: "Too many requests" });
          return false;
        }
      );

      const req = createMockRequest({ method: "GET" });
      const res = createMockResponse();

      await handler(req, res as unknown as NextApiResponse);

      expect(res.statusCode).toBe(429);
      expect(authenticateRequestMock).not.toHaveBeenCalled();
    });

    it("returns 429 without reaching handleListOrders/handleGetOrder when the per-key limit (mcp-create-order:key) is exceeded, after auth succeeds", async () => {
      applyRateLimitMock
        .mockImplementationOnce(() => true) // IP bucket passes
        .mockImplementationOnce((_req: unknown, res: MockResponse) => {
          res.status(429).json({ error: "Too many requests" });
          return false;
        });

      const req = createMockRequest({ method: "GET" });
      const res = createMockResponse();

      await handler(req, res as unknown as NextApiResponse);

      expect(res.statusCode).toBe(429);
      expect(authenticateRequestMock).toHaveBeenCalledTimes(1);
      expect(getMcpOrderMock).not.toHaveBeenCalled();
      expect(listMcpOrdersMock).not.toHaveBeenCalled();
    });

    it("records a failed request via recordRequest when either rate limit rejects", async () => {
      applyRateLimitMock.mockImplementationOnce(
        (_req: unknown, res: MockResponse) => {
          res.status(429).json({ error: "Too many requests" });
          return false;
        }
      );

      const req = createMockRequest({ method: "GET" });
      const res = createMockResponse();

      await handler(req, res as unknown as NextApiResponse);

      expect(recordRequestMock).toHaveBeenCalledWith(
        expect.any(Number),
        false,
        "create-order"
      );
    });
  });

  describe("authentication", () => {
    it("returns whatever authenticateRequest already wrote (401) and does not call any handleX function when it resolves null", async () => {
      authenticateRequestMock.mockImplementationOnce(
        async (_req: unknown, res: MockResponse) => {
          res.status(401).json({ error: "Missing API key" });
          return null;
        }
      );

      const req = createMockRequest({ method: "GET" });
      const res = createMockResponse();

      await handler(req, res as unknown as NextApiResponse);

      expect(res.statusCode).toBe(401);
      expect(getMcpOrderMock).not.toHaveBeenCalled();
      expect(listMcpOrdersMock).not.toHaveBeenCalled();
      expect(listingRowsMock).not.toHaveBeenCalled();
    });

    it("calls ensureTables/initializeApiKeysTable before authenticateRequest", async () => {
      const req = createMockRequest({ method: "GET" });
      const res = createMockResponse();

      await handler(req, res as unknown as NextApiResponse);

      expect(callOrder).toEqual([
        "initializeApiKeysTable",
        "authenticateRequest",
      ]);
    });

    it("only calls initializeApiKeysTable once across repeated requests (tablesReady guard)", async () => {
      const req1 = createMockRequest({ method: "GET" });
      const res1 = createMockResponse();
      await handler(req1, res1 as unknown as NextApiResponse);

      const req2 = createMockRequest({ method: "GET" });
      const res2 = createMockResponse();
      await handler(req2, res2 as unknown as NextApiResponse);

      expect(initializeApiKeysTableMock).toHaveBeenCalledTimes(1);
    });
  });

  describe("method routing", () => {
    it("routes POST to handleCreateOrder", async () => {
      const req = createMockRequest({
        method: "POST",
        body: { productId: "missing-product" },
      });
      const res = createMockResponse();

      await handler(req, res as unknown as NextApiResponse);

      expect(listingRowsMock).toHaveBeenCalledTimes(1);
      expect(getMcpOrderMock).not.toHaveBeenCalled();
      expect(listMcpOrdersMock).not.toHaveBeenCalled();
      // No matching product -> 404, proving the request actually flowed
      // through handleCreateOrder rather than short-circuiting elsewhere.
      expect(res.statusCode).toBe(404);
    });

    it("routes GET with ?orderId= to handleGetOrder", async () => {
      const req = createMockRequest({
        method: "GET",
        query: { orderId: "mcp_123" },
      });
      const res = createMockResponse();

      await handler(req, res as unknown as NextApiResponse);

      expect(getMcpOrderMock).toHaveBeenCalledWith("mcp_123");
      expect(listMcpOrdersMock).not.toHaveBeenCalled();
      expect(listingRowsMock).not.toHaveBeenCalled();
    });

    it("routes GET without orderId to handleListOrders", async () => {
      const req = createMockRequest({ method: "GET", query: {} });
      const res = createMockResponse();

      await handler(req, res as unknown as NextApiResponse);

      expect(listMcpOrdersMock).toHaveBeenCalledWith(BUYER_PUBKEY, 50, 0);
      expect(getMcpOrderMock).not.toHaveBeenCalled();
      expect(listingRowsMock).not.toHaveBeenCalled();
    });

    it("returns 405 for unsupported methods (e.g. PUT/DELETE) without calling any handleX function", async () => {
      const req = createMockRequest({ method: "PUT" });
      const res = createMockResponse();

      await handler(req, res as unknown as NextApiResponse);

      expect(res.statusCode).toBe(405);
      expect(listingRowsMock).not.toHaveBeenCalled();
      expect(getMcpOrderMock).not.toHaveBeenCalled();
      expect(listMcpOrdersMock).not.toHaveBeenCalled();
    });
  });

  describe("idempotency responses", () => {
    const requestBody = { productId: "product-1" };

    it("replays the original order and Lightning invoice for the same key", async () => {
      listingRowsMock.mockResolvedValue([
        makeProductEvent([["price", "1000", "sats"]]),
      ]);
      const first = await createOrder(requestBody, {
        "idempotency-key": "purchase-1",
      });
      expect(first.statusCode).toBe(402);
      expect(completeMcpIdempotencyKeyMock).toHaveBeenCalledTimes(1);
      reserveMcpIdempotencyKeyMock.mockResolvedValueOnce({
        state: "replay",
        status: first.statusCode,
        body: first.jsonBody,
      });

      const replay = await createOrder(requestBody, {
        "idempotency-key": "purchase-1",
      });

      expect(replay.statusCode).toBe(402);
      expect(replay.jsonBody).toEqual(first.jsonBody);
      expect(replay.headers["Idempotency-Replayed"]).toBe("true");
      expect(walletCreateMintQuoteBolt11Mock).toHaveBeenCalledTimes(1);
      expect(createMcpOrderMock).toHaveBeenCalledTimes(1);
    });

    it("releases the key after a transient listing lookup failure and safely retries", async () => {
      const { DatabaseUnavailableError } =
        await import("@/utils/db/db-service");
      listingRowsMock
        .mockRejectedValueOnce(new DatabaseUnavailableError("database offline"))
        .mockResolvedValueOnce([makeProductEvent([["price", "1000", "sats"]])]);

      const first = await createOrder(requestBody, {
        "idempotency-key": "purchase-listing-retry",
      });
      expect(first.statusCode).toBe(503);
      expect(releaseMcpIdempotencyKeyMock).toHaveBeenCalledTimes(1);
      expect(releaseMcpIdempotencyKeyMock.mock.calls[0][3]).toBe(
        "2026-12-21 15:00:00.123456+00"
      );
      expect(completeMcpIdempotencyKeyMock).not.toHaveBeenCalled();

      const retry = await createOrder(requestBody, {
        "idempotency-key": "purchase-listing-retry",
      });
      expect(retry.statusCode).toBe(402);
      expect(reserveMcpIdempotencyKeyMock).toHaveBeenCalledTimes(2);
      expect(completeMcpIdempotencyKeyMock).toHaveBeenCalledTimes(1);
      expect(setMcpIdempotencyOrderIdMock.mock.calls[0][4]).toBe(
        "2026-12-21 15:00:00.123456+00"
      );
      expect(completeMcpIdempotencyKeyMock.mock.calls[0][5]).toBe(
        "2026-12-21 15:00:00.123456+00"
      );
      expect(walletCreateMintQuoteBolt11Mock).toHaveBeenCalledTimes(1);
      expect(createMcpOrderMock).toHaveBeenCalledTimes(1);
    });

    it("returns 409 for a changed body or an in-progress attempt", async () => {
      reserveMcpIdempotencyKeyMock
        .mockResolvedValueOnce({ state: "payload_mismatch" })
        .mockResolvedValueOnce({ state: "in_progress" });
      const mismatch = await createOrder(requestBody, {
        "idempotency-key": "purchase-2",
      });
      const inProgress = await createOrder(requestBody, {
        "idempotency-key": "purchase-3",
      });

      expect(mismatch.statusCode).toBe(409);
      expect(inProgress.statusCode).toBe(409);
      expect(inProgress.headers["Retry-After"]).toBe("5");
      expect(listingRowsMock).not.toHaveBeenCalled();
    });

    it("sends a completed response if saving it fails and blocks a later retry for reconciliation", async () => {
      listingRowsMock.mockResolvedValue([
        makeProductEvent([["price", "1000", "sats"]]),
      ]);
      completeMcpIdempotencyKeyMock.mockRejectedValueOnce(
        new Error("db unavailable")
      );
      const first = await createOrder(requestBody, {
        "idempotency-key": "purchase-4",
      });
      expect(first.statusCode).toBe(402);
      expect(first.headers["Idempotency-Reconciliation-Required"]).toBe("true");
      expect(setMcpIdempotencyOrderIdMock).toHaveBeenCalledTimes(1);

      reserveMcpIdempotencyKeyMock.mockResolvedValueOnce({
        state: "reconciliation_required",
        orderId: "mcp_existing",
      });
      const retry = await createOrder(requestBody, {
        "idempotency-key": "purchase-4",
      });
      expect(retry.statusCode).toBe(409);
      expect(retry.jsonBody).toMatchObject({ orderId: "mcp_existing" });
      expect(walletCreateMintQuoteBolt11Mock).toHaveBeenCalledTimes(1);
      expect(createMcpOrderMock).toHaveBeenCalledTimes(1);
    });
  });

  describe("response instrumentation", () => {
    it("sets X-Response-Time header on res.end and calls recordRequest with success=true for a <500 status", async () => {
      const req = createMockRequest({ method: "GET", query: {} });
      const res = createMockResponse();

      await handler(req, res as unknown as NextApiResponse);

      expect(res.statusCode).toBe(200);
      expect(res.headers["X-Response-Time"]).toMatch(/^\d+ms$/);
      expect(recordRequestMock).toHaveBeenCalledWith(
        expect.any(Number),
        true,
        "create-order"
      );
    });

    it("calls recordRequest with success=false for a >=500 status", async () => {
      listMcpOrdersMock.mockRejectedValueOnce(new Error("db exploded"));

      const req = createMockRequest({ method: "GET", query: {} });
      const res = createMockResponse();

      await handler(req, res as unknown as NextApiResponse);

      expect(res.statusCode).toBe(500);
      expect(recordRequestMock).toHaveBeenCalledWith(
        expect.any(Number),
        false,
        "create-order"
      );
    });
  });
});

describe("handleCreateOrder validation & pricing", () => {
  type PricingBlock = {
    unitPrice: number;
    quantity: number;
    subtotal: number;
    discountPercentage?: number;
    discountedSubtotal?: number;
    shippingCost: number;
    total: number;
    currency: string;
    selectedSpecs?: Record<string, unknown>;
  };

  function pricingOf(res: MockResponse): PricingBlock {
    return (res.jsonBody as { pricing: PricingBlock }).pricing;
  }

  describe("input validation", () => {
    it("rejects when productId is missing", async () => {
      const res = await createOrder({});

      expect(res.statusCode).toBe(400);
      expect(res.jsonBody).toMatchObject({ error: "productId is required" });
      expect(listingRowsMock).not.toHaveBeenCalled();
    });

    it.each([0, -1, 1.5])(
      "rejects quantity=%p as not a positive integer",
      async (quantity) => {
        const res = await createOrder({ productId: "product-1", quantity });

        expect(res.statusCode).toBe(400);
        expect(res.jsonBody).toMatchObject({
          error: "quantity must be a positive integer",
        });
        expect(listingRowsMock).not.toHaveBeenCalled();
      }
    );

    it("rejects an unrecognized paymentMethod", async () => {
      const res = await createOrder({
        productId: "product-1",
        paymentMethod: "paypal",
      });

      expect(res.statusCode).toBe(400);
      expect(res.jsonBody).toMatchObject({
        error: "Invalid paymentMethod. Must be one of: lightning, cashu",
      });
      expect(listingRowsMock).not.toHaveBeenCalled();
    });

    it("returns 404 when productId does not resolve to any listing", async () => {
      listingRowsMock.mockResolvedValue([
        makeProductEvent([["title", "Other product"]], { id: "other" }),
      ]);

      const res = await createOrder({ productId: "product-1" });

      expect(res.statusCode).toBe(404);
      expect(res.jsonBody).toMatchObject({ error: "Product not found" });
    });

    it("orders a listing that is older than the 500 most recent ones", async () => {
      const newer = Array.from({ length: 500 }, (_, index) =>
        makeProductEvent([["d", `other-${index}`]], { id: `other-${index}` })
      );
      listingRowsMock.mockResolvedValue([
        ...newer,
        makeProductEvent([["price", "1000", "sats"]]),
      ]);

      const res = await createOrder({ productId: "product-1" });

      expect(res.statusCode).toBe(402);
      expect(walletCreateMintQuoteBolt11Mock).toHaveBeenCalledWith(1000);
    });

    it("prices and records the latest revision when given an older revision's id", async () => {
      listingRowsMock.mockResolvedValue([
        makeProductEvent([["price", "3000", "sats"]], { id: "product-2" }),
        makeProductEvent([["price", "1000", "sats"]]),
      ]);

      const res = await createOrder({ productId: "product-1" });

      expect(res.statusCode).toBe(402);
      expect(walletCreateMintQuoteBolt11Mock).toHaveBeenCalledWith(3000);
      expect(createMcpOrderMock.mock.calls[0]![4]).toBe("product-2");
    });

    it("refuses an older revision's id when the latest revision is sold", async () => {
      listingRowsMock.mockResolvedValue([
        makeProductEvent(
          [
            ["price", "1000", "sats"],
            ["status", "sold"],
          ],
          { id: "product-2" }
        ),
        makeProductEvent([["price", "1000", "sats"]]),
      ]);

      const res = await createOrder({ productId: "product-1" });

      expect(res.statusCode).toBe(400);
      expect(walletCreateMintQuoteBolt11Mock).not.toHaveBeenCalled();
    });

    it("returns 503 when the listing lookup cannot reach the database", async () => {
      const { DatabaseUnavailableError } =
        await import("@/utils/db/db-service");
      listingRowsMock.mockRejectedValue(
        new DatabaseUnavailableError("db down")
      );

      const res = await createOrder({ productId: "product-1" });

      expect(res.statusCode).toBe(503);
    });

    it("returns 500 when the listing event cannot be parsed (event with no tags)", async () => {
      listingRowsMock.mockResolvedValue([
        makeProductEvent(undefined as unknown as string[][]),
      ]);

      const res = await createOrder({ productId: "product-1" });

      expect(res.statusCode).toBe(500);
      expect(res.jsonBody).toMatchObject({
        error: "Failed to create order",
      });
    });

    it("rejects self-purchase when the buyer pubkey matches the seller pubkey", async () => {
      listingRowsMock.mockResolvedValue([
        makeProductEvent([["price", "1000", "sats"]], { pubkey: BUYER_PUBKEY }),
      ]);

      const res = await createOrder({ productId: "product-1" });

      expect(res.statusCode).toBe(400);
      expect(res.jsonBody).toEqual({
        error: "Buyer and seller must be different",
      });
      expect(registerOrderParticipantsMock).not.toHaveBeenCalled();
      expect(walletCreateMintQuoteBolt11Mock).not.toHaveBeenCalled();
      expect(createMcpOrderMock).not.toHaveBeenCalled();
    });
  });

  describe.each(["lightning", "cashu"])(
    "required product selections with %s",
    (paymentMethod) => {
      it.each([
        ["selectedSize", "Size selection is required", ["M"]],
        ["selectedVolume", "Volume selection is required", ["250ml"]],
        ["selectedWeight", "Weight selection is required", ["100g"]],
      ])(
        "rejects a missing %s before payment",
        async (field, error, options) => {
          listingRowsMock.mockResolvedValue([
            makeProductEvent([
              ["price", "1000", "sats"],
              ["size", "S", "0"],
              ["size", "M", "2"],
              ["volume", "250ml", "1500"],
              ["weight", "100g", "800"],
            ]),
          ]);

          const res = await createOrder({
            productId: "product-1",
            paymentMethod,
            cashuToken: "cashu-token",
            selectedSize: "M",
            selectedVolume: "250ml",
            selectedWeight: "100g",
            [field]: undefined,
          });

          expect(res.statusCode).toBe(400);
          expect(res.jsonBody).toEqual({
            error,
            field,
            availableOptions: options,
          });
          expect(registerOrderParticipantsMock).not.toHaveBeenCalled();
          expect(walletCreateMintQuoteBolt11Mock).not.toHaveBeenCalled();
          expect(getTokenMetadataMock).not.toHaveBeenCalled();
          expect(swapCashuPaymentMock).not.toHaveBeenCalled();
          expect(createMcpOrderMock).not.toHaveBeenCalled();
        }
      );
    }
  );

  describe("size selection", () => {
    it("rejects an unrecognized selectedSize, listing availableSizes", async () => {
      listingRowsMock.mockResolvedValue([
        makeProductEvent([
          ["price", "1000", "sats"],
          ["size", "S", "5"],
          ["size", "M", "2"],
        ]),
      ]);

      const res = await createOrder({
        productId: "product-1",
        selectedSize: "XL",
      });

      expect(res.statusCode).toBe(400);
      expect(res.jsonBody).toMatchObject({
        error: 'Invalid size selection: "XL"',
        availableSizes: ["S", "M"],
      });
    });

    it("rejects when sizeQuantities stock for the selected size is less than quantity", async () => {
      listingRowsMock.mockResolvedValue([
        makeProductEvent([
          ["price", "1000", "sats"],
          ["size", "S", "5"],
        ]),
      ]);

      const res = await createOrder({
        productId: "product-1",
        selectedSize: "S",
        quantity: 10,
      });

      expect(res.statusCode).toBe(400);
      expect(res.jsonBody).toMatchObject({
        error: 'Insufficient stock for size "S"',
        available: 5,
        requested: 10,
      });
    });

    it("falls back to the top-level quantity stock check only when selectedSize is not provided", async () => {
      listingRowsMock.mockResolvedValue([
        makeProductEvent([
          ["price", "1000", "sats"],
          ["quantity", "3"],
        ]),
      ]);

      const res = await createOrder({ productId: "product-1", quantity: 5 });

      expect(res.statusCode).toBe(400);
      expect(res.jsonBody).toMatchObject({
        error: "Insufficient stock",
        available: 3,
        requested: 5,
      });
    });

    it("enforces Gamma stock tag over stale legacy quantity tag", async () => {
      listingRowsMock.mockResolvedValue([
        makeProductEvent([
          ["price", "1000", "sats"],
          ["stock", "2"],
          ["quantity", "10"],
        ]),
      ]);

      const res = await createOrder({ productId: "product-1", quantity: 5 });

      expect(res.statusCode).toBe(400);
      expect(res.jsonBody).toMatchObject({
        error: "Insufficient stock",
        available: 2,
        requested: 5,
      });
    });
  });

  describe("listing availability", () => {
    const past = String(Math.floor(Date.now() / 1000) - 60);
    const future = String(Math.floor(Date.now() / 1000) + 3600);

    function withListing(tags: string[][]) {
      listingRowsMock.mockResolvedValue([
        makeProductEvent([["price", "1000", "sats"], ...tags]),
      ]);
    }

    it.each([
      ["marked sold", [["status", "sold"]], {}, "Listing is sold out"],
      ["expired", [["valid_until", past]], {}, "Listing has expired"],
      [
        "out of stock via Gamma stock tag",
        [["stock", "0"]],
        {},
        "Listing is sold out",
      ],
      [
        "out of stock via Gamma stock tag with stale quantity",
        [
          ["stock", "0"],
          ["quantity", "5"],
        ],
        {},
        "Listing is sold out",
      ],
      [
        "out of stock with a size selected",
        [
          ["quantity", "0"],
          ["size", "M", "2"],
        ],
        { selectedSize: "M" },
        "Listing is sold out",
      ],
      [
        "out of stock in every size",
        [
          ["size", "S", "0"],
          ["size", "M", "0"],
        ],
        {},
        "Listing is sold out",
      ],
    ])(
      "rejects a listing that is %s before requesting payment",
      async (_name, tags, selection, error) => {
        withListing(tags);

        const res = await createOrder({
          productId: "product-1",
          ...selection,
        });

        expect(res.statusCode).toBe(400);
        expect(res.jsonBody).toEqual({ error });
        expect(walletCreateMintQuoteBolt11Mock).not.toHaveBeenCalled();
        expect(createMcpOrderMock).not.toHaveBeenCalled();
      }
    );

    it("rejects a Cashu order for a sold listing before taking the token", async () => {
      withListing([["status", "sold"]]);

      const res = await createOrder({
        productId: "product-1",
        paymentMethod: "cashu",
        cashuToken: "cashu-token",
      });

      expect(res.statusCode).toBe(400);
      expect(res.jsonBody).toEqual({ error: "Listing is sold out" });
      expect(swapCashuPaymentMock).not.toHaveBeenCalled();
    });

    it.each([
      ["active", [["status", "active"]], {}],
      ["not yet expired", [["valid_until", future]], {}],
      [
        "in stock in one size",
        [
          ["size", "S", "0"],
          ["size", "M", "2"],
        ],
        { selectedSize: "M" },
      ],
    ])("accepts a listing that is %s", async (_name, tags, selection) => {
      withListing(tags);

      const res = await createOrder({ productId: "product-1", ...selection });

      expect(res.statusCode).toBe(402);
    });
  });

  describe("volume/weight pricing", () => {
    it("rejects an unrecognized selectedVolume, listing availableVolumes", async () => {
      listingRowsMock.mockResolvedValue([
        makeProductEvent([
          ["price", "1000", "sats"],
          ["volume", "250ml", "1500"],
        ]),
      ]);

      const res = await createOrder({
        productId: "product-1",
        selectedVolume: "1L",
      });

      expect(res.statusCode).toBe(400);
      expect(res.jsonBody).toMatchObject({
        error: 'Invalid volume selection: "1L"',
        availableVolumes: ["250ml"],
      });
    });

    it("overrides unitPrice with volumePrices when a valid selectedVolume is given", async () => {
      listingRowsMock.mockResolvedValue([
        makeProductEvent([
          ["price", "1000", "sats"],
          ["volume", "250ml", "1500"],
        ]),
      ]);

      const res = await createOrder({
        productId: "product-1",
        selectedVolume: "250ml",
      });

      expect(res.statusCode).toBe(402);
      expect(pricingOf(res)).toMatchObject({
        unitPrice: 1500,
        subtotal: 1500,
        total: 1500,
      });
    });

    it("rejects an unrecognized selectedWeight, listing availableWeights", async () => {
      listingRowsMock.mockResolvedValue([
        makeProductEvent([
          ["price", "1000", "sats"],
          ["weight", "100g", "800"],
        ]),
      ]);

      const res = await createOrder({
        productId: "product-1",
        selectedWeight: "200g",
      });

      expect(res.statusCode).toBe(400);
      expect(res.jsonBody).toMatchObject({
        error: 'Invalid weight selection: "200g"',
        availableWeights: ["100g"],
      });
    });

    it("uses volume pricing when both volume and weight are selected, matching shared pricing precedence", async () => {
      listingRowsMock.mockResolvedValue([
        makeProductEvent([
          ["price", "1000", "sats"],
          ["volume", "250ml", "1500"],
          ["weight", "100g", "800"],
        ]),
      ]);

      const res = await createOrder({
        productId: "product-1",
        selectedVolume: "250ml",
        selectedWeight: "100g",
      });

      expect(res.statusCode).toBe(402);
      expect(pricingOf(res)).toMatchObject({
        unitPrice: 1500,
        total: 1500,
        selectedSpecs: {
          volume: "250ml",
          volumePrice: 1500,
          weight: "100g",
          weightPrice: 800,
        },
      });
    });
  });

  describe("bulk pricing", () => {
    it("rejects an unrecognized selectedBulkUnits, listing availableBulkTiers", async () => {
      listingRowsMock.mockResolvedValue([
        makeProductEvent([
          ["price", "1000", "sats"],
          ["bulk", "10", "9000"],
        ]),
      ]);

      const res = await createOrder({
        productId: "product-1",
        selectedBulkUnits: 99,
      });

      expect(res.statusCode).toBe(400);
      expect(res.jsonBody).toMatchObject({
        error: "Invalid bulk tier: 99 units",
        availableBulkTiers: [{ units: 10, totalPrice: 9000 }],
      });
    });

    it("computes subtotal as bulkTotalPrice * quantity and effectiveQuantity as selectedBulkUnits * quantity", async () => {
      listingRowsMock.mockResolvedValue([
        makeProductEvent([
          ["price", "1000", "sats"],
          ["bulk", "10", "9000"],
        ]),
      ]);

      const res = await createOrder({
        productId: "product-1",
        selectedBulkUnits: 10,
        quantity: 2,
      });

      expect(res.statusCode).toBe(402);
      expect(pricingOf(res)).toMatchObject({
        quantity: 20,
        subtotal: 18000,
        total: 18000,
      });
    });
  });

  describe("bulk bundle stock", () => {
    it("rejects bundles whose units are more than the listing stock", async () => {
      listingRowsMock.mockResolvedValue([
        makeProductEvent([
          ["price", "1000", "sats"],
          ["quantity", "15"],
          ["bulk", "10", "9000"],
        ]),
      ]);

      const res = await createOrder({
        productId: "product-1",
        selectedBulkUnits: 10,
        quantity: 2,
      });

      expect(res.statusCode).toBe(400);
      expect(res.jsonBody).toMatchObject({
        error: "Insufficient stock",
        available: 15,
        requested: 20,
      });
    });

    it("rejects bundles whose units are more than the selected size's stock", async () => {
      listingRowsMock.mockResolvedValue([
        makeProductEvent([
          ["price", "1000", "sats"],
          ["size", "S", "15"],
          ["bulk", "10", "9000"],
        ]),
      ]);

      const res = await createOrder({
        productId: "product-1",
        selectedSize: "S",
        selectedBulkUnits: 10,
        quantity: 2,
      });

      expect(res.statusCode).toBe(400);
      expect(res.jsonBody).toMatchObject({
        error: 'Insufficient stock for size "S"',
        available: 15,
        requested: 20,
      });
    });

    it("still names an unknown bulk tier instead of reporting stock", async () => {
      listingRowsMock.mockResolvedValue([
        makeProductEvent([
          ["price", "1000", "sats"],
          ["quantity", "15"],
          ["bulk", "10", "9000"],
        ]),
      ]);

      const res = await createOrder({
        productId: "product-1",
        selectedBulkUnits: 99,
      });

      expect(res.statusCode).toBe(400);
      expect(res.jsonBody).toMatchObject({
        error: "Invalid bulk tier: 99 units",
      });
    });
  });

  describe("shipping address and cost", () => {
    const address = {
      name: "Ada Lovelace",
      address: "1 Infinite Loop",
      city: "Cupertino",
      postalCode: "95014",
      stateProvince: "CA",
      country: "US",
    };

    describe.each(["lightning", "cashu"])("%s", (paymentMethod) => {
      it.each([
        ["Added Cost", undefined],
        ["Free", undefined],
        ["Free", {}],
        ["Added Cost", { ...address, address: "  " }],
      ] as const)(
        "rejects %s shipping with address %j before payment",
        async (shippingType, shippingAddress) => {
          listingRowsMock.mockResolvedValue([
            makeProductEvent([
              ["price", "1000", "sats"],
              ["shipping", shippingType, "300", "sats"],
            ]),
          ]);

          const res = await createOrder({
            productId: "product-1",
            paymentMethod,
            cashuToken: "cashu-token",
            shippingAddress,
          });

          expect(res.statusCode).toBe(400);
          expect(res.jsonBody).toMatchObject({
            error: "Shipping address is required",
            field: "shippingAddress",
          });
          expect(registerOrderParticipantsMock).not.toHaveBeenCalled();
          expect(walletCreateMintQuoteBolt11Mock).not.toHaveBeenCalled();
          expect(getTokenMetadataMock).not.toHaveBeenCalled();
          expect(swapCashuPaymentMock).not.toHaveBeenCalled();
          expect(createMcpOrderMock).not.toHaveBeenCalled();
        }
      );
    });

    it.each(["Free", "Free/Pickup", "Pickup", "N/A"])(
      "zeroes shippingCost for shippingType %s even if the listing's tag carries a nonzero cost",
      async (shippingType) => {
        listingRowsMock.mockResolvedValue([
          makeProductEvent([
            ["price", "1000", "sats"],
            ["shipping", shippingType, "500", "sats"],
          ]),
        ]);

        const res = await createOrder({
          productId: "product-1",
          shippingAddress: shippingType === "Free" ? address : undefined,
        });

        expect(res.statusCode).toBe(402);
        expect(pricingOf(res)).toMatchObject({
          shippingCost: 0,
          total: 1000,
        });
      }
    );

    it("keeps the listing's shippingCost for any other shippingType", async () => {
      listingRowsMock.mockResolvedValue([
        makeProductEvent([
          ["price", "1000", "sats"],
          ["shipping", "Added Cost", "300", "sats"],
        ]),
      ]);

      const res = await createOrder({
        productId: "product-1",
        shippingAddress: address,
      });

      expect(res.statusCode).toBe(402);
      expect(pricingOf(res)).toMatchObject({
        shippingCost: 300,
        total: 1300,
      });
    });
  });

  describe("seller free-shipping threshold", () => {
    const address = {
      name: "Buyer",
      address: "1 Main St",
      city: "Austin",
      stateProvince: "TX",
      postalCode: "78701",
      country: "United States of America",
    };

    function withListing(price: string, currency: string, ...tags: string[][]) {
      listingRowsMock.mockResolvedValue([
        makeProductEvent([
          ["price", price, currency],
          ["shipping", "Added Cost", "300", currency],
          ...tags,
        ]),
      ]);
    }

    function withThreshold(threshold: number, currency: string) {
      fetchShopProfileByPubkeyFromDbMock.mockResolvedValue({
        content: JSON.stringify({
          freeShippingThreshold: threshold,
          freeShippingCurrency: currency,
        }),
      });
    }

    const order = (body: Record<string, unknown> = {}) =>
      createOrder({
        productId: "product-1",
        shippingAddress: address,
        ...body,
      });

    it.each([
      ["below", 1, 300, 1300],
      ["at", 2, 0, 2000],
      ["above", 3, 0, 3000],
    ])(
      "charges the right shipping when the subtotal is %s the threshold",
      async (_position, quantity, shippingCost, total) => {
        withListing("1000", "sats");
        withThreshold(2000, "sats");

        const res = await order({ quantity });

        expect(res.statusCode).toBe(402);
        expect(pricingOf(res)).toMatchObject({ shippingCost, total });
        expect(walletCreateMintQuoteBolt11Mock).toHaveBeenCalledWith(total);
      }
    );

    it("compares the subtotal after the discount code", async () => {
      withListing("1000", "sats");
      withThreshold(1000, "sats");
      validateDiscountCodeMock.mockResolvedValue({
        valid: true,
        discount_percentage: 10,
      });

      const res = await order({ discountCode: "SAVE10" });

      expect(pricingOf(res)).toMatchObject({ shippingCost: 300, total: 1200 });
    });

    it("uses the bundle price for a bulk order", async () => {
      withListing("1000", "sats", ["bulk", "5", "4000"]);
      withThreshold(8000, "sats");

      const oneBundle = await order({ selectedBulkUnits: 5 });
      expect(pricingOf(oneBundle)).toMatchObject({
        shippingCost: 300,
        total: 4300,
      });

      const twoBundles = await order({ selectedBulkUnits: 5, quantity: 2 });
      expect(pricingOf(twoBundles)).toMatchObject({
        shippingCost: 0,
        total: 8000,
      });
    });

    it("converts a threshold in another currency", async () => {
      withListing("20000", "sats");
      withThreshold(10, "USD");
      getSatoshiValueMock.mockResolvedValue(15000);

      const res = await order();

      expect(getSatoshiValueMock).toHaveBeenCalledWith({
        amount: 10,
        currency: "USD",
      });
      expect(pricingOf(res)).toMatchObject({ shippingCost: 0, total: 20000 });
    });

    it("returns 502 without creating a quote when the listing price cannot be converted", async () => {
      withListing("20", "USD");
      withThreshold(1000, "sats");
      getSatoshiValueMock.mockRejectedValue(new Error("rate unavailable"));

      const res = await order();

      expect(res.statusCode).toBe(502);
      expect(res.jsonBody).toEqual({
        error: "Could not convert USD to sats: rate unavailable",
      });
      expect(walletCreateMintQuoteBolt11Mock).not.toHaveBeenCalled();
    });

    it("returns 503 when the shop profile cannot be read", async () => {
      withListing("1000", "sats");
      const { DatabaseUnavailableError } =
        await import("@/utils/db/db-service");
      fetchShopProfileByPubkeyFromDbMock.mockRejectedValue(
        new DatabaseUnavailableError("down")
      );

      const res = await order();

      expect(res.statusCode).toBe(503);
      expect(walletCreateMintQuoteBolt11Mock).not.toHaveBeenCalled();
    });
  });

  describe("discount code", () => {
    it("applies discountPercentage to subtotal when validateDiscountCode resolves valid", async () => {
      listingRowsMock.mockResolvedValue([
        makeProductEvent([["price", "1000", "sats"]]),
      ]);
      validateDiscountCodeMock.mockResolvedValue({
        valid: true,
        discount_percentage: 10,
      });

      const res = await createOrder({
        productId: "product-1",
        discountCode: "SAVE10",
      });

      expect(res.statusCode).toBe(402);
      expect(pricingOf(res)).toMatchObject({
        subtotal: 1000,
        discountPercentage: 10,
        discountedSubtotal: 900,
        total: 900,
      });
    });

    it("charges the same whole-sat amount as the web checkout for a fractional discounted price", async () => {
      listingRowsMock.mockResolvedValue([
        makeProductEvent([["price", "999", "sats"]]),
      ]);
      validateDiscountCodeMock.mockResolvedValue({
        valid: true,
        discount_percentage: 10,
      });

      const res = await createOrder({
        productId: "product-1",
        discountCode: "SAVE10",
      });

      // 10% off 999 is 899.1; the web checkout charges 900 for it.
      expect(res.statusCode).toBe(402);
      expect(walletCreateMintQuoteBolt11Mock).toHaveBeenCalledWith(900);
    });

    it("rejects an invalid discount code without creating an invoice or order", async () => {
      listingRowsMock.mockResolvedValue([
        makeProductEvent([["price", "1000", "sats"]]),
      ]);
      validateDiscountCodeMock.mockResolvedValue({ valid: false });

      const res = await createOrder({
        productId: "product-1",
        discountCode: "BOGUS",
      });

      expect(res.statusCode).toBe(400);
      expect(res.jsonBody).toEqual({ error: "Invalid discount code" });
      expect(walletCreateMintQuoteBolt11Mock).not.toHaveBeenCalled();
      expect(createMcpOrderMock).not.toHaveBeenCalled();
    });

    it("returns 503 without creating an invoice when the discount lookup cannot reach the database", async () => {
      const { DatabaseUnavailableError } =
        await import("@/utils/db/db-service");
      listingRowsMock.mockResolvedValue([
        makeProductEvent([["price", "1000", "sats"]]),
      ]);
      // Like db-service: a failed lookup only throws when asked to rethrow.
      validateDiscountCodeMock.mockImplementation(
        async (
          _code: string,
          _pubkey: string,
          opts?: { rethrow?: boolean }
        ) => {
          if (opts?.rethrow) throw new DatabaseUnavailableError("db down");
          return { valid: false };
        }
      );

      const res = await createOrder({
        productId: "product-1",
        discountCode: "SAVE10",
      });

      expect(res.statusCode).toBe(503);
      expect(walletCreateMintQuoteBolt11Mock).not.toHaveBeenCalled();
      expect(createMcpOrderMock).not.toHaveBeenCalled();
    });

    it("treats a blank discount code as no code, as the web checkout does", async () => {
      listingRowsMock.mockResolvedValue([
        makeProductEvent([["price", "1000", "sats"]]),
      ]);

      const res = await createOrder({
        productId: "product-1",
        discountCode: "   ",
      });

      expect(res.statusCode).toBe(402);
      expect(pricingOf(res).total).toBe(1000);
      expect(validateDiscountCodeMock).not.toHaveBeenCalled();
    });

    it("scopes the discount lookup to the product's pubkey (seller), not the buyer", async () => {
      listingRowsMock.mockResolvedValue([
        makeProductEvent([["price", "1000", "sats"]], {
          pubkey: SELLER_PUBKEY,
        }),
      ]);
      validateDiscountCodeMock.mockResolvedValue({ valid: false });

      await createOrder({ productId: "product-1", discountCode: "SAVE10" });

      expect(validateDiscountCodeMock).toHaveBeenCalledWith(
        "SAVE10",
        SELLER_PUBKEY,
        { rethrow: true }
      );
      expect(validateDiscountCodeMock).not.toHaveBeenCalledWith(
        "SAVE10",
        BUYER_PUBKEY,
        expect.anything()
      );
    });
  });

  describe("seller payment-method discount", () => {
    function withSellerProfile(content: string) {
      fetchAllProfilesFromDbMock.mockResolvedValue([
        {
          id: "profile-1",
          pubkey: SELLER_PUBKEY,
          created_at: Math.floor(Date.now() / 1000),
          kind: 30019,
          tags: [],
          content,
          sig: "sig",
        },
      ]);
    }

    it("applies the seller bitcoin discount after a valid code discount", async () => {
      listingRowsMock.mockResolvedValue([
        makeProductEvent([["price", "1000", "sats"]]),
      ]);
      validateDiscountCodeMock.mockResolvedValue({
        valid: true,
        discount_percentage: 10,
      });
      withSellerProfile(
        JSON.stringify({ paymentMethodDiscounts: { bitcoin: 5 } })
      );

      const res = await createOrder({
        productId: "product-1",
        discountCode: "SAVE10",
      });

      expect(res.statusCode).toBe(402);
      expect(pricingOf(res)).toMatchObject({
        subtotal: 1000,
        discountPercentage: 10,
        discountedSubtotal: 855,
        total: 855,
      });
    });

    it.each([0, -5, "5"])(
      "ignores bitcoin discount value %p when it is not a positive number",
      async (methodDiscount) => {
        listingRowsMock.mockResolvedValue([
          makeProductEvent([["price", "1000", "sats"]]),
        ]);
        withSellerProfile(
          JSON.stringify({
            paymentMethodDiscounts: { bitcoin: methodDiscount },
          })
        );

        const res = await createOrder({ productId: "product-1" });

        expect(res.statusCode).toBe(402);
        expect(pricingOf(res).total).toBe(1000);
      }
    );

    it("ignores a seller profile whose content isn't valid JSON (getSellerProfile catches and returns null)", async () => {
      listingRowsMock.mockResolvedValue([
        makeProductEvent([["price", "1000", "sats"]]),
      ]);
      withSellerProfile("not json");

      const res = await createOrder({ productId: "product-1" });

      expect(res.statusCode).toBe(402);
      expect(pricingOf(res).total).toBe(1000);
    });
  });

  describe("seller settings split across profile events", () => {
    const profileEvent = (
      kind: 0 | 30019,
      created_at: number,
      content: Record<string, unknown>
    ) => ({
      id: `profile-${kind}`,
      pubkey: SELLER_PUBKEY,
      created_at,
      kind,
      tags: [],
      content: JSON.stringify(content),
      sig: "sig",
    });
    const escrowSettings = {
      p2pk: { enabled: true, pubkey: "d".repeat(64), refundDelayDays: 7 },
    };
    const discountSettings = { paymentMethodDiscounts: { bitcoin: 5 } };

    // The database returns profile events newest first.
    function withProfiles(...events: ReturnType<typeof profileEvent>[]) {
      fetchAllProfilesFromDbMock.mockResolvedValue(
        [...events].sort((a, b) => b.created_at - a.created_at)
      );
    }

    beforeEach(() => {
      listingRowsMock.mockResolvedValue([
        makeProductEvent([["price", "1000", "sats"]]),
      ]);
    });

    it.each([
      ["older", 100, 200],
      ["newer", 200, 100],
    ])(
      "refuses an escrow seller when the user profile is %s than the shop profile",
      async (_order, userCreatedAt, shopCreatedAt) => {
        withProfiles(
          profileEvent(0, userCreatedAt, escrowSettings),
          profileEvent(30019, shopCreatedAt, discountSettings)
        );

        const res = await createOrder({ productId: "product-1" });

        expect(res.statusCode).toBe(400);
        expect(res.jsonBody).toMatchObject({
          error: expect.stringContaining("requires dispute escrow"),
        });
        expect(walletCreateMintQuoteBolt11Mock).not.toHaveBeenCalled();
      }
    );

    it.each([
      ["older", 100, 200],
      ["newer", 200, 100],
    ])(
      "applies the shop discount when the shop profile is %s than the user profile",
      async (_order, shopCreatedAt, userCreatedAt) => {
        withProfiles(
          profileEvent(30019, shopCreatedAt, discountSettings),
          profileEvent(0, userCreatedAt, { name: "Seller" })
        );

        const res = await createOrder({ productId: "product-1" });

        expect(res.statusCode).toBe(402);
        expect(pricingOf(res).total).toBe(950);
      }
    );

    it("looks up each setting only in the profile kind that holds it", async () => {
      withProfiles();

      await createOrder({ productId: "product-1" });

      expect(fetchAllProfilesFromDbMock.mock.calls).toEqual([
        [{ kind: 30019, pubkeys: [SELLER_PUBKEY] }],
        [{ kind: 0, pubkeys: [SELLER_PUBKEY] }],
      ]);
    });
  });

  describe("pricing block shape", () => {
    it("omits selectedSpecs when no size/volume/weight/bulk was selected", async () => {
      listingRowsMock.mockResolvedValue([
        makeProductEvent([["price", "1000", "sats"]]),
      ]);

      const res = await createOrder({ productId: "product-1" });

      expect(pricingOf(res).selectedSpecs).toBeUndefined();
    });

    it("includes selectedSpecs.size when selectedSize was selected", async () => {
      listingRowsMock.mockResolvedValue([
        makeProductEvent([
          ["price", "1000", "sats"],
          ["size", "S", "5"],
        ]),
      ]);

      const res = await createOrder({
        productId: "product-1",
        selectedSize: "S",
      });

      expect(pricingOf(res).selectedSpecs).toMatchObject({ size: "S" });
    });

    it("dispatches to handleCashuPayment when paymentMethod is 'cashu' (surfaces its own validation error instead of a Lightning invoice)", async () => {
      listingRowsMock.mockResolvedValue([
        makeProductEvent([["price", "1000", "sats"]]),
      ]);

      const res = await createOrder({
        productId: "product-1",
        paymentMethod: "cashu",
      });

      expect(res.statusCode).toBe(400);
      expect(res.jsonBody).toMatchObject({
        error:
          "cashuToken is required for Cashu payments. Provide a serialized Cashu token string.",
      });
      expect(walletCreateMintQuoteBolt11Mock).not.toHaveBeenCalled();
    });

    it("dispatches to handleLightningPayment by default", async () => {
      listingRowsMock.mockResolvedValue([
        makeProductEvent([["price", "1000", "sats"]]),
      ]);

      const res = await createOrder({ productId: "product-1" });

      expect(res.statusCode).toBe(402);
      expect(res.jsonBody).toMatchObject({ paymentMethod: "lightning" });
    });

    it("returns a generic 500 response when fetchAllProductsFromDb rejects", async () => {
      listingRowsMock.mockRejectedValueOnce(new Error("db unavailable"));

      const res = await createOrder({ productId: "product-1" });

      expect(res.statusCode).toBe(500);
      expect(res.jsonBody).toEqual({
        error: "Failed to create order",
      });
    });
  });
});

describe("handleLightningPayment", () => {
  it("does not create a payable invoice without the recovery encryption key", async () => {
    const previousKey = process.env.MCP_ENCRYPTION_KEY;
    delete process.env.MCP_ENCRYPTION_KEY;
    assertMcpEncryptionConfiguredMock.mockImplementationOnce(() =>
      jest
        .requireActual("@/utils/mcp/secret-encryption")
        .assertMcpEncryptionConfigured()
    );
    try {
      withPricedProduct();
      const res = await createOrder({ productId: "product-1" });
      expect(res.statusCode).toBe(500);
      expect(walletCreateMintQuoteBolt11Mock).not.toHaveBeenCalled();
      expect(createMcpOrderMock).not.toHaveBeenCalled();
      expect(saveMcpLightningPaymentMock).not.toHaveBeenCalled();
    } finally {
      if (previousKey === undefined) delete process.env.MCP_ENCRYPTION_KEY;
      else process.env.MCP_ENCRYPTION_KEY = previousKey;
    }
  });
  function withPricedProduct(tags: string[][] = [["price", "1000", "sats"]]) {
    listingRowsMock.mockResolvedValue([
      makeProductEvent(tags, { pubkey: SELLER_PUBKEY }),
    ]);
  }

  it.each(["1000.6", "1000.1"])(
    "rounds a fractional total of %s sats up to a whole sat before requesting a mint quote, as the web checkout does",
    async (price) => {
      withPricedProduct([["price", price, "sats"]]);

      const res = await createOrder({ productId: "product-1" });

      expect(res.statusCode).toBe(402);
      expect(walletCreateMintQuoteBolt11Mock).toHaveBeenCalledWith(1001);
    }
  );

  it("creates the order with payment_ref 'ln_<quote>' using the buyer/seller/product/quantity/amount/currency/shippingAddress computed by handleCreateOrder", async () => {
    withPricedProduct();
    walletCreateMintQuoteBolt11Mock.mockResolvedValue({
      quote: "quote-42",
      request: "lnbc42...",
    });
    const shippingAddress = {
      name: "Ada Lovelace",
      address: "1 Infinite Loop",
      city: "Cupertino",
      postalCode: "95014",
      stateProvince: "CA",
      country: "US",
    };

    await createOrder({
      productId: "product-1",
      quantity: 2,
      shippingAddress,
    });

    expect(createMcpOrderMock).toHaveBeenCalledWith(
      expect.stringMatching(/^mcp_\d+_[0-9a-f]{8}$/),
      1,
      BUYER_PUBKEY,
      SELLER_PUBKEY,
      "product-1",
      "",
      2,
      2000,
      "sats",
      shippingAddress,
      "ln_quote-42"
    );
  });

  it("saves the quote, mint, amount and listing in the database", async () => {
    withPricedProduct();
    walletCreateMintQuoteBolt11Mock.mockResolvedValue({
      quote: "quote-7",
      request: "lnbc7...",
    });
    getTrustedMintUrlMock.mockReturnValue("https://mint.example.com");

    await createOrder({ productId: "product-1" });

    const orderId = createMcpOrderMock.mock.calls[0]?.[0] as string;
    expect(saveMcpLightningPaymentMock).toHaveBeenCalledWith({
      orderId,
      quoteId: "quote-7",
      mintUrl: "https://mint.example.com",
      amountSats: 1000,
      productAddress: `30402:${SELLER_PUBKEY}:listing-1`,
      selectedSpecs: undefined,
    });
  });

  it("registers the buyer and seller before creating the invoice", async () => {
    withPricedProduct();

    await createOrder({ productId: "product-1" });

    const orderId = createMcpOrderMock.mock.calls[0]?.[0] as string;
    expect(registerOrderParticipantsMock).toHaveBeenCalledWith({
      orderId,
      buyerPubkey: BUYER_PUBKEY,
      sellerPubkey: SELLER_PUBKEY,
      productAddress: `30402:${SELLER_PUBKEY}:listing-1`,
    });
    expect(
      registerOrderParticipantsMock.mock.invocationCallOrder[0]
    ).toBeLessThan(
      walletCreateMintQuoteBolt11Mock.mock.invocationCallOrder[0]!
    );
  });

  it("refuses sellers with dispute escrow before creating an invoice", async () => {
    withPricedProduct();
    fetchAllProfilesFromDbMock.mockResolvedValue([
      {
        pubkey: SELLER_PUBKEY,
        kind: 0,
        content: JSON.stringify({
          p2pk: { enabled: true, pubkey: "f".repeat(64), refundDelayDays: 7 },
        }),
      },
    ]);

    const res = await createOrder({ productId: "product-1" });

    expect(res.statusCode).toBe(400);
    expect(walletCreateMintQuoteBolt11Mock).not.toHaveBeenCalled();
    expect(createMcpOrderMock).not.toHaveBeenCalled();
  });

  it("marks the order failed and returns 500 when the quote cannot be saved", async () => {
    withPricedProduct();
    saveMcpLightningPaymentMock.mockRejectedValueOnce(new Error("db down"));

    const res = await createOrder({ productId: "product-1" });

    const orderId = createMcpOrderMock.mock.calls[0]?.[0] as string;
    expect(res.statusCode).toBe(500);
    expect(updateMcpOrderPaymentMock).toHaveBeenCalledWith(
      orderId,
      `failed_${orderId}`,
      "failed"
    );
  });

  it("returns 402 payment_required with the bolt11 invoice, quoteId, amount, mintUrl, and a ~10-minute expiresAt", async () => {
    withPricedProduct();
    walletCreateMintQuoteBolt11Mock.mockResolvedValue({
      quote: "quote-9",
      request: "lnbc9...",
    });
    getTrustedMintUrlMock.mockReturnValue("https://mint.example.com");

    const before = Date.now();
    const res = await createOrder({ productId: "product-1" });
    const after = Date.now();

    expect(res.statusCode).toBe(402);
    const body = res.jsonBody as {
      status: string;
      paymentMethod: string;
      payment: {
        bolt11: string;
        quoteId: string;
        amount: number;
        currency: string;
        mintUrl: string;
        expiresAt: string;
      };
    };
    expect(body.status).toBe("payment_required");
    expect(body.paymentMethod).toBe("lightning");
    expect(body.payment).toMatchObject({
      bolt11: "lnbc9...",
      quoteId: "quote-9",
      amount: 1000,
      currency: "sats",
      mintUrl: "https://mint.example.com",
    });
    const expiresAt = new Date(body.payment.expiresAt).getTime();
    expect(expiresAt).toBeGreaterThanOrEqual(before + 10 * 60 * 1000);
    expect(expiresAt).toBeLessThanOrEqual(after + 10 * 60 * 1000);
  });

  it.each([
    [
      "wallet.loadMint",
      () => walletLoadMintMock.mockRejectedValueOnce(new Error("mint offline")),
    ],
    [
      "wallet.createMintQuoteBolt11",
      () =>
        walletCreateMintQuoteBolt11Mock.mockRejectedValueOnce(
          new Error("quote failed")
        ),
    ],
  ])(
    "returns 500 'Failed to generate Lightning invoice' with details when %s throws, without creating an order",
    async (_label, setupFailure) => {
      withPricedProduct();
      setupFailure();

      const res = await createOrder({ productId: "product-1" });

      expect(res.statusCode).toBe(500);
      expect(res.jsonBody).toMatchObject({
        error: "Failed to generate Lightning invoice",
      });
      expect(createMcpOrderMock).not.toHaveBeenCalled();
    }
  );

  it("returns the generic 500 'Failed to create order' (not an unhandled rejection) when the computed amount is invalid — handleCreateOrder awaits handleLightningPayment, so a synchronous throw from toCashuMintAmountSats is caught by handleCreateOrder's own try/catch", async () => {
    withPricedProduct([["price", "0", "sats"]]);

    const req = createMockRequest({
      method: "POST",
      body: { productId: "product-1" },
    });
    const res = createMockResponse();

    await handler(req, res as unknown as NextApiResponse);

    expect(res.statusCode).toBe(500);
    expect(res.jsonBody).toEqual({ error: "Failed to create order" });
    expect(walletCreateMintQuoteBolt11Mock).not.toHaveBeenCalled();
    expect(createMcpOrderMock).not.toHaveBeenCalled();
  });

  describe("fiat currency conversion", () => {
    it("requests the mint quote for the converted amount and calls getSatoshiValue with the right amount and currency", async () => {
      withPricedProduct([["price", "100", "USD"]]);
      getSatoshiValueMock.mockResolvedValue(150_000);

      const res = await createOrder({ productId: "product-1" });

      expect(res.statusCode).toBe(402);
      expect(getSatoshiValueMock).toHaveBeenCalledWith({
        amount: 100,
        currency: "USD",
      });
      expect(walletCreateMintQuoteBolt11Mock).toHaveBeenCalledWith(150_000);
      const body = res.jsonBody as {
        payment: {
          amount: number;
          currency: string;
        };
      };
      expect(body.payment.amount).toBe(150_000);
      expect(body.payment.currency).toBe("sats");
    });

    it("rounds a fractional converted amount up to a whole sat, as the web checkout does", async () => {
      withPricedProduct([["price", "100", "USD"]]);
      getSatoshiValueMock.mockResolvedValue(150_000.2);

      const res = await createOrder({ productId: "product-1" });

      expect(res.statusCode).toBe(402);
      expect(walletCreateMintQuoteBolt11Mock).toHaveBeenCalledWith(150_001);
    });

    it("returns 502 with a conversion error without creating an invoice or order when rate lookup rejects", async () => {
      withPricedProduct([["price", "100", "USD"]]);
      getSatoshiValueMock.mockRejectedValue(new Error("Rate lookup rejected"));

      const res = await createOrder({ productId: "product-1" });

      expect(res.statusCode).toBe(502);
      expect(res.jsonBody).toEqual({
        error: "Could not convert USD to sats: Rate lookup rejected",
      });
      expect(walletCreateMintQuoteBolt11Mock).not.toHaveBeenCalled();
      expect(createMcpOrderMock).not.toHaveBeenCalled();
    });

    it("releases the key after an early conversion failure so the same request can retry safely", async () => {
      withPricedProduct([["price", "100", "USD"]]);
      getSatoshiValueMock
        .mockRejectedValueOnce(new Error("Rate lookup rejected"))
        .mockResolvedValueOnce(150_000);

      const first = await createOrder(
        { productId: "product-1" },
        { "idempotency-key": "purchase-early-failure" }
      );
      expect(first.statusCode).toBe(502);
      expect(releaseMcpIdempotencyKeyMock).toHaveBeenCalledTimes(1);
      expect(completeMcpIdempotencyKeyMock).not.toHaveBeenCalled();

      const retry = await createOrder(
        { productId: "product-1" },
        { "idempotency-key": "purchase-early-failure" }
      );
      expect(retry.statusCode).toBe(402);
      expect(walletCreateMintQuoteBolt11Mock).toHaveBeenCalledTimes(1);
      expect(createMcpOrderMock).toHaveBeenCalledTimes(1);
    });
  });
});

describe("handleCashuPayment", () => {
  const VALID_MINT = "https://mint.example.com";
  const CASHU_TOKEN = "cashuBabc123";

  function withPricedProduct(
    tags: string[][] = [
      ["d", "listing-1"],
      ["price", "1000", "sats"],
    ]
  ) {
    listingRowsMock.mockResolvedValue([
      makeProductEvent(tags, { pubkey: SELLER_PUBKEY }),
    ]);
  }

  // cashu-ts 4 reads proof amounts as Amount objects, not numbers.
  const amountObject = (value: number) => ({
    toNumber: () => value,
    toString: () => String(value),
  });

  function tokenMetadata(
    overrides: Partial<{
      proofs: Array<{ amount: unknown }>;
      mint: string | undefined;
      unit: string;
    }> = {}
  ) {
    const { proofs = [{ amount: amountObject(1000) }], ...rest } = overrides;
    return { unit: "sat", mint: VALID_MINT, incompleteProofs: proofs, ...rest };
  }

  function settlement(overrides: Record<string, unknown> = {}) {
    return {
      sellerToken: "cashuBseller",
      changeToken: null,
      changeAmount: 0,
      refundToken: "cashuBrefund",
      refundAmount: 1000,
      ...overrides,
    };
  }

  beforeEach(() => {
    withPricedProduct();
    getTrustedMintUrlMock.mockReturnValue(VALID_MINT);
    getTokenMetadataMock.mockReturnValue(tokenMetadata());
    registerOrderParticipantsMock.mockResolvedValue("created");
    swapCashuPaymentMock.mockResolvedValue(settlement());
    sendOrderPaymentDmMock.mockResolvedValue(undefined);
    updateMcpOrderPaymentMock.mockResolvedValue(undefined);
  });

  async function createCashuOrder(overrides: Record<string, unknown> = {}) {
    return createOrder({
      productId: "product-1",
      paymentMethod: "cashu",
      cashuToken: CASHU_TOKEN,
      ...overrides,
    });
  }

  describe("validation", () => {
    it("returns 400 with an example payload when cashuToken is missing", async () => {
      const res = await createOrder({
        productId: "product-1",
        paymentMethod: "cashu",
      });

      expect(res.statusCode).toBe(400);
      expect(res.jsonBody).toMatchObject({
        error:
          "cashuToken is required for Cashu payments. Provide a serialized Cashu token string.",
        example: { paymentMethod: "cashu", cashuToken: "cashuBo2F0..." },
      });
      expect(getTokenMetadataMock).not.toHaveBeenCalled();
    });

    it("returns 400 'Invalid Cashu token' when the token cannot be parsed", async () => {
      getTokenMetadataMock.mockImplementationOnce(() => {
        throw new Error("malformed token");
      });

      const res = await createCashuOrder();

      expect(res.statusCode).toBe(400);
      expect(res.jsonBody).toMatchObject({ error: "Invalid Cashu token" });
      expect(swapCashuPaymentMock).not.toHaveBeenCalled();
    });

    it("returns 400 'Invalid Cashu token: no proofs found' when the token has no proofs", async () => {
      getTokenMetadataMock.mockReturnValueOnce(tokenMetadata({ proofs: [] }));

      const res = await createCashuOrder();

      expect(res.statusCode).toBe(400);
      expect(res.jsonBody).toMatchObject({
        error: "Invalid Cashu token: no proofs found",
      });
    });

    it("rejects tokens that are not in sats", async () => {
      getTokenMetadataMock.mockReturnValueOnce(tokenMetadata({ unit: "usd" }));

      const res = await createCashuOrder();

      expect(res.statusCode).toBe(400);
      expect(res.jsonBody).toMatchObject({
        error: 'Only sat tokens are accepted, got "usd"',
      });
      expect(swapCashuPaymentMock).not.toHaveBeenCalled();
    });

    it("returns 400 with provided/required amounts when the token is worth less than the order", async () => {
      getTokenMetadataMock.mockReturnValueOnce(
        tokenMetadata({ proofs: [{ amount: amountObject(500) }] })
      );

      const res = await createCashuOrder();

      expect(res.statusCode).toBe(400);
      expect(res.jsonBody).toMatchObject({
        error: "Insufficient Cashu token amount",
        provided: 500,
        required: 1000,
        currency: "sats",
      });
      expect(swapCashuPaymentMock).not.toHaveBeenCalled();
    });

    it("adds up Amount proofs as numbers instead of joining them as text", async () => {
      // Worth 127 sats. Joined as text this reads as "06432168421".
      getTokenMetadataMock.mockReturnValueOnce(
        tokenMetadata({
          proofs: [64, 32, 16, 8, 4, 2, 1].map((n) => ({
            amount: amountObject(n),
          })),
        })
      );

      const res = await createCashuOrder();

      expect(res.statusCode).toBe(400);
      expect(res.jsonBody).toMatchObject({
        error: "Insufficient Cashu token amount",
        provided: 127,
        required: 1000,
      });
    });

    it("rejects an invalid discount code before taking the token", async () => {
      validateDiscountCodeMock.mockResolvedValue({ valid: false });

      const res = await createCashuOrder({ discountCode: "BOGUS" });

      expect(res.statusCode).toBe(400);
      expect(res.jsonBody).toEqual({ error: "Invalid discount code" });
      expect(swapCashuPaymentMock).not.toHaveBeenCalled();
      expect(createMcpOrderMock).not.toHaveBeenCalled();
    });
  });

  describe("mint allowlist", () => {
    it("rejects a token from a mint that is not the trusted mint before touching it", async () => {
      getTokenMetadataMock.mockReturnValueOnce(
        tokenMetadata({ mint: "https://evil-mint.example" })
      );

      const res = await createCashuOrder();

      expect(res.statusCode).toBe(400);
      expect(res.jsonBody).toMatchObject({
        error:
          "Cashu token issuer is not a supported mint. Only tokens from trusted mints are accepted.",
        supportedMints: [VALID_MINT],
      });
      expect(swapCashuPaymentMock).not.toHaveBeenCalled();
    });

    it("rejects a token with no mint URL at all", async () => {
      getTokenMetadataMock.mockReturnValueOnce(
        tokenMetadata({ mint: undefined })
      );

      const res = await createCashuOrder();

      expect(res.statusCode).toBe(400);
      expect(swapCashuPaymentMock).not.toHaveBeenCalled();
    });
  });

  describe("seller checks", () => {
    it("rejects Cashu self-purchase before registering participants or swapping", async () => {
      listingRowsMock.mockResolvedValue([
        makeProductEvent(
          [
            ["d", "listing-1"],
            ["price", "1000", "sats"],
          ],
          { pubkey: BUYER_PUBKEY }
        ),
      ]);

      const res = await createCashuOrder();

      expect(res.statusCode).toBe(400);
      expect(res.jsonBody).toEqual({
        error: "Buyer and seller must be different",
      });
      expect(registerOrderParticipantsMock).not.toHaveBeenCalled();
      expect(swapCashuPaymentMock).not.toHaveBeenCalled();
      expect(createMcpOrderMock).not.toHaveBeenCalled();
    });

    it("refuses sellers with dispute escrow before taking any funds", async () => {
      fetchAllProfilesFromDbMock.mockResolvedValue([
        {
          pubkey: SELLER_PUBKEY,
          kind: 0,
          content: JSON.stringify({
            p2pk: { enabled: true, pubkey: "f".repeat(64), refundDelayDays: 7 },
          }),
        },
      ]);

      const res = await createCashuOrder();

      expect(res.statusCode).toBe(400);
      expect(res.jsonBody).toMatchObject({
        error:
          "This seller requires dispute escrow, which is not supported for MCP orders yet.",
      });
      expect(swapCashuPaymentMock).not.toHaveBeenCalled();
      expect(createMcpOrderMock).not.toHaveBeenCalled();
    });

    it("still takes payment when the seller's escrow setting is switched off", async () => {
      fetchAllProfilesFromDbMock.mockResolvedValue([
        {
          pubkey: SELLER_PUBKEY,
          kind: 0,
          content: JSON.stringify({ p2pk: { enabled: false } }),
        },
      ]);

      const res = await createCashuOrder();

      expect(res.statusCode).toBe(201);
    });

    it("registers the buyer and seller for the order before swapping", async () => {
      await createCashuOrder();

      const orderId = createMcpOrderMock.mock.calls[0]?.[0] as string;
      expect(registerOrderParticipantsMock).toHaveBeenCalledWith({
        orderId,
        buyerPubkey: BUYER_PUBKEY,
        sellerPubkey: SELLER_PUBKEY,
        productAddress: `30402:${SELLER_PUBKEY}:listing-1`,
      });
      expect(
        registerOrderParticipantsMock.mock.invocationCallOrder[0]
      ).toBeLessThan(swapCashuPaymentMock.mock.invocationCallOrder[0]!);
    });
  });

  describe("settlement", () => {
    it("swaps the token at the trusted mint for the required amount", async () => {
      await createCashuOrder();

      expect(swapCashuPaymentMock).toHaveBeenCalledWith(
        CASHU_TOKEN,
        VALID_MINT,
        1000
      );
    });

    it("returns the mint's rejection when the swap fails, without creating an order", async () => {
      const { OrderPaymentError } = jest.requireActual(
        "@/utils/mcp/order-payment"
      );
      swapCashuPaymentMock.mockRejectedValueOnce(
        new OrderPaymentError(400, "The mint did not accept the Cashu token.")
      );

      const res = await createCashuOrder();

      expect(res.statusCode).toBe(400);
      expect(res.jsonBody).toMatchObject({
        error: "The mint did not accept the Cashu token.",
      });
      expect(createMcpOrderMock).not.toHaveBeenCalled();
      expect(sendOrderPaymentDmMock).not.toHaveBeenCalled();
    });

    it("sends the seller token to the seller before marking the order paid", async () => {
      withPricedProduct([
        ["price", "1000", "sats"],
        ["size", "M", "5"],
        ["volume", "250ml", "1000"],
        ["weight", "100g", "800"],
      ]);
      getTokenMetadataMock.mockReturnValueOnce(
        tokenMetadata({ proofs: [{ amount: amountObject(2000) }] })
      );
      const res = await createCashuOrder({
        quantity: 2,
        selectedSize: "M",
        selectedVolume: "250ml",
        selectedWeight: "100g",
        shippingAddress: { name: "Ann", city: "Oslo" },
      });

      expect(res.statusCode).toBe(201);
      const orderId = createMcpOrderMock.mock.calls[0]?.[0] as string;
      expect(sendOrderPaymentDmMock).toHaveBeenCalledWith(
        expect.objectContaining({
          orderId,
          buyerPubkey: BUYER_PUBKEY,
          sellerPubkey: SELLER_PUBKEY,
          productAddress: `30402:${SELLER_PUBKEY}:listing-1`,
          quantity: 2,
          selectedSpecs: expect.objectContaining({
            size: "M",
            volume: "250ml",
            weight: "100g",
          }),
          amount: 2000,
          token: "cashuBseller",
          shippingAddress: { name: "Ann", city: "Oslo" },
        })
      );
      expect(updateMcpOrderPaymentMock).toHaveBeenCalledWith(
        orderId,
        `paid_${orderId}`,
        "paid"
      );
      expect(sendOrderPaymentDmMock.mock.invocationCallOrder[0]).toBeLessThan(
        updateMcpOrderPaymentMock.mock.invocationCallOrder[0]!
      );
    });

    it("creates the order with payment_ref 'cashu_<orderId>'", async () => {
      await createCashuOrder();

      const orderId = createMcpOrderMock.mock.calls[0]?.[0] as string;
      expect(createMcpOrderMock).toHaveBeenCalledWith(
        orderId,
        1,
        BUYER_PUBKEY,
        SELLER_PUBKEY,
        "product-1",
        "",
        1,
        1000,
        "sats",
        null,
        `cashu_${orderId}`
      );
    });

    it("returns 201 with the change token when the buyer overpaid", async () => {
      getTokenMetadataMock.mockReturnValueOnce(
        tokenMetadata({ proofs: [{ amount: amountObject(1200) }] })
      );
      swapCashuPaymentMock.mockResolvedValueOnce(
        settlement({ changeToken: "cashuBchange", changeAmount: 200 })
      );

      const res = await createCashuOrder();

      expect(res.statusCode).toBe(201);
      expect(res.jsonBody).toMatchObject({
        success: true,
        paymentMethod: "cashu",
        payment: {
          method: "cashu",
          amount: 1200,
          required: 1000,
          status: "paid",
          change: 200,
          changeToken: "cashuBchange",
        },
      });
    });

    it("reports no change when the token matches the order exactly", async () => {
      const res = await createCashuOrder();

      expect(res.statusCode).toBe(201);
      expect(res.jsonBody).toMatchObject({
        payment: { change: 0, changeToken: null },
      });
    });
  });

  describe("failures after the swap", () => {
    it("hands back a refund token when the order cannot be recorded", async () => {
      createMcpOrderMock.mockRejectedValueOnce(new Error("db insert failed"));

      const res = await createCashuOrder();

      expect(res.statusCode).toBe(502);
      expect(res.jsonBody).toMatchObject({
        refundToken: "cashuBrefund",
        refundAmount: 1000,
        currency: "sats",
      });
      expect(sendOrderPaymentDmMock).not.toHaveBeenCalled();
    });

    it("hands back a refund token and marks the order failed when the seller cannot be paid", async () => {
      sendOrderPaymentDmMock.mockRejectedValueOnce(new Error("cache down"));

      const res = await createCashuOrder();

      const orderId = createMcpOrderMock.mock.calls[0]?.[0] as string;
      expect(res.statusCode).toBe(502);
      expect(res.jsonBody).toMatchObject({ refundToken: "cashuBrefund" });
      expect(updateMcpOrderPaymentMock).toHaveBeenCalledWith(
        orderId,
        `failed_${orderId}`,
        "failed"
      );
      expect(updateMcpOrderPaymentMock).not.toHaveBeenCalledWith(
        orderId,
        `paid_${orderId}`,
        "paid"
      );
    });

    it("still confirms the order when only the paid-status write fails", async () => {
      updateMcpOrderPaymentMock.mockRejectedValueOnce(new Error("db down"));

      const res = await createCashuOrder();

      expect(res.statusCode).toBe(201);
      expect(res.jsonBody).toMatchObject({ success: true });
    });
  });

  describe("fiat currency conversion", () => {
    it("returns 400 with the converted required value when the token under-pays", async () => {
      withPricedProduct([
        ["d", "listing-1"],
        ["price", "100", "USD"],
      ]);
      getSatoshiValueMock.mockResolvedValue(150_000);
      getTokenMetadataMock.mockReturnValueOnce(
        tokenMetadata({ proofs: [{ amount: amountObject(100) }] })
      );

      const res = await createCashuOrder();

      expect(res.statusCode).toBe(400);
      expect(getSatoshiValueMock).toHaveBeenCalledWith({
        amount: 100,
        currency: "USD",
      });
      expect(res.jsonBody).toMatchObject({
        error: "Insufficient Cashu token amount",
        provided: 100,
        required: 150_000,
        currency: "sats",
      });
      expect(swapCashuPaymentMock).not.toHaveBeenCalled();
    });

    it("swaps for the converted amount when the token is sufficient", async () => {
      withPricedProduct([
        ["d", "listing-1"],
        ["price", "100", "USD"],
      ]);
      getSatoshiValueMock.mockResolvedValue(150_000);
      getTokenMetadataMock.mockReturnValueOnce(
        tokenMetadata({ proofs: [{ amount: amountObject(160_000) }] })
      );

      const res = await createCashuOrder();

      expect(res.statusCode).toBe(201);
      expect(swapCashuPaymentMock).toHaveBeenCalledWith(
        CASHU_TOKEN,
        VALID_MINT,
        150_000
      );
    });

    it("returns 502 without touching the token or creating an order when rate lookup rejects", async () => {
      withPricedProduct([
        ["d", "listing-1"],
        ["price", "100", "USD"],
      ]);
      getSatoshiValueMock.mockRejectedValue(new Error("Rate lookup rejected"));

      const res = await createCashuOrder();

      expect(res.statusCode).toBe(502);
      expect(res.jsonBody).toEqual({
        error: "Could not convert USD to sats: Rate lookup rejected",
      });
      expect(swapCashuPaymentMock).not.toHaveBeenCalled();
      expect(createMcpOrderMock).not.toHaveBeenCalled();
    });
  });
});

describe("handleGetOrder / handleListOrders", () => {
  function makeMcpOrder(overrides: Record<string, unknown> = {}) {
    return {
      id: 1,
      order_id: "mcp_1",
      api_key_id: 1,
      buyer_pubkey: BUYER_PUBKEY,
      seller_pubkey: SELLER_PUBKEY,
      product_id: "product-1",
      product_title: "Test Product",
      quantity: 1,
      amount_total: 1000,
      currency: "sats",
      shipping_address: null,
      payment_ref: "ln_quote-1",
      payment_status: "pending",
      order_status: "pending",
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      ...overrides,
    };
  }

  async function getOrder(orderId: string) {
    const req = createMockRequest({ method: "GET", query: { orderId } });
    const res = createMockResponse();
    await handler(req, res as unknown as NextApiResponse);
    return res;
  }

  async function listOrders(
    query: Record<string, string | string[] | undefined> = {}
  ) {
    const req = createMockRequest({ method: "GET", query });
    const res = createMockResponse();
    await handler(req, res as unknown as NextApiResponse);
    return res;
  }

  describe("handleGetOrder", () => {
    it("returns 404 'Order not found' when getMcpOrder resolves null", async () => {
      getMcpOrderMock.mockResolvedValueOnce(null);

      const res = await getOrder("mcp_missing");

      expect(res.statusCode).toBe(404);
      expect(res.jsonBody).toEqual({ error: "Order not found" });
    });

    it("returns 403 'Not authorized to view this order' when the requester is neither the buyer nor the seller", async () => {
      const otherBuyer = "x".repeat(64);
      const otherSeller = "y".repeat(64);
      getMcpOrderMock.mockResolvedValueOnce(
        makeMcpOrder({ buyer_pubkey: otherBuyer, seller_pubkey: otherSeller })
      );

      const res = await getOrder("mcp_1");

      expect(res.statusCode).toBe(403);
      expect(res.jsonBody).toEqual({
        error: "Not authorized to view this order",
      });
    });

    it("returns 200 with success:true and the formatted order containing buyerPubkey when the requester is the seller", async () => {
      const { formatOrderForResponse } = jest.requireActual(
        "@/mcp/tools/purchase-tools"
      );
      formatOrderForResponseMock.mockImplementationOnce(formatOrderForResponse);

      const otherBuyer = "x".repeat(64);
      const order = makeMcpOrder({
        buyer_pubkey: otherBuyer,
        seller_pubkey: BUYER_PUBKEY,
      });
      getMcpOrderMock.mockResolvedValueOnce(order);

      const res = await getOrder("mcp_1");

      expect(res.statusCode).toBe(200);
      expect(formatOrderForResponseMock).toHaveBeenCalledWith(order);
      const body = res.jsonBody as {
        success: boolean;
        order: Record<string, unknown>;
      };
      expect(body.success).toBe(true);
      expect(body.order.buyerPubkey).toBe(otherBuyer);
      expect(body.order.sellerPubkey).toBe(BUYER_PUBKEY);
    });

    it("returns 200 with success:true and the formatted order when the buyer pubkeys match", async () => {
      const order = makeMcpOrder({ buyer_pubkey: BUYER_PUBKEY });
      getMcpOrderMock.mockResolvedValueOnce(order);

      const res = await getOrder("mcp_1");

      expect(res.statusCode).toBe(200);
      expect(res.jsonBody).toEqual({ success: true, order });
      expect(formatOrderForResponseMock).toHaveBeenCalledWith(order);
    });

    it("returns 500 'Failed to get order' when getMcpOrder throws", async () => {
      getMcpOrderMock.mockRejectedValueOnce(new Error("db down"));

      const res = await getOrder("mcp_1");

      expect(res.statusCode).toBe(500);
      expect(res.jsonBody).toEqual({ error: "Failed to get order" });
    });
  });

  describe("handleListOrders", () => {
    it("defaults to limit=50 offset=0 when query params are absent", async () => {
      await listOrders({});

      expect(listMcpOrdersMock).toHaveBeenCalledWith(BUYER_PUBKEY, 50, 0);
    });

    it("parses limit/offset from query strings", async () => {
      await listOrders({ limit: "5", offset: "20" });

      expect(listMcpOrdersMock).toHaveBeenCalledWith(BUYER_PUBKEY, 5, 20);
    });

    it("falls back to defaults when limit/offset query params are non-numeric", async () => {
      await listOrders({ limit: "abc", offset: "xyz" });

      expect(listMcpOrdersMock).toHaveBeenCalledWith(BUYER_PUBKEY, 50, 0);
    });

    it("scopes the lookup to whichever pubkey authenticateRequest resolved for this request, not a fixed value", async () => {
      const otherPubkey = "d".repeat(64);
      authenticateRequestMock.mockImplementationOnce(async () =>
        makeApiKey({ pubkey: otherPubkey })
      );

      await listOrders({});

      expect(listMcpOrdersMock).toHaveBeenCalledWith(otherPubkey, 50, 0);
    });

    it("returns success:true, the formatted orders, and count equal to the returned array length", async () => {
      const orders = [
        makeMcpOrder({ order_id: "mcp_1" }),
        makeMcpOrder({ order_id: "mcp_2" }),
      ];
      listMcpOrdersMock.mockResolvedValueOnce(orders);

      const res = await listOrders({});

      expect(res.statusCode).toBe(200);
      expect(res.jsonBody).toEqual({ success: true, orders, count: 2 });
    });

    it("returns 500 'Failed to list orders' when listMcpOrders throws", async () => {
      listMcpOrdersMock.mockRejectedValueOnce(new Error("db down"));

      const res = await listOrders({});

      expect(res.statusCode).toBe(500);
      expect(res.jsonBody).toEqual({ error: "Failed to list orders" });
    });

    it("queries listMcpOrdersAsSeller when role=seller", async () => {
      await listOrders({ role: "seller" });

      expect(listMcpOrdersAsSellerMock).toHaveBeenCalledWith(
        BUYER_PUBKEY,
        50,
        0
      );
      expect(listMcpOrdersMock).not.toHaveBeenCalled();
    });

    it("queries listMcpOrders when role=buyer explicitly", async () => {
      await listOrders({ role: "buyer" });

      expect(listMcpOrdersMock).toHaveBeenCalledWith(BUYER_PUBKEY, 50, 0);
      expect(listMcpOrdersAsSellerMock).not.toHaveBeenCalled();
    });

    it("returns 400 when role parameter is invalid", async () => {
      const res = await listOrders({ role: "admin" });

      expect(res.statusCode).toBe(400);
      expect(res.jsonBody).toEqual({
        error: "Invalid role parameter. Must be 'buyer' or 'seller'.",
      });
      expect(listMcpOrdersMock).not.toHaveBeenCalled();
      expect(listMcpOrdersAsSellerMock).not.toHaveBeenCalled();
    });

    it("returns 400 when role parameter is an array (repeated query param)", async () => {
      const res = await listOrders({ role: ["seller", "seller"] });

      expect(res.statusCode).toBe(400);
      expect(res.jsonBody).toEqual({
        error: "Invalid role parameter. Must be 'buyer' or 'seller'.",
      });
      expect(listMcpOrdersMock).not.toHaveBeenCalled();
      expect(listMcpOrdersAsSellerMock).not.toHaveBeenCalled();
    });

    it("returns 500 'Failed to list orders' when listMcpOrdersAsSeller throws", async () => {
      listMcpOrdersAsSellerMock.mockRejectedValueOnce(new Error("db down"));

      const res = await listOrders({ role: "seller" });

      expect(res.statusCode).toBe(500);
      expect(res.jsonBody).toEqual({ error: "Failed to list orders" });
    });
  });
});
