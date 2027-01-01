import { getDbPool } from "@/utils/db/db-service";
import type { SerializedOutputData } from "@cashu/cashu-ts";
import {
  createMcpOrder,
  getMcpOrder,
  isMcpOrderAddressEditable,
  listMcpOrders,
  listMcpOrdersAsSeller,
  updateMcpOrderPayment,
  updateMcpOrderStatus,
  updateMcpOrderAddress,
  formatOrderForResponse,
  reserveMcpIdempotencyKey,
  completeMcpIdempotencyKey,
  releaseMcpIdempotencyKey,
  setMcpIdempotencyOrderId,
  setMcpLightningToken,
  saveMcpLightningMintOutputs,
  getMcpLightningPayment,
  type McpOrder,
} from "@/mcp/tools/purchase-tools";

jest.mock("@/utils/db/db-service", () => ({
  getDbPool: jest.fn(),
}));

const BUYER_PUBKEY = "buyer-pubkey";
const SELLER_PUBKEY = "seller-pubkey";

function makeOrderRow(overrides: Partial<McpOrder> = {}): McpOrder {
  return {
    id: 1,
    order_id: "order-1",
    api_key_id: 10,
    buyer_pubkey: BUYER_PUBKEY,
    seller_pubkey: SELLER_PUBKEY,
    product_id: "prod-1",
    product_title: "Handmade Mug",
    quantity: 2,
    amount_total: 1000,
    currency: "SATS",
    shipping_address: null,
    payment_ref: null,
    payment_status: "pending",
    order_status: "pending",
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function mockDbPool(
  queryImpl: (
    sql: string,
    params?: unknown[]
  ) => { rows: unknown[] } | Promise<{ rows: unknown[] }>
) {
  const query = jest.fn().mockImplementation(queryImpl);
  const release = jest.fn();
  const connect = jest.fn().mockResolvedValue({ query, release });
  jest.mocked(getDbPool).mockReturnValue({ connect } as any);
  return { query, release, connect };
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe("MCP Lightning recovery persistence", () => {
  it("rejects a token write when the payment row is missing", async () => {
    mockDbPool(() => ({ rows: [] }));

    await expect(
      setMcpLightningToken("order-1", "cashuBtoken")
    ).rejects.toThrow("disappeared");
  });

  it("does not mint against a missing claim row", async () => {
    process.env.MCP_ENCRYPTION_KEY = "test-only-mcp-encryption-key";
    mockDbPool(() => ({ rows: [] }));

    await expect(
      saveMcpLightningMintOutputs("order-1", "keyset-1", [])
    ).rejects.toThrow("claim disappeared");
  });

  it("encrypts prepared outputs and reads them back for recovery", async () => {
    process.env.MCP_ENCRYPTION_KEY = "test-only-mcp-encryption-key";
    const outputs = [{ secret: "proof-secret" }] as SerializedOutputData[];
    let encryptedOutputs = "";
    mockDbPool((sql, params) => {
      if (sql.includes("SET mint_outputs")) {
        encryptedOutputs = String(params?.[1]);
        return { rows: [{ order_id: "order-1" }] };
      }
      return {
        rows: [
          {
            order_id: "order-1",
            mint_outputs: encryptedOutputs,
            claim_age_seconds: 3,
          },
        ],
      };
    });

    await saveMcpLightningMintOutputs("order-1", "keyset-1", outputs);
    expect(encryptedOutputs).not.toContain("proof-secret");
    expect((await getMcpLightningPayment("order-1"))?.mint_outputs).toEqual({
      keysetId: "keyset-1",
      outputs,
    });
  });
});

describe("MCP order idempotency persistence", () => {
  const leaseUntil = "2026-12-21 15:00:00.123456+00";

  it("preserves the database lease precision on a new reservation", async () => {
    const { query } = mockDbPool((sql) => ({
      rows: sql.includes("INSERT INTO") ? [{ lease_until: leaseUntil }] : [],
    }));
    await expect(
      reserveMcpIdempotencyKey(1, "key-1", "hash-1")
    ).resolves.toEqual({
      state: "reserved",
      leaseUntil,
    });
    expect(query).toHaveBeenCalledTimes(2);
  });

  it("replays the saved response and encrypts spendable Cashu tokens at rest", async () => {
    process.env.MCP_ENCRYPTION_KEY = "test-only-mcp-encryption-key";
    const body = {
      payment: { changeToken: "cashu-change-secret" },
      refundToken: "cashu-refund-secret",
    };
    let storedBody: unknown;
    mockDbPool((sql, params) => {
      if (sql.includes("SET response_status")) {
        storedBody = JSON.parse(String(params?.[1]));
        return { rows: [{ idempotency_key: "key-1" }] };
      }
      if (sql.includes("INSERT INTO mcp_idempotency_requests"))
        return { rows: [] };
      if (sql.includes("SELECT request_hash")) {
        return {
          rows: [
            {
              request_hash: "hash-1",
              response_status: 402,
              response_body: storedBody,
              lease_until: new Date(Date.now() + 60_000),
              order_id: "order-1",
            },
          ],
        };
      }
      return { rows: [] };
    });

    await completeMcpIdempotencyKey(
      1,
      "key-1",
      "hash-1",
      402,
      body,
      leaseUntil
    );
    expect(JSON.stringify(storedBody)).not.toContain("cashu-change-secret");
    expect(JSON.stringify(storedBody)).not.toContain("cashu-refund-secret");
    const replay = await reserveMcpIdempotencyKey(1, "key-1", "hash-1");
    expect(replay).toEqual({ state: "replay", status: 402, body });
  });

  it("does not reclaim expired in-flight keys and requests reconciliation", async () => {
    mockDbPool((sql) => {
      if (sql.includes("SELECT request_hash"))
        return {
          rows: [
            {
              request_hash: "hash-1",
              response_status: null,
              response_body: null,
              lease_until: new Date(Date.now() - 1000),
              order_id: "order-1",
            },
          ],
        };
      return { rows: [] };
    });
    expect(await reserveMcpIdempotencyKey(1, "key-1", "hash-1")).toEqual({
      state: "reconciliation_required",
      orderId: "order-1",
    });
  });

  it("hands an expired reservation that never started an order to the retry", async () => {
    // The first attempt died before any order or payment work (order_id is
    // still NULL), so a retry with the same key and body may take it over.
    const { query } = mockDbPool((sql) => {
      if (sql.includes("INSERT INTO mcp_idempotency_requests"))
        return { rows: [] };
      if (sql.includes("SET lease_until"))
        return { rows: [{ lease_until: leaseUntil }] };
      if (sql.includes("SELECT request_hash"))
        return {
          rows: [
            {
              request_hash: "hash-1",
              response_status: null,
              response_body: null,
              lease_until: new Date(Date.now() - 1000),
              order_id: null,
            },
          ],
        };
      return { rows: [] };
    });

    expect(await reserveMcpIdempotencyKey(1, "key-1", "hash-1")).toEqual({
      state: "reserved",
      leaseUntil,
    });
    const takeOver = query.mock.calls.find(([sql]) =>
      String(sql).includes("SET lease_until")
    );
    expect(takeOver?.[0]).toEqual(expect.stringContaining("order_id IS NULL"));
    expect(takeOver?.[0]).toEqual(
      expect.stringContaining("lease_until <= CURRENT_TIMESTAMP")
    );
    expect(takeOver?.[0]).toEqual(
      expect.stringContaining("response_status IS NULL")
    );
    expect(takeOver?.[1]).toEqual(
      expect.arrayContaining([1, "key-1", "hash-1"])
    );
  });

  it("only takes an order id while its own lease is still running", async () => {
    const { query } = mockDbPool(() => ({
      rows: [{ idempotency_key: "key-1" }],
    }));
    await setMcpIdempotencyOrderId(1, "key-1", "hash-1", "order-1", leaseUntil);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("lease_until > CURRENT_TIMESTAMP"),
      ["order-1", 1, "key-1", "hash-1", leaseUntil]
    );
  });

  it("clears expired reservations that never started an order", async () => {
    const { query } = mockDbPool((sql) => {
      if (sql.includes("INSERT INTO mcp_idempotency_requests"))
        return { rows: [{ request_hash: "hash-1" }] };
      return { rows: [] };
    });
    await reserveMcpIdempotencyKey(1, "key-1", "hash-1");
    const cleanup = String(query.mock.calls[0][0]);
    expect(cleanup).toContain("DELETE FROM mcp_idempotency_requests");
    expect(cleanup).toContain("response_status IS NOT NULL");
    expect(cleanup).toMatch(
      /order_id IS NULL\s+AND lease_until <= CURRENT_TIMESTAMP/
    );
  });

  it("checks the handler's original lease on each write", async () => {
    const { query } = mockDbPool(() => ({
      rows: [{ idempotency_key: "key-1" }],
    }));
    await setMcpIdempotencyOrderId(1, "key-1", "hash-1", "order-1", leaseUntil);
    await releaseMcpIdempotencyKey(1, "key-1", "hash-1", leaseUntil);
    await completeMcpIdempotencyKey(1, "key-1", "hash-1", 200, {}, leaseUntil);
    expect(query).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining("lease_until = $5"),
      ["order-1", 1, "key-1", "hash-1", leaseUntil]
    );
    expect(query).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining("lease_until = $4"),
      [1, "key-1", "hash-1", leaseUntil]
    );
    expect(query).toHaveBeenNthCalledWith(
      3,
      expect.stringContaining("lease_until = $7"),
      [200, "{}", 1, "key-1", "hash-1", 24, leaseUntil]
    );
  });
});

describe("createMcpOrder", () => {
  it("passes all 11 fields to the INSERT in the documented parameter order", async () => {
    const row = makeOrderRow();
    const { query } = mockDbPool(() => ({ rows: [row] }));

    const result = await createMcpOrder(
      "order-1",
      10,
      BUYER_PUBKEY,
      SELLER_PUBKEY,
      "prod-1",
      "Handmade Mug",
      2,
      1000,
      "SATS",
      null,
      null
    );

    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO mcp_orders"),
      [
        "order-1",
        10,
        BUYER_PUBKEY,
        SELLER_PUBKEY,
        "prod-1",
        "Handmade Mug",
        2,
        1000,
        "SATS",
        null,
        null,
      ]
    );
    expect(result).toBe(row);
  });

  it("JSON.stringifies shippingAddress when present, passes it through unchanged (null) when absent", async () => {
    const { query } = mockDbPool(() => ({ rows: [makeOrderRow()] }));
    const address = {
      name: "Ada Lovelace",
      address: "123 Main St",
      city: "Metropolis",
      postalCode: "12345",
      stateProvince: "NY",
      country: "USA",
    };

    await createMcpOrder(
      "order-1",
      null,
      BUYER_PUBKEY,
      SELLER_PUBKEY,
      "prod-1",
      null,
      1,
      500,
      "SATS",
      address,
      "payment-ref-1"
    );

    const [, params] = query.mock.calls[0]!;
    expect((params as unknown[])[9]).toBe(JSON.stringify(address));
    expect((params as unknown[])[10]).toBe("payment-ref-1");

    await createMcpOrder(
      "order-2",
      null,
      BUYER_PUBKEY,
      SELLER_PUBKEY,
      "prod-1",
      null,
      1,
      500,
      "SATS",
      null,
      null
    );
    const [, secondParams] = query.mock.calls[1]!;
    expect((secondParams as unknown[])[9]).toBeNull();
  });

  it("releases the client even if the query throws", async () => {
    const release = jest.fn();
    const query = jest.fn().mockRejectedValue(new Error("db down"));
    const connect = jest.fn().mockResolvedValue({ query, release });
    jest.mocked(getDbPool).mockReturnValue({ connect } as any);

    await expect(
      createMcpOrder(
        "order-1",
        null,
        BUYER_PUBKEY,
        SELLER_PUBKEY,
        "prod-1",
        null,
        1,
        500,
        "SATS",
        null,
        null
      )
    ).rejects.toThrow("db down");
    expect(release).toHaveBeenCalledTimes(1);
  });
});

describe("getMcpOrder", () => {
  it("returns null when no row matches", async () => {
    mockDbPool(() => ({ rows: [] }));
    expect(await getMcpOrder("missing-order")).toBeNull();
  });

  it("returns the row when found, querying by order_id", async () => {
    const row = makeOrderRow();
    const { query } = mockDbPool(() => ({ rows: [row] }));

    const result = await getMcpOrder("order-1");

    expect(result).toBe(row);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("SELECT * FROM mcp_orders WHERE order_id = $1"),
      ["order-1"]
    );
  });
});

describe("listMcpOrders", () => {
  it("scopes the query to buyer_pubkey with default limit/offset", async () => {
    const { query } = mockDbPool(() => ({ rows: [makeOrderRow()] }));

    await listMcpOrders(BUYER_PUBKEY);

    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("WHERE buyer_pubkey = $1"),
      [BUYER_PUBKEY, 50, 0]
    );
  });

  it("applies a custom limit/offset when provided", async () => {
    const { query } = mockDbPool(() => ({ rows: [] }));

    await listMcpOrders(BUYER_PUBKEY, 10, 20);

    expect(query).toHaveBeenCalledWith(expect.any(String), [
      BUYER_PUBKEY,
      10,
      20,
    ]);
  });

  it.each([
    ["negative", -1],
    ["zero", 0],
    ["fractional", 2.5],
    ["NaN", NaN],
    ["unsafe integer", 1e300],
  ])("falls back to the default limit for a %s limit", async (_, limit) => {
    const { query } = mockDbPool(() => ({ rows: [] }));

    await listMcpOrders(BUYER_PUBKEY, limit, 0);

    expect(query).toHaveBeenCalledWith(expect.any(String), [
      BUYER_PUBKEY,
      50,
      0,
    ]);
  });

  it("caps the limit at 100", async () => {
    const { query } = mockDbPool(() => ({ rows: [] }));

    await listMcpOrders(BUYER_PUBKEY, 1_000_000, 0);

    expect(query).toHaveBeenCalledWith(expect.any(String), [
      BUYER_PUBKEY,
      100,
      0,
    ]);
  });

  it.each([
    ["negative", -1],
    ["fractional", 1.5],
    ["NaN", NaN],
  ])("falls back to offset 0 for a %s offset", async (_, offset) => {
    const { query } = mockDbPool(() => ({ rows: [] }));

    await listMcpOrders(BUYER_PUBKEY, 10, offset);

    expect(query).toHaveBeenCalledWith(expect.any(String), [
      BUYER_PUBKEY,
      10,
      0,
    ]);
  });
});

describe("listMcpOrdersAsSeller", () => {
  it("scopes the query to seller_pubkey, not buyer_pubkey", async () => {
    const { query } = mockDbPool(() => ({ rows: [] }));

    await listMcpOrdersAsSeller(SELLER_PUBKEY);

    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("WHERE seller_pubkey = $1"),
      [SELLER_PUBKEY, 50, 0]
    );
  });

  it("normalizes invalid pagination and caps the limit", async () => {
    const { query } = mockDbPool(() => ({ rows: [] }));

    await listMcpOrdersAsSeller(SELLER_PUBKEY, -1, -1);
    await listMcpOrdersAsSeller(SELLER_PUBKEY, 1_000_000, 20);

    expect(query).toHaveBeenNthCalledWith(1, expect.any(String), [
      SELLER_PUBKEY,
      50,
      0,
    ]);
    expect(query).toHaveBeenNthCalledWith(2, expect.any(String), [
      SELLER_PUBKEY,
      100,
      20,
    ]);
  });

  it("applies the status filter before the limit", async () => {
    const { query } = mockDbPool(() => ({ rows: [] }));

    await listMcpOrdersAsSeller(SELLER_PUBKEY, 10, 20, "pending");

    expect(query).toHaveBeenCalledWith(
      expect.stringMatching(
        /WHERE seller_pubkey = \$1 AND order_status = \$4 .*LIMIT \$2 OFFSET \$3/
      ),
      [SELLER_PUBKEY, 10, 20, "pending"]
    );
  });
});

describe("updateMcpOrderPayment", () => {
  it("updates payment_ref/payment_status and returns the updated row", async () => {
    const row = makeOrderRow({ payment_ref: "ref-1", payment_status: "paid" });
    const { query } = mockDbPool(() => ({ rows: [row] }));

    const result = await updateMcpOrderPayment("order-1", "ref-1", "paid");

    expect(result).toBe(row);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("SET payment_ref = $1, payment_status = $2"),
      ["ref-1", "paid", "order-1"]
    );
  });

  it("returns null when orderId doesn't match any row", async () => {
    mockDbPool(() => ({ rows: [] }));
    expect(
      await updateMcpOrderPayment("missing-order", "ref-1", "paid")
    ).toBeNull();
  });
});

describe("updateMcpOrderStatus", () => {
  it("returns null when the order doesn't exist, without attempting an UPDATE", async () => {
    const { query } = mockDbPool(() => ({ rows: [] }));

    const result = await updateMcpOrderStatus(
      "missing-order",
      "shipped",
      SELLER_PUBKEY
    );

    expect(result).toBeNull();
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("returns null when the actor's status transition isn't authorized (buyer trying a seller-only status)", async () => {
    const order = makeOrderRow();
    const { query } = mockDbPool((sql) =>
      sql.trim().startsWith("SELECT") ? { rows: [order] } : { rows: [] }
    );

    // "shipped" is seller-managed only; the buyer cannot set it.
    const result = await updateMcpOrderStatus(
      "order-1",
      "shipped",
      BUYER_PUBKEY
    );

    expect(result).toBeNull();
    expect(query).toHaveBeenCalledTimes(1); // only the getMcpOrder SELECT — no UPDATE issued
  });

  it("returns null when the actor is neither the order's buyer nor seller", async () => {
    const order = makeOrderRow();
    const { query } = mockDbPool((sql) =>
      sql.trim().startsWith("SELECT") ? { rows: [order] } : { rows: [] }
    );

    const result = await updateMcpOrderStatus(
      "order-1",
      "shipped",
      "stranger-pubkey"
    );

    expect(result).toBeNull();
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("scopes the UPDATE to seller_pubkey when the actor is the seller", async () => {
    const order = makeOrderRow();
    const updatedRow = { ...order, order_status: "shipped" };
    const { query } = mockDbPool((sql) =>
      sql.trim().startsWith("SELECT")
        ? { rows: [order] }
        : { rows: [updatedRow] }
    );

    const result = await updateMcpOrderStatus(
      "order-1",
      "shipped",
      SELLER_PUBKEY
    );

    expect(result).toBe(updatedRow);
    const [updateSql, updateParams] = query.mock.calls[1]!;
    expect(updateSql).toContain("AND seller_pubkey = $3");
    expect(updateParams).toEqual(["shipped", "order-1", SELLER_PUBKEY]);
  });

  it("scopes the UPDATE to buyer_pubkey when the actor is the buyer", async () => {
    const order = makeOrderRow();
    const updatedRow = { ...order, order_status: "cancelled" };
    const { query } = mockDbPool((sql) =>
      sql.trim().startsWith("SELECT")
        ? { rows: [order] }
        : { rows: [updatedRow] }
    );

    const result = await updateMcpOrderStatus(
      "order-1",
      "cancelled",
      BUYER_PUBKEY
    );

    expect(result).toBe(updatedRow);
    const [updateSql, updateParams] = query.mock.calls[1]!;
    expect(updateSql).toContain("AND buyer_pubkey = $3");
    expect(updateParams).toEqual(["cancelled", "order-1", BUYER_PUBKEY]);
  });

  it("returns null when the authorized UPDATE still matches no row", async () => {
    const order = makeOrderRow();
    mockDbPool((sql) =>
      sql.trim().startsWith("SELECT") ? { rows: [order] } : { rows: [] }
    );

    const result = await updateMcpOrderStatus(
      "order-1",
      "shipped",
      SELLER_PUBKEY
    );

    expect(result).toBeNull();
  });
});

describe("updateMcpOrderAddress", () => {
  it("stringifies the new address and scopes the UPDATE to buyer_pubkey", async () => {
    const address = {
      name: "Ada Lovelace",
      address: "123 Main St",
      city: "Metropolis",
      postalCode: "12345",
      stateProvince: "NY",
      country: "USA",
    };
    const updatedRow = makeOrderRow({ shipping_address: address });
    const { query } = mockDbPool(() => ({ rows: [updatedRow] }));

    const result = await updateMcpOrderAddress(
      "order-1",
      BUYER_PUBKEY,
      address
    );

    expect(result).toBe(updatedRow);
    expect(query).toHaveBeenCalledWith(
      expect.stringMatching(
        /WHERE order_id = \$2[\s\S]*AND buyer_pubkey = \$3[\s\S]*AND order_status = ANY\(\$4\)/
      ),
      [
        JSON.stringify(address),
        "order-1",
        BUYER_PUBKEY,
        ["pending", "confirmed"],
      ]
    );
  });

  it("allows address edits only for pending and confirmed orders", () => {
    expect(isMcpOrderAddressEditable("pending")).toBe(true);
    expect(isMcpOrderAddressEditable("confirmed")).toBe(true);
    expect(isMcpOrderAddressEditable("shipped")).toBe(false);
    expect(isMcpOrderAddressEditable("delivered")).toBe(false);
    expect(isMcpOrderAddressEditable("cancelled")).toBe(false);
  });

  it("returns null when the order/buyer combination doesn't match (e.g. a seller cannot rewrite the buyer's address)", async () => {
    mockDbPool(() => ({ rows: [] }));

    const result = await updateMcpOrderAddress("order-1", SELLER_PUBKEY, {
      name: "x",
      address: "y",
      city: "z",
      postalCode: "0",
      stateProvince: "s",
      country: "c",
    });

    expect(result).toBeNull();
  });
});

describe("formatOrderForResponse", () => {
  it("coerces amount_total from a Postgres numeric string to a JS number", () => {
    const order = makeOrderRow({ amount_total: "1000.5" as unknown as number });

    const result = formatOrderForResponse(order);

    expect(result.amountTotal).toBe(1000.5);
    expect(typeof result.amountTotal).toBe("number");
  });

  it("maps every field through to its response shape unchanged aside from amountTotal's coercion", () => {
    const address = { city: "Metropolis" };
    const order = makeOrderRow({
      order_id: "order-1",
      product_id: "prod-1",
      product_title: "Handmade Mug",
      quantity: 2,
      currency: "SATS",
      shipping_address: address,
      payment_status: "paid",
      order_status: "shipped",
      payment_ref: "ref-1",
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-02T00:00:00.000Z",
    });

    expect(formatOrderForResponse(order)).toEqual({
      orderId: "order-1",
      buyerPubkey: BUYER_PUBKEY,
      sellerPubkey: SELLER_PUBKEY,
      productId: "prod-1",
      productTitle: "Handmade Mug",
      quantity: 2,
      amountTotal: order.amount_total,
      currency: "SATS",
      shippingAddress: address,
      paymentStatus: "paid",
      orderStatus: "shipped",
      paymentRef: "ref-1",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-02T00:00:00.000Z",
    });
  });
});
