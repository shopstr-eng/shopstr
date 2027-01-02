import { getDbPool } from "@/utils/db/db-service";
import {
  decryptMcpSecret,
  encryptMcpSecret,
} from "@/utils/mcp/secret-encryption";
import { canActorUpdateMcpOrderStatus } from "./order-status-auth";

export interface McpIdempotencyRecord {
  request_hash: string;
  response_status: number | null;
  response_body: unknown;
  lease_until: Date | string;
  order_id: string | null;
}

export type McpIdempotencyReservation =
  | { state: "reserved"; leaseUntil: string }
  | { state: "replay"; status: number; body: unknown }
  | { state: "in_progress" }
  | { state: "reconciliation_required"; orderId: string | null }
  | { state: "payload_mismatch" };

const MCP_IDEMPOTENCY_TTL_HOURS = 24;
const MCP_IDEMPOTENCY_LEASE_MINUTES = 15;
const ENCRYPTED_RESPONSE_SECRET = "__mcpEncryptedSecretV1";
const SENSITIVE_RESPONSE_FIELDS = new Set(["changeToken", "refundToken"]);

function encryptSensitiveResponseValues(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(encryptSensitiveResponseValues);
  if (!value || typeof value !== "object") return value;

  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([key, entry]) => {
      if (SENSITIVE_RESPONSE_FIELDS.has(key) && typeof entry === "string") {
        return [key, { [ENCRYPTED_RESPONSE_SECRET]: encryptMcpSecret(entry) }];
      }
      return [key, encryptSensitiveResponseValues(entry)];
    })
  );
}

function decryptSensitiveResponseValues(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(decryptSensitiveResponseValues);
  if (!value || typeof value !== "object") return value;

  const record = value as Record<string, unknown>;
  if (
    Object.keys(record).length === 1 &&
    typeof record[ENCRYPTED_RESPONSE_SECRET] === "string"
  ) {
    return decryptMcpSecret(record[ENCRYPTED_RESPONSE_SECRET] as string);
  }

  return Object.fromEntries(
    Object.entries(record).map(([key, entry]) => [
      key,
      decryptSensitiveResponseValues(entry),
    ])
  );
}

/** Reserve a key, or return the result already stored for a completed request. */
export async function reserveMcpIdempotencyKey(
  apiKeyId: number,
  idempotencyKey: string,
  requestHash: string
): Promise<McpIdempotencyReservation> {
  const pool = getDbPool();
  let client;
  try {
    client = await pool.connect();
    // Expired rows go, except a pending one that may have started an order:
    // that one stays until it is reconciled.
    await client.query(
      `DELETE FROM mcp_idempotency_requests
       WHERE expires_at <= CURRENT_TIMESTAMP
         AND (response_status IS NOT NULL
           OR (order_id IS NULL
             AND lease_until <= CURRENT_TIMESTAMP))`
    );

    // Keep the exact PostgreSQL timestamp. Converting it to a JS Date would
    // drop microseconds and break the ownership check on subsequent writes.
    const inserted = await client.query(
      `INSERT INTO mcp_idempotency_requests
         (api_key_id, idempotency_key, request_hash, expires_at, lease_until)
       VALUES ($1, $2, $3,
         CURRENT_TIMESTAMP + ($4 * INTERVAL '1 hour'),
         CURRENT_TIMESTAMP + ($5 * INTERVAL '1 minute'))
       ON CONFLICT (api_key_id, idempotency_key) DO NOTHING
       RETURNING lease_until::text AS lease_until`,
      [
        apiKeyId,
        idempotencyKey,
        requestHash,
        MCP_IDEMPOTENCY_TTL_HOURS,
        MCP_IDEMPOTENCY_LEASE_MINUTES,
      ]
    );

    if (inserted.rows.length > 0) {
      return { state: "reserved", leaseUntil: inserted.rows[0].lease_until };
    }

    // An earlier attempt with this key and body ran out of lease before it
    // tagged an order id, so no order, invoice or token swap ever started
    // (the handler tags the id before each one). Take the reservation over
    // instead of blocking every retry for reconciliation. The conditional
    // UPDATE lets only one concurrent retry win.
    const reclaimed = await client.query(
      `UPDATE mcp_idempotency_requests
       SET lease_until = CURRENT_TIMESTAMP + ($4 * INTERVAL '1 minute'),
           expires_at = CURRENT_TIMESTAMP + ($5 * INTERVAL '1 hour')
       WHERE api_key_id = $1 AND idempotency_key = $2 AND request_hash = $3
         AND response_status IS NULL AND order_id IS NULL
         AND lease_until <= CURRENT_TIMESTAMP
       RETURNING lease_until::text AS lease_until`,
      [
        apiKeyId,
        idempotencyKey,
        requestHash,
        MCP_IDEMPOTENCY_LEASE_MINUTES,
        MCP_IDEMPOTENCY_TTL_HOURS,
      ]
    );
    if (reclaimed.rows.length > 0) {
      return { state: "reserved", leaseUntil: reclaimed.rows[0].lease_until };
    }

    const existing = await client.query(
      `SELECT request_hash, response_status, response_body, lease_until, order_id
       FROM mcp_idempotency_requests
       WHERE api_key_id = $1 AND idempotency_key = $2`,
      [apiKeyId, idempotencyKey]
    );
    const record = existing.rows[0] as McpIdempotencyRecord | undefined;
    if (!record) {
      throw new Error("Idempotency reservation disappeared before it was read");
    }
    if (record.request_hash !== requestHash) {
      return { state: "payload_mismatch" };
    }
    if (record.response_status !== null) {
      return {
        state: "replay",
        status: record.response_status,
        body: decryptSensitiveResponseValues(record.response_body),
      };
    }
    if (new Date(record.lease_until).getTime() <= Date.now()) {
      return {
        state: "reconciliation_required",
        orderId: record.order_id,
      };
    }
    return { state: "in_progress" };
  } finally {
    if (client) client.release();
  }
}

export async function setMcpIdempotencyOrderId(
  apiKeyId: number,
  idempotencyKey: string,
  requestHash: string,
  orderId: string,
  leaseUntil: string
): Promise<void> {
  const pool = getDbPool();
  let client;
  try {
    client = await pool.connect();
    const result = await client.query(
      `UPDATE mcp_idempotency_requests
       SET order_id = $1
       WHERE api_key_id = $2 AND idempotency_key = $3
         AND request_hash = $4 AND response_status IS NULL
         AND lease_until = $5 AND lease_until > CURRENT_TIMESTAMP
         AND order_id IS NULL
       RETURNING idempotency_key`,
      [orderId, apiKeyId, idempotencyKey, requestHash, leaseUntil]
    );
    if (result.rows.length === 0) {
      throw new Error("Idempotency request was not reserved");
    }
  } finally {
    if (client) client.release();
  }
}

/** Release only a reservation whose handler confirms no order/payment side effect began. */
export async function releaseMcpIdempotencyKey(
  apiKeyId: number,
  idempotencyKey: string,
  requestHash: string,
  leaseUntil: string
): Promise<void> {
  const pool = getDbPool();
  let client;
  try {
    client = await pool.connect();
    await client.query(
      `DELETE FROM mcp_idempotency_requests
       WHERE api_key_id = $1 AND idempotency_key = $2
         AND request_hash = $3 AND response_status IS NULL
         AND lease_until = $4 AND order_id IS NULL`,
      [apiKeyId, idempotencyKey, requestHash, leaseUntil]
    );
  } finally {
    if (client) client.release();
  }
}

export async function completeMcpIdempotencyKey(
  apiKeyId: number,
  idempotencyKey: string,
  requestHash: string,
  responseStatus: number,
  responseBody: unknown,
  leaseUntil: string
): Promise<void> {
  const pool = getDbPool();
  let client;
  try {
    client = await pool.connect();
    const result = await client.query(
      `UPDATE mcp_idempotency_requests
       SET response_status = $1, response_body = $2,
           expires_at = CURRENT_TIMESTAMP + ($6 * INTERVAL '1 hour'),
           lease_until = CURRENT_TIMESTAMP
       WHERE api_key_id = $3 AND idempotency_key = $4 AND request_hash = $5
         AND response_status IS NULL AND lease_until = $7
       RETURNING idempotency_key`,
      [
        responseStatus,
        JSON.stringify(encryptSensitiveResponseValues(responseBody)),
        apiKeyId,
        idempotencyKey,
        requestHash,
        MCP_IDEMPOTENCY_TTL_HOURS,
        leaseUntil,
      ]
    );
    if (result.rows.length === 0) {
      throw new Error("Idempotency request was not reserved or has expired");
    }
  } finally {
    if (client) client.release();
  }
}

export interface CreateOrderInput {
  productId: string;
  quantity: number;
  shippingAddress?: {
    name: string;
    address: string;
    unit?: string;
    city: string;
    postalCode: string;
    stateProvince: string;
    country: string;
  };
}

export interface McpOrder {
  id: number;
  order_id: string;
  api_key_id: number | null;
  buyer_pubkey: string;
  seller_pubkey: string;
  product_id: string;
  product_title: string | null;
  quantity: number;
  amount_total: number;
  currency: string;
  shipping_address: Record<string, string> | null;
  payment_ref: string | null;
  payment_status: string;
  order_status: string;
  created_at: string;
  updated_at: string;
}

export async function createMcpOrder(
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
): Promise<McpOrder> {
  const pool = getDbPool();
  let client;
  try {
    client = await pool.connect();
    const result = await client.query(
      `INSERT INTO mcp_orders (order_id, api_key_id, buyer_pubkey, seller_pubkey, product_id, product_title, quantity, amount_total, currency, shipping_address, payment_ref)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       RETURNING *`,
      [
        orderId,
        apiKeyId,
        buyerPubkey,
        sellerPubkey,
        productId,
        productTitle,
        quantity,
        amountTotal,
        currency,
        shippingAddress ? JSON.stringify(shippingAddress) : null,
        paymentRef,
      ] as any[]
    );
    return result.rows[0];
  } finally {
    if (client) client.release();
  }
}

export async function getMcpOrder(orderId: string): Promise<McpOrder | null> {
  const pool = getDbPool();
  let client;
  try {
    client = await pool.connect();
    const result = await client.query(
      `SELECT * FROM mcp_orders WHERE order_id = $1`,
      [orderId]
    );
    if (result.rows.length === 0) return null;
    return result.rows[0];
  } finally {
    if (client) client.release();
  }
}

const DEFAULT_ORDER_LIST_LIMIT = 50;
const MAX_ORDER_LIST_LIMIT = 100;

// Postgres rejects negative or fractional LIMIT/OFFSET values, and an
// uncapped limit would return a seller's whole order history (including
// every buyer's shipping address) in one response. Invalid values fall
// back to the defaults instead of surfacing as database errors.
function normalizeOrderListPagination(
  limit: number,
  offset: number
): { limit: number; offset: number } {
  return {
    limit:
      Number.isSafeInteger(limit) && limit > 0
        ? Math.min(limit, MAX_ORDER_LIST_LIMIT)
        : DEFAULT_ORDER_LIST_LIMIT,
    offset: Number.isSafeInteger(offset) && offset >= 0 ? offset : 0,
  };
}

export async function listMcpOrders(
  buyerPubkey: string,
  limit: number = DEFAULT_ORDER_LIST_LIMIT,
  offset: number = 0
): Promise<McpOrder[]> {
  const pagination = normalizeOrderListPagination(limit, offset);
  const pool = getDbPool();
  let client;
  try {
    client = await pool.connect();
    const result = await client.query(
      `SELECT * FROM mcp_orders WHERE buyer_pubkey = $1 ORDER BY created_at DESC LIMIT $2 OFFSET $3`,
      [buyerPubkey, pagination.limit, pagination.offset] as any[]
    );
    return result.rows;
  } finally {
    if (client) client.release();
  }
}

export async function listMcpOrdersAsSeller(
  sellerPubkey: string,
  limit: number = DEFAULT_ORDER_LIST_LIMIT,
  offset: number = 0,
  status?: string
): Promise<McpOrder[]> {
  const pagination = normalizeOrderListPagination(limit, offset);
  const pool = getDbPool();
  let client;
  try {
    client = await pool.connect();
    const params: any[] = [sellerPubkey, pagination.limit, pagination.offset];
    if (status) params.push(status);
    const result = await client.query(
      `SELECT * FROM mcp_orders WHERE seller_pubkey = $1${status ? " AND order_status = $4" : ""} ORDER BY created_at DESC LIMIT $2 OFFSET $3`,
      params
    );
    return result.rows;
  } finally {
    if (client) client.release();
  }
}

export async function updateMcpOrderPayment(
  orderId: string,
  paymentRef: string,
  paymentStatus: string
): Promise<McpOrder | null> {
  const pool = getDbPool();
  let client;
  try {
    client = await pool.connect();
    const result = await client.query(
      `UPDATE mcp_orders SET payment_ref = $1, payment_status = $2, updated_at = CURRENT_TIMESTAMP WHERE order_id = $3 RETURNING *`,
      [paymentRef, paymentStatus, orderId]
    );
    if (result.rows.length === 0) return null;
    return result.rows[0];
  } finally {
    if (client) client.release();
  }
}

export interface McpLightningPayment {
  order_id: string;
  quote_id: string;
  mint_url: string;
  amount_sats: number;
  product_address: string;
  selected_specs: Record<string, any> | null;
  /** The minted payment, kept until the seller has it. */
  seller_token: string | null;
  /** Prepared Cashu outputs persisted before the one-time mint request. */
  mint_outputs: {
    keysetId: string;
    outputs: import("@cashu/cashu-ts").SerializedOutputData[];
  } | null;
  /** Seconds since the mint was claimed, or null if no one claimed it. */
  claim_age_seconds: number | null;
}

export async function saveMcpLightningPayment(payment: {
  orderId: string;
  quoteId: string;
  mintUrl: string;
  amountSats: number;
  productAddress: string;
  selectedSpecs?: Record<string, any>;
}): Promise<void> {
  const pool = getDbPool();
  let client;
  try {
    client = await pool.connect();
    await client.query(
      `INSERT INTO mcp_lightning_payments (order_id, quote_id, mint_url, amount_sats, product_address, selected_specs)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        payment.orderId,
        payment.quoteId,
        payment.mintUrl,
        payment.amountSats,
        payment.productAddress,
        payment.selectedSpecs ? JSON.stringify(payment.selectedSpecs) : null,
      ] as any[]
    );
  } finally {
    if (client) client.release();
  }
}

export async function getMcpLightningPayment(
  orderId: string
): Promise<McpLightningPayment | null> {
  const pool = getDbPool();
  let client;
  try {
    client = await pool.connect();
    const result = await client.query(
      `SELECT *, EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - claimed_at)) AS claim_age_seconds
       FROM mcp_lightning_payments WHERE order_id = $1`,
      [orderId]
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      ...row,
      mint_outputs:
        row.mint_outputs && !row.seller_token
          ? JSON.parse(decryptMcpSecret(row.mint_outputs))
          : null,
      claim_age_seconds:
        row.claim_age_seconds === null ? null : Number(row.claim_age_seconds),
    };
  } finally {
    if (client) client.release();
  }
}

// Only one request may mint a paid quote. The mint cannot be repeated, so the
// claim is taken before minting and only one caller gets true.
export async function claimMcpLightningMint(orderId: string): Promise<boolean> {
  const pool = getDbPool();
  let client;
  try {
    client = await pool.connect();
    const result = await client.query(
      `UPDATE mcp_lightning_payments SET claimed_at = CURRENT_TIMESTAMP
       WHERE order_id = $1 AND claimed_at IS NULL AND seller_token IS NULL
       RETURNING order_id`,
      [orderId]
    );
    return result.rows.length > 0;
  } finally {
    if (client) client.release();
  }
}

export async function releaseMcpLightningClaim(orderId: string): Promise<void> {
  const pool = getDbPool();
  let client;
  try {
    client = await pool.connect();
    await client.query(
      `UPDATE mcp_lightning_payments SET claimed_at = NULL
       WHERE order_id = $1 AND seller_token IS NULL`,
      [orderId]
    );
  } finally {
    if (client) client.release();
  }
}

export async function setMcpLightningToken(
  orderId: string,
  token: string | null
): Promise<void> {
  const pool = getDbPool();
  let client;
  try {
    client = await pool.connect();
    const result = await client.query(
      `UPDATE mcp_lightning_payments
       SET seller_token = $1,
           mint_outputs = CASE WHEN $1::text IS NULL THEN NULL ELSE mint_outputs END
       WHERE order_id = $2 RETURNING order_id`,
      [token, orderId]
    );
    if (result.rows.length !== 1) {
      throw new Error("MCP Lightning payment disappeared before token storage");
    }
  } finally {
    if (client) client.release();
  }
}

export async function saveMcpLightningMintOutputs(
  orderId: string,
  keysetId: string,
  outputs: import("@cashu/cashu-ts").SerializedOutputData[]
): Promise<void> {
  const pool = getDbPool();
  const client = await pool.connect();
  try {
    const result = await client.query(
      `UPDATE mcp_lightning_payments
       SET mint_outputs = $2
       WHERE order_id = $1 AND claimed_at IS NOT NULL AND seller_token IS NULL
       RETURNING order_id`,
      [orderId, encryptMcpSecret(JSON.stringify({ keysetId, outputs }))]
    );
    if (result.rows.length !== 1) {
      throw new Error(
        "MCP Lightning mint claim disappeared before output storage"
      );
    }
  } finally {
    client.release();
  }
}

export async function updateMcpOrderStatus(
  orderId: string,
  orderStatus: string,
  actorPubkey: string
): Promise<McpOrder | null> {
  const order = await getMcpOrder(orderId);
  if (
    !order ||
    !canActorUpdateMcpOrderStatus(order, orderStatus, actorPubkey)
  ) {
    return null;
  }

  const ownerColumn =
    actorPubkey === order.seller_pubkey ? "seller_pubkey" : "buyer_pubkey";

  const pool = getDbPool();
  let client;
  try {
    client = await pool.connect();
    const result = await client.query(
      `UPDATE mcp_orders
       SET order_status = $1, updated_at = CURRENT_TIMESTAMP
       WHERE order_id = $2
         AND ${ownerColumn} = $3
       RETURNING *`,
      [orderStatus, orderId, actorPubkey]
    );
    if (result.rows.length === 0) return null;
    return result.rows[0];
  } finally {
    if (client) client.release();
  }
}

const ADDRESS_EDITABLE_STATUSES = ["pending", "confirmed"] as const;

export function isMcpOrderAddressEditable(orderStatus: string): boolean {
  return (ADDRESS_EDITABLE_STATUSES as readonly string[]).includes(orderStatus);
}

export async function updateMcpOrderAddress(
  orderId: string,
  buyerPubkey: string,
  newAddress: Record<string, string>
): Promise<McpOrder | null> {
  const pool = getDbPool();
  let client;
  try {
    client = await pool.connect();
    const result = await client.query(
      `UPDATE mcp_orders SET shipping_address = $1, updated_at = CURRENT_TIMESTAMP
       WHERE order_id = $2
         AND buyer_pubkey = $3
         AND order_status = ANY($4)
       RETURNING *`,
      [
        JSON.stringify(newAddress),
        orderId,
        buyerPubkey,
        ADDRESS_EDITABLE_STATUSES,
      ] as any[]
    );
    if (result.rows.length === 0) return null;
    return result.rows[0];
  } finally {
    if (client) client.release();
  }
}

export function formatOrderForResponse(order: McpOrder) {
  return {
    orderId: order.order_id,
    buyerPubkey: order.buyer_pubkey,
    sellerPubkey: order.seller_pubkey,
    productId: order.product_id,
    productTitle: order.product_title,
    quantity: order.quantity,
    amountTotal: parseFloat(String(order.amount_total)),
    currency: order.currency,
    shippingAddress: order.shipping_address,
    paymentStatus: order.payment_status,
    orderStatus: order.order_status,
    paymentRef: order.payment_ref,
    createdAt: order.created_at,
    updatedAt: order.updated_at,
  };
}
