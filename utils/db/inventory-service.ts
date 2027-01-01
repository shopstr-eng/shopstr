import type { PoolClient } from "pg";
import {
  DatabaseUnavailableError,
  getInitializedDbPool,
} from "@/utils/db/db-service";
import type { ProductData } from "@/utils/parsers/product-parser-functions";
import {
  getAvailableStock,
  getStockUnits,
  PricingValidationError,
} from "@/utils/payments/listing-pricing";

export type InventorySourceType = "mint_quote" | "hodl" | "mcp_order";

export type InventoryItemInput = {
  listingAddress: string;
  variantKey: string;
  publishedStock: number | undefined;
  eventCreatedAt: number;
  requestedUnits: number;
  title?: string;
};

export type ReserveInventoryArgs = {
  sourceType: InventorySourceType;
  sourceId: string;
  items: InventoryItemInput[];
  ttlSeconds: number;
  client?: PoolClient;
};

export function getListingIdentity(
  product: Pick<ProductData, "id" | "pubkey" | "d">
): string {
  return product.d
    ? `30402:${product.pubkey}:${product.d}`
    : `event:${product.id}`;
}

export function getInventoryVariantKey(selectedSize?: string): string {
  return selectedSize ? `size:${selectedSize}` : "";
}

export function buildInventoryItemFromProduct(
  product: Pick<
    ProductData,
    | "id"
    | "pubkey"
    | "d"
    | "title"
    | "stock"
    | "quantity"
    | "sizeQuantities"
    | "createdAt"
  >,
  quantity: number,
  selectedSize?: string,
  selectedBulkOption?: number
): InventoryItemInput {
  return {
    listingAddress: getListingIdentity(product),
    variantKey: getInventoryVariantKey(selectedSize),
    publishedStock: getAvailableStock(product, selectedSize),
    eventCreatedAt: product.createdAt ?? 0,
    requestedUnits: getStockUnits(quantity, selectedBulkOption),
    title: product.title,
  };
}

function getPoolIfAvailable(): (() => Promise<import("pg").Pool>) | null {
  // In unit tests that partially mock `@/utils/db/db-service`,
  // `getInitializedDbPool` may be omitted (undefined). In production and
  // integration tests it is always a function, and any connection/query
  // error fails closed as DatabaseUnavailableError.
  return typeof getInitializedDbPool === "function"
    ? getInitializedDbPool
    : null;
}

function insufficientStockError(
  item: InventoryItemInput
): PricingValidationError {
  if (item.title) {
    return new PricingValidationError(`Insufficient stock for "${item.title}"`);
  }
  return new PricingValidationError("Insufficient stock");
}

function sortItemsDeterministically(
  items: InventoryItemInput[]
): InventoryItemInput[] {
  return [...items].sort((a, b) => {
    const addrCmp = a.listingAddress.localeCompare(b.listingAddress);
    if (addrCmp !== 0) return addrCmp;
    return a.variantKey.localeCompare(b.variantKey);
  });
}

/**
 * Read-only availability check (used for `priceOnly` previews and quotes).
 * Never mutates inventory_reservations or listing_inventory_state.
 */
export async function assertInventoryAvailable(
  items: InventoryItemInput[],
  externalClient?: PoolClient
): Promise<void> {
  const limitedItems = items.filter(
    (item) => item.publishedStock !== undefined
  );
  if (limitedItems.length === 0) return;

  for (const item of limitedItems) {
    if (item.publishedStock! < item.requestedUnits) {
      throw insufficientStockError(item);
    }
  }

  let client = externalClient;
  let ownsClient = false;

  if (!client) {
    const getPool = getPoolIfAvailable();
    if (!getPool) return;
    try {
      const pool = await getPool();
      client = await pool.connect();
      ownsClient = true;
    } catch (error) {
      console.error("Failed to connect to DB for inventory check:", error);
      throw new DatabaseUnavailableError(
        "Failed to check inventory availability"
      );
    }
  }

  try {
    for (const item of limitedItems) {
      const publishedStock = item.publishedStock!;
      const stateRes = await client.query<{
        last_published_stock: number | null;
        last_event_created_at: string;
        consumed_baseline: number;
      }>(
        `SELECT last_published_stock, last_event_created_at, consumed_baseline
         FROM listing_inventory_state
         WHERE listing_address = $1 AND variant_key = $2`,
        [item.listingAddress, item.variantKey]
      );

      const countsRes = await client.query<{
        total_consumed: string;
        active_reserved: string;
      }>(
        `SELECT
           COALESCE(SUM(quantity) FILTER (WHERE status = 'consumed'), 0) AS total_consumed,
           COALESCE(SUM(quantity) FILTER (WHERE status = 'reserved' AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP)), 0) AS active_reserved
         FROM inventory_reservations
         WHERE listing_address = $1 AND variant_key = $2`,
        [item.listingAddress, item.variantKey]
      );

      const totalConsumed = Number(countsRes.rows[0]?.total_consumed ?? 0);
      const activeReserved = Number(countsRes.rows[0]?.active_reserved ?? 0);

      let consumedBaseline = 0;
      const stateRow = stateRes.rows[0];
      if (stateRow) {
        consumedBaseline = Number(stateRow.consumed_baseline ?? 0);
        const lastEventCreatedAt = Number(stateRow.last_event_created_at ?? 0);
        const lastPublishedStock =
          stateRow.last_published_stock === null
            ? null
            : Number(stateRow.last_published_stock);

        if (
          item.eventCreatedAt > lastEventCreatedAt &&
          lastPublishedStock === 0 &&
          publishedStock > 0
        ) {
          consumedBaseline = totalConsumed;
        }
      }

      const effectiveConsumed = Math.max(0, totalConsumed - consumedBaseline);
      const remaining = Math.max(
        0,
        publishedStock - effectiveConsumed - activeReserved
      );

      if (item.requestedUnits > remaining) {
        throw insufficientStockError(item);
      }
    }
  } catch (error) {
    if (
      error instanceof PricingValidationError ||
      error instanceof DatabaseUnavailableError
    ) {
      throw error;
    }
    console.error("Failed to check inventory availability:", error);
    throw new DatabaseUnavailableError(
      "Failed to check inventory availability"
    );
  } finally {
    if (ownsClient && client) {
      client.release();
    }
  }
}

/**
 * Atomically validates remaining stock (accounting for consumed + active
 * non-expired reservations) and inserts `reserved` rows inside a transaction
 * using per-(listing, variant) advisory locks in deterministic order.
 */
export async function reserveInventory({
  sourceType,
  sourceId,
  items,
  ttlSeconds,
  client: externalClient,
}: ReserveInventoryArgs): Promise<{ reserved: boolean }> {
  const limitedItems = sortItemsDeterministically(
    items.filter((item) => item.publishedStock !== undefined)
  );
  if (limitedItems.length === 0) {
    return { reserved: false };
  }

  for (const item of limitedItems) {
    if (item.publishedStock! < item.requestedUnits) {
      throw insufficientStockError(item);
    }
  }

  let client = externalClient;
  let ownsTransaction = false;

  if (!client) {
    const getPool = getPoolIfAvailable();
    if (!getPool) {
      return { reserved: false };
    }
    try {
      const pool = await getPool();
      client = await pool.connect();
      ownsTransaction = true;
    } catch (error) {
      console.error(
        "Failed to connect to DB for inventory reservation:",
        error
      );
      throw new DatabaseUnavailableError("Failed to reserve inventory");
    }
  }

  try {
    if (ownsTransaction) {
      await client.query("BEGIN");
    }

    for (const item of limitedItems) {
      const publishedStock = item.publishedStock!;
      const lockKey = `${item.listingAddress}|${item.variantKey}`;
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1), 30402)`, [
        lockKey,
      ]);

      // Expire stale reservations for this listing+variant first.
      await client.query(
        `UPDATE inventory_reservations
         SET status = 'expired',
             released_at = COALESCE(released_at, CURRENT_TIMESTAMP),
             updated_at = CURRENT_TIMESTAMP
         WHERE listing_address = $1
           AND variant_key = $2
           AND status = 'reserved'
           AND expires_at IS NOT NULL
           AND expires_at <= CURRENT_TIMESTAMP`,
        [item.listingAddress, item.variantKey]
      );

      // Idempotency: if this exact source already holds an active or consumed
      // reservation for this listing+variant with the same quantity, skip.
      const existingRes = await client.query<{
        status: string;
        quantity: number;
      }>(
        `SELECT status, quantity
         FROM inventory_reservations
         WHERE source_type = $1
           AND source_id = $2
           AND listing_address = $3
           AND variant_key = $4`,
        [sourceType, sourceId, item.listingAddress, item.variantKey]
      );
      const existing = existingRes.rows[0];
      if (
        existing &&
        (existing.status === "reserved" || existing.status === "consumed") &&
        Number(existing.quantity) === item.requestedUnits
      ) {
        continue;
      }

      const countsRes = await client.query<{
        total_consumed: string;
        active_reserved: string;
      }>(
        `SELECT
           COALESCE(SUM(quantity) FILTER (WHERE status = 'consumed'), 0) AS total_consumed,
           COALESCE(SUM(quantity) FILTER (WHERE status = 'reserved' AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP)), 0) AS active_reserved
         FROM inventory_reservations
         WHERE listing_address = $1 AND variant_key = $2`,
        [item.listingAddress, item.variantKey]
      );

      const totalConsumed = Number(countsRes.rows[0]?.total_consumed ?? 0);
      const activeReserved = Number(countsRes.rows[0]?.active_reserved ?? 0);

      const stateRes = await client.query<{
        last_published_stock: number | null;
        last_event_created_at: string;
        consumed_baseline: number;
      }>(
        `SELECT last_published_stock, last_event_created_at, consumed_baseline
         FROM listing_inventory_state
         WHERE listing_address = $1 AND variant_key = $2
         FOR UPDATE`,
        [item.listingAddress, item.variantKey]
      );

      let consumedBaseline = 0;
      const stateRow = stateRes.rows[0];
      if (!stateRow) {
        await client.query(
          `INSERT INTO listing_inventory_state (
             listing_address,
             variant_key,
             last_published_stock,
             last_event_created_at,
             consumed_baseline
           ) VALUES ($1, $2, $3, $4, 0)
           ON CONFLICT (listing_address, variant_key) DO NOTHING`,
          [
            item.listingAddress,
            item.variantKey,
            publishedStock,
            item.eventCreatedAt,
          ]
        );
      } else {
        consumedBaseline = Number(stateRow.consumed_baseline ?? 0);
        const lastEventCreatedAt = Number(stateRow.last_event_created_at ?? 0);
        const lastPublishedStock =
          stateRow.last_published_stock === null
            ? null
            : Number(stateRow.last_published_stock);

        if (item.eventCreatedAt > lastEventCreatedAt) {
          if (lastPublishedStock === 0 && publishedStock > 0) {
            consumedBaseline = totalConsumed;
          }
          await client.query(
            `UPDATE listing_inventory_state
             SET last_published_stock = $3,
                 last_event_created_at = $4,
                 consumed_baseline = $5,
                 updated_at = CURRENT_TIMESTAMP
             WHERE listing_address = $1 AND variant_key = $2`,
            [
              item.listingAddress,
              item.variantKey,
              publishedStock,
              item.eventCreatedAt,
              consumedBaseline,
            ]
          );
        }
      }

      const effectiveConsumed = Math.max(0, totalConsumed - consumedBaseline);
      const remaining = Math.max(
        0,
        publishedStock - effectiveConsumed - activeReserved
      );

      if (item.requestedUnits > remaining) {
        throw insufficientStockError(item);
      }

      await client.query(
        `INSERT INTO inventory_reservations (
           listing_address,
           variant_key,
           source_type,
           source_id,
           quantity,
           status,
           expires_at
         )
         VALUES ($1, $2, $3, $4, $5, 'reserved', CURRENT_TIMESTAMP + make_interval(secs => $6))
         ON CONFLICT (source_type, source_id, listing_address, variant_key) DO NOTHING`,
        [
          item.listingAddress,
          item.variantKey,
          sourceType,
          sourceId,
          item.requestedUnits,
          ttlSeconds,
        ]
      );
    }

    if (ownsTransaction) {
      await client.query("COMMIT");
    }
    return { reserved: true };
  } catch (error) {
    if (ownsTransaction) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // Ignore rollback error, preserve original error.
      }
    }
    if (
      error instanceof PricingValidationError ||
      error instanceof DatabaseUnavailableError
    ) {
      throw error;
    }
    console.error("Failed to reserve inventory:", error);
    throw new DatabaseUnavailableError("Failed to reserve inventory");
  } finally {
    if (ownsTransaction && client) {
      client.release();
    }
  }
}

export async function rebindInventoryReservationSource(
  sourceType: InventorySourceType,
  tempSourceId: string,
  realSourceId: string,
  externalClient?: PoolClient
): Promise<void> {
  let client = externalClient;
  let ownsClient = false;

  if (!client) {
    const getPool = getPoolIfAvailable();
    if (!getPool) return;
    const pool = await getPool();
    client = await pool.connect();
    ownsClient = true;
  }

  try {
    await client.query(
      `UPDATE inventory_reservations
       SET source_id = $3,
           updated_at = CURRENT_TIMESTAMP
       WHERE source_type = $1
         AND source_id = $2`,
      [sourceType, tempSourceId, realSourceId]
    );
  } finally {
    if (ownsClient && client) {
      client.release();
    }
  }
}

/**
 * Marks a reservation as consumed after authoritative payment confirmation.
 * Idempotent: calling multiple times for the same source never double-counts.
 */
export async function consumeInventoryReservation(
  sourceType: InventorySourceType,
  sourceId: string,
  externalClient?: PoolClient
): Promise<number> {
  let client = externalClient;
  let ownsClient = false;

  if (!client) {
    const getPool = getPoolIfAvailable();
    if (!getPool) return 0;
    const pool = await getPool();
    client = await pool.connect();
    ownsClient = true;
  }

  try {
    const result = await client.query(
      `UPDATE inventory_reservations
       SET status = 'consumed',
           consumed_at = COALESCE(consumed_at, CURRENT_TIMESTAMP),
           expires_at = NULL,
           updated_at = CURRENT_TIMESTAMP
       WHERE source_type = $1
         AND source_id = $2
         AND status IN ('reserved', 'consumed', 'expired')`,
      [sourceType, sourceId]
    );
    return result.rowCount ?? 0;
  } finally {
    if (ownsClient && client) {
      client.release();
    }
  }
}

/**
 * Releases an active (unpaid) reservation. Never releases an already-consumed
 * reservation.
 */
export async function releaseInventoryReservation(
  sourceType: InventorySourceType,
  sourceId: string,
  externalClient?: PoolClient
): Promise<number> {
  let client = externalClient;
  let ownsClient = false;

  if (!client) {
    const getPool = getPoolIfAvailable();
    if (!getPool) return 0;
    const pool = await getPool();
    client = await pool.connect();
    ownsClient = true;
  }

  try {
    const result = await client.query(
      `UPDATE inventory_reservations
       SET status = 'released',
           released_at = COALESCE(released_at, CURRENT_TIMESTAMP),
           updated_at = CURRENT_TIMESTAMP
       WHERE source_type = $1
         AND source_id = $2
         AND status = 'reserved'`,
      [sourceType, sourceId]
    );
    return result.rowCount ?? 0;
  } finally {
    if (ownsClient && client) {
      client.release();
    }
  }
}
