import type { HodlOrderDetails } from "../lightning/hodl-order-details";
import { encryptHodlValue, decryptHodlValue } from "../lightning/hodl-storage";
import type { ProfileCacheScope } from "@/utils/nostr/profile-cache";
import { Pool, PoolClient } from "pg";
import { NostrEvent } from "../types/types";
import { selectPreferredReplaceableEvent } from "../nostr/replaceable-events";
import { getConfiguredArbiterNostrPubkey } from "../nostr/arbiter-pubkey";
import { findListingBySlug } from "../url-slugs";
import { normalizeDiscountCode } from "../discount-code";
import { getOrderStatusPriority } from "../orders/order-status-rules";
import {
  PRODUCT_KIND,
  buildProductAddress,
  extractProductDeletionTargets,
  getProductDTag,
  isProductTombstoned,
  type ProductTombstone,
} from "./product-deletions";

let pool: Pool | null = null;
let tablesInitialized = false;
let initializingTables = false;
let initializeTablesPromise: Promise<void> | null = null;

// Queue for serializing cache operations
let cacheQueue: Promise<void> = Promise.resolve();

function shouldAutoInitializeTables(): boolean {
  return (
    process.env.NODE_ENV !== "test" ||
    process.env.SHOPSTR_DB_AUTO_INIT_IN_TESTS === "1"
  );
}

export async function ensureFailedRelayPublishesTable(
  client: PoolClient
): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS failed_relay_publishes (
      event_id TEXT PRIMARY KEY,
      owner_pubkey TEXT,
      event_data TEXT NOT NULL,
      relays TEXT NOT NULL,
      created_at BIGINT NOT NULL,
      retry_count INTEGER DEFAULT 0
    )
  `);

  await client.query(`
    ALTER TABLE failed_relay_publishes
    ADD COLUMN IF NOT EXISTS event_data TEXT
  `);

  await client.query(`
    ALTER TABLE failed_relay_publishes
    ADD COLUMN IF NOT EXISTS owner_pubkey TEXT
  `);

  // Legacy rows pre-dating the owner_pubkey column have NULL ownership and
  // can no longer be listed, retried, cleared, or claimed by anyone, so they
  // would otherwise sit in the table forever. Drop them once on schema setup.
  await client.query(`
    DELETE FROM failed_relay_publishes
    WHERE owner_pubkey IS NULL
  `);
}

export async function trackFailedRelayPublishRecord({
  eventId,
  ownerPubkey,
  event,
  relays,
}: {
  eventId: string;
  ownerPubkey: string;
  event: NostrEvent;
  relays: string[];
}): Promise<boolean> {
  const dbPool = getDbPool();
  let client;

  try {
    client = await dbPool.connect();
    await ensureFailedRelayPublishesTable(client);

    const result = await client.query(
      `INSERT INTO failed_relay_publishes (
         event_id,
         owner_pubkey,
         event_data,
         relays,
         created_at,
         retry_count
       )
       VALUES ($1, $2, $3, $4, $5, 0)
       ON CONFLICT (event_id) DO UPDATE SET
         owner_pubkey = EXCLUDED.owner_pubkey,
         event_data = EXCLUDED.event_data,
         relays = EXCLUDED.relays,
         created_at = EXCLUDED.created_at
       WHERE failed_relay_publishes.owner_pubkey = EXCLUDED.owner_pubkey
       RETURNING event_id`,
      [
        eventId,
        ownerPubkey,
        JSON.stringify(event),
        JSON.stringify(relays),
        Math.floor(Date.now() / 1000),
      ]
    );

    return (result.rowCount ?? 0) > 0;
  } finally {
    if (client) client.release();
  }
}

export async function getFailedRelayPublishesForOwner(ownerPubkey: string) {
  const dbPool = getDbPool();
  let client;

  try {
    client = await dbPool.connect();
    await ensureFailedRelayPublishesTable(client);

    const result = await client.query(
      `SELECT event_id, event_data, relays, retry_count
       FROM failed_relay_publishes
       WHERE owner_pubkey = $1
         AND retry_count < 5
         AND event_data IS NOT NULL
       ORDER BY created_at ASC
       LIMIT 50`,
      [ownerPubkey]
    );

    return result.rows
      .filter((row: any) => row.event_data)
      .map((row: any) => {
        try {
          return {
            eventId: row.event_id,
            relays: JSON.parse(row.relays),
            event: JSON.parse(row.event_data),
            retryCount: row.retry_count,
          };
        } catch (error) {
          console.error("Failed to parse row:", row.event_id, error);
          return null;
        }
      })
      .filter(Boolean);
  } finally {
    if (client) client.release();
  }
}

export async function clearFailedRelayPublishForOwner(
  eventId: string,
  ownerPubkey: string
): Promise<void> {
  const dbPool = getDbPool();
  let client;

  try {
    client = await dbPool.connect();
    await ensureFailedRelayPublishesTable(client);
    await client.query(
      `DELETE FROM failed_relay_publishes
       WHERE event_id = $1 AND owner_pubkey = $2`,
      [eventId, ownerPubkey]
    );
  } finally {
    if (client) client.release();
  }
}

export async function incrementFailedRelayPublishRetryForOwner(
  eventId: string,
  ownerPubkey: string
): Promise<void> {
  const dbPool = getDbPool();
  let client;

  try {
    client = await dbPool.connect();
    await ensureFailedRelayPublishesTable(client);
    await client.query(
      `UPDATE failed_relay_publishes
       SET retry_count = retry_count + 1
       WHERE event_id = $1 AND owner_pubkey = $2`,
      [eventId, ownerPubkey]
    );
  } finally {
    if (client) client.release();
  }
}

// Neon's pooled host is the direct one with "-pooler" after the endpoint id.
// Only the host in the URL's authority (before the path, query and fragment) is
// looked at, with or without credentials and a port. A URL that is already
// pooled, another provider's host, or a Neon-looking string elsewhere in the
// URL is returned exactly as given.
const NEON_DIRECT_HOST = /^([^./:@]+)(\.us-east-2\.aws\.neon\.tech)$/i;

function toPooledDatabaseUrl(databaseUrl: string): string {
  const parts = /^([a-z][a-z0-9+.-]*:\/\/)([^/?#]*)([\s\S]*)$/i.exec(
    databaseUrl
  );
  if (!parts) return databaseUrl;
  const scheme = parts[1]!;
  const authority = parts[2]!;
  const rest = parts[3]!;

  // The credentials end at the last "@", as in a standard URL.
  const userInfoEnd = authority.lastIndexOf("@") + 1;
  const hostAndPort = authority.slice(userInfoEnd);
  const portStart = hostAndPort.search(/:\d*$/);
  const host = portStart === -1 ? hostAndPort : hostAndPort.slice(0, portStart);
  const port = portStart === -1 ? "" : hostAndPort.slice(portStart);

  const neon = NEON_DIRECT_HOST.exec(host);
  if (!neon || neon[1]!.toLowerCase().endsWith("-pooler")) return databaseUrl;

  return `${scheme}${authority.slice(0, userInfoEnd)}${neon[1]}-pooler${neon[2]}${port}${rest}`;
}

// Initialize the database connection pool
export function getDbPool(): Pool {
  if (!pool) {
    const databaseUrl = process.env.DATABASE_URL;
    if (!databaseUrl) {
      throw new Error("DATABASE_URL environment variable is not set");
    }

    // Use pooled connection for better performance
    const poolUrl = toPooledDatabaseUrl(databaseUrl);
    pool = new Pool({
      connectionString: poolUrl,
      max: 10, // Increased pool size
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 20000, // Increased timeout
      allowExitOnIdle: true,
    });

    // Handle pool errors
    pool.on("error", (err) => {
      console.error("Unexpected error on idle database client", err);
    });

    // Auto-create tables on first connection (only once)
    if (
      shouldAutoInitializeTables() &&
      !tablesInitialized &&
      !initializingTables
    ) {
      ensureTablesInitialized().catch((error) => {
        console.error("Failed to initialize database tables:", error);
      });
    }
  }
  return pool;
}

async function ensureTablesInitialized(): Promise<void> {
  if (tablesInitialized) return;

  if (!initializeTablesPromise) {
    initializingTables = true;
    initializeTablesPromise = initializeTables().finally(() => {
      initializingTables = false;
      if (!tablesInitialized) {
        initializeTablesPromise = null;
      }
    });
  }

  await initializeTablesPromise;
}

export async function getInitializedDbPool(): Promise<Pool> {
  if (shouldAutoInitializeTables()) {
    await ensureTablesInitialized();
  }
  return getDbPool();
}

// Auto-create all tables if they don't exist
async function initializeTables(): Promise<void> {
  if (tablesInitialized) return;

  const dbPool = getDbPool();
  let client;
  let discardClient = false;

  try {
    client = await dbPool.connect();
    // API routes and instrumentation have separate module instances. PostgreSQL
    // CREATE TABLE IF NOT EXISTS still races on catalog entries across sessions.
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(606, 0)");

    await client.query(`
      -- Products table (kind 30402 - listings)
      CREATE TABLE IF NOT EXISTS product_events (
          id TEXT PRIMARY KEY,
          pubkey TEXT NOT NULL,
          created_at BIGINT NOT NULL,
          kind INTEGER NOT NULL,
          tags JSONB NOT NULL,
          content TEXT NOT NULL,
          sig TEXT NOT NULL,
          cached_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT product_events_kind_check CHECK (kind = 30402)
      );

      CREATE INDEX IF NOT EXISTS idx_product_events_pubkey ON product_events(pubkey);
      CREATE INDEX IF NOT EXISTS idx_product_events_created_at ON product_events(created_at DESC);

      -- NIP-09 tombstones so deleted listings are not re-cached from relays
      CREATE TABLE IF NOT EXISTS deleted_product_events (
          pubkey TEXT NOT NULL,
          target_type TEXT NOT NULL,
          target TEXT NOT NULL,
          deleted_at BIGINT NOT NULL,
          cached_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (pubkey, target_type, target),
          CONSTRAINT deleted_product_events_type_check CHECK (target_type IN ('event', 'address'))
      );

      -- Contact list events (kind 3 - NIP-02 follows)
      CREATE TABLE IF NOT EXISTS contact_list_events (
          id TEXT PRIMARY KEY,
          pubkey TEXT NOT NULL,
          created_at BIGINT NOT NULL,
          kind INTEGER NOT NULL,
          tags JSONB NOT NULL,
          content TEXT NOT NULL,
          sig TEXT NOT NULL,
          cached_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT contact_list_events_kind_check CHECK (kind = 3)
      );

      CREATE INDEX IF NOT EXISTS idx_contact_list_events_pubkey ON contact_list_events(pubkey);
      CREATE INDEX IF NOT EXISTS idx_contact_list_events_created_at ON contact_list_events(created_at DESC);

      -- Reviews table (kind 31555)
      CREATE TABLE IF NOT EXISTS review_events (
          id TEXT PRIMARY KEY,
          pubkey TEXT NOT NULL,
          created_at BIGINT NOT NULL,
          kind INTEGER NOT NULL,
          tags JSONB NOT NULL,
          content TEXT NOT NULL,
          sig TEXT NOT NULL,
          cached_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT review_events_kind_check CHECK (kind = 31555)
      );

      CREATE INDEX IF NOT EXISTS idx_review_events_pubkey ON review_events(pubkey);
      CREATE INDEX IF NOT EXISTS idx_review_events_tags ON review_events USING gin (tags jsonb_path_ops);

      -- Reports table (kind 1984)
      CREATE TABLE IF NOT EXISTS report_events (
          id TEXT PRIMARY KEY,
          pubkey TEXT NOT NULL,
          created_at BIGINT NOT NULL,
          kind INTEGER NOT NULL,
          tags JSONB NOT NULL,
          content TEXT NOT NULL,
          sig TEXT NOT NULL,
          cached_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT report_events_kind_check CHECK (kind = 1984)
      );

      CREATE INDEX IF NOT EXISTS idx_report_events_pubkey ON report_events(pubkey);
      CREATE INDEX IF NOT EXISTS idx_report_events_created_at ON report_events(created_at DESC);

      -- Messages table (kind 1059 - gift wrapped DM)
      CREATE TABLE IF NOT EXISTS message_events (
          id TEXT PRIMARY KEY,
          pubkey TEXT NOT NULL,
          created_at BIGINT NOT NULL,
          kind INTEGER NOT NULL,
          tags JSONB NOT NULL,
          content TEXT NOT NULL,
          sig TEXT NOT NULL,
          cached_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          is_read BOOLEAN DEFAULT FALSE,
          order_status TEXT DEFAULT NULL,
          order_id TEXT DEFAULT NULL,
          CONSTRAINT message_events_kind_check CHECK (kind = 1059)
      );

      CREATE INDEX IF NOT EXISTS idx_message_events_pubkey ON message_events(pubkey);
      CREATE INDEX IF NOT EXISTS idx_message_events_created_at ON message_events(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_message_events_tags_p ON message_events USING gin (tags jsonb_path_ops);

      -- Profile events (kind 0 - user profile, kind 30019 - shop profile)
      CREATE TABLE IF NOT EXISTS profile_events (
          id TEXT PRIMARY KEY,
          pubkey TEXT NOT NULL,
          created_at BIGINT NOT NULL,
          kind INTEGER NOT NULL,
          tags JSONB NOT NULL,
          content TEXT NOT NULL,
          sig TEXT NOT NULL,
          cached_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT profile_events_kind_check CHECK (kind IN (0, 30019))
      );

      CREATE INDEX IF NOT EXISTS idx_profile_events_pubkey ON profile_events(pubkey);
      CREATE INDEX IF NOT EXISTS idx_profile_events_kind ON profile_events(kind);

      -- Wallet events (kind 7375 - proofs, kind 7376 - spending history, kind 17375 - wallet config, kind 37375 - wallet state)
      CREATE TABLE IF NOT EXISTS wallet_events (
          id TEXT PRIMARY KEY,
          pubkey TEXT NOT NULL,
          created_at BIGINT NOT NULL,
          kind INTEGER NOT NULL,
          tags JSONB NOT NULL,
          content TEXT NOT NULL,
          sig TEXT NOT NULL,
          cached_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT wallet_events_kind_check CHECK (kind IN (7375, 7376, 17375, 37375))
      );

      CREATE INDEX IF NOT EXISTS idx_wallet_events_pubkey ON wallet_events(pubkey);
      CREATE INDEX IF NOT EXISTS idx_wallet_events_kind ON wallet_events(kind);

      -- Community events (kind 34550 - community definition, kind 1111 - posts and review replies, kind 4550 - approvals)
      CREATE TABLE IF NOT EXISTS community_events (
          id TEXT PRIMARY KEY,
          pubkey TEXT NOT NULL,
          created_at BIGINT NOT NULL,
          kind INTEGER NOT NULL,
          tags JSONB NOT NULL,
          content TEXT NOT NULL,
          sig TEXT NOT NULL,
          cached_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT community_events_kind_check CHECK (kind IN (34550, 1111, 4550))
      );

      CREATE INDEX IF NOT EXISTS idx_community_events_pubkey ON community_events(pubkey);
      CREATE INDEX IF NOT EXISTS idx_community_events_kind ON community_events(kind);

      -- Relay/config events (kind 10002 - relays, kind 10063 - blossom servers, kind 30407 - dispute records, kind 30405 - cart/saved, kind 30406 - buyer P2PK escrow records)
      CREATE TABLE IF NOT EXISTS config_events (
          id TEXT PRIMARY KEY,
          pubkey TEXT NOT NULL,
          created_at BIGINT NOT NULL,
          kind INTEGER NOT NULL,
          tags JSONB NOT NULL,
          content TEXT NOT NULL,
          sig TEXT NOT NULL,
          cached_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT config_events_kind_check CHECK (kind IN (10002, 10063, 30407, 30405, 30406))
      );

      CREATE INDEX IF NOT EXISTS idx_config_events_pubkey ON config_events(pubkey);

      -- Discount codes table
      CREATE TABLE IF NOT EXISTS discount_codes (
          id SERIAL PRIMARY KEY,
          code TEXT NOT NULL,
          pubkey TEXT NOT NULL,
          discount_percentage DECIMAL(5,2) NOT NULL CHECK (discount_percentage > 0 AND discount_percentage <= 100),
          expiration BIGINT,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          UNIQUE(code, pubkey)
      );

      CREATE INDEX IF NOT EXISTS idx_discount_codes_pubkey ON discount_codes(pubkey);
      CREATE INDEX IF NOT EXISTS idx_discount_codes_code ON discount_codes(code);

      -- MCP API Keys table
      CREATE TABLE IF NOT EXISTS mcp_api_keys (
          id SERIAL PRIMARY KEY,
          key_prefix TEXT NOT NULL,
          key_hash TEXT NOT NULL UNIQUE,
          name TEXT NOT NULL,
          pubkey TEXT NOT NULL,
          permissions TEXT NOT NULL DEFAULT 'read' CHECK (permissions IN ('read', 'read_write')),
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          last_used_at TIMESTAMP,
          is_active BOOLEAN DEFAULT TRUE
      );

      CREATE INDEX IF NOT EXISTS idx_mcp_api_keys_key_hash ON mcp_api_keys(key_hash);
      CREATE INDEX IF NOT EXISTS idx_mcp_api_keys_pubkey ON mcp_api_keys(pubkey);

      -- MCP Orders table
      CREATE TABLE IF NOT EXISTS mcp_orders (
          id SERIAL PRIMARY KEY,
          order_id TEXT NOT NULL UNIQUE,
          api_key_id INTEGER REFERENCES mcp_api_keys(id),
          buyer_pubkey TEXT NOT NULL,
          seller_pubkey TEXT NOT NULL,
          product_id TEXT NOT NULL,
          product_title TEXT,
          quantity INTEGER NOT NULL DEFAULT 1,
          amount_total NUMERIC(12,2) NOT NULL,
          currency TEXT NOT NULL DEFAULT 'sats',
          shipping_address JSONB,
          payment_ref TEXT,
          payment_status TEXT NOT NULL DEFAULT 'pending' CHECK (payment_status IN ('pending', 'processing', 'paid', 'failed', 'refunded')),
          order_status TEXT NOT NULL DEFAULT 'pending' CHECK (order_status IN ('pending', 'confirmed', 'shipped', 'delivered', 'cancelled')),
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );

      CREATE INDEX IF NOT EXISTS idx_mcp_orders_order_id ON mcp_orders(order_id);
      CREATE INDEX IF NOT EXISTS idx_mcp_orders_buyer_pubkey ON mcp_orders(buyer_pubkey);
      CREATE INDEX IF NOT EXISTS idx_mcp_orders_seller_pubkey ON mcp_orders(seller_pubkey);
      CREATE INDEX IF NOT EXISTS idx_mcp_orders_api_key_id ON mcp_orders(api_key_id);

      -- Browser P2PK escrow order commitments. The buyer authenticates the
      -- initial immutable record with NIP-98; only the ruling columns mutate.
      CREATE TABLE IF NOT EXISTS p2pk_escrow_orders (
          order_id TEXT PRIMARY KEY,
          invoice_order_id TEXT,
          buyer_nostr_pubkey TEXT NOT NULL,
          seller_nostr_pubkey TEXT NOT NULL,
          seller_cashu_pubkey TEXT NOT NULL,
          buyer_cashu_pubkey TEXT NOT NULL,
          arbiter_cashu_pubkey TEXT NOT NULL,
          amount_sats BIGINT NOT NULL CHECK (amount_sats > 0),
          locktime BIGINT NOT NULL CHECK (locktime > 0),
          token_hash TEXT NOT NULL,
          ruling_for TEXT CHECK (ruling_for IN ('buyer', 'seller')),
          resolved_at TIMESTAMP,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );

      CREATE INDEX IF NOT EXISTS idx_p2pk_escrow_orders_buyer ON p2pk_escrow_orders(buyer_nostr_pubkey);
      CREATE INDEX IF NOT EXISTS idx_p2pk_escrow_orders_seller ON p2pk_escrow_orders(seller_nostr_pubkey);

      -- Migration for tables created before invoice_order_id existed.
      ALTER TABLE p2pk_escrow_orders ADD COLUMN IF NOT EXISTS invoice_order_id TEXT;

      -- Buyer/seller of web checkout orders. The buyer registers the record
      -- with NIP-98 before the order id leaves their device; the first write
      -- wins and rows can never be updated or deleted, because a freed order
      -- id could be re-claimed by the seller, who learns it from the order DM.
      CREATE TABLE IF NOT EXISTS order_participants (
          order_id TEXT PRIMARY KEY,
          buyer_pubkey TEXT NOT NULL,
          seller_pubkey TEXT NOT NULL,
          -- 30402 listing address, or the note id of a zapsnag listing. The
          -- buyer's claim at checkout; never compared with what was shipped.
          product_address TEXT NOT NULL,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );

      -- When a feature first reached this database. Orders placed before
      -- order_participants existed fall back to the legacy message-tag
      -- lookup, but only for messages cached before this moment.
      CREATE TABLE IF NOT EXISTS schema_milestones (
          name TEXT PRIMARY KEY,
          reached_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      );

      INSERT INTO schema_milestones (name)
      VALUES ('order_participants')
      ON CONFLICT (name) DO NOTHING;

      CREATE INDEX IF NOT EXISTS idx_order_participants_buyer ON order_participants(buyer_pubkey);
      CREATE INDEX IF NOT EXISTS idx_order_participants_seller ON order_participants(seller_pubkey);

      CREATE OR REPLACE FUNCTION reject_order_participants_mutation()
      RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION 'order_participants rows are immutable';
      END;
      $$ LANGUAGE plpgsql;

      DROP TRIGGER IF EXISTS order_participants_immutable ON order_participants;
      CREATE TRIGGER order_participants_immutable
        BEFORE UPDATE OR DELETE ON order_participants
        FOR EACH ROW EXECUTE FUNCTION reject_order_participants_mutation();
      -- Hold-invoice escrow order commitments. Written whole at order
      -- creation and never overwritten; db/schema.sql documents why each
      -- column is server-derived rather than client-supplied.
      CREATE TABLE IF NOT EXISTS hodl_escrow_orders (
          payment_hash TEXT PRIMARY KEY,
          preimage TEXT NOT NULL,
          order_details TEXT,
          buyer_nostr_pubkey TEXT NOT NULL,
          seller_nostr_pubkey TEXT NOT NULL,
          arbiter_nostr_pubkey TEXT NOT NULL,
          invoice TEXT NOT NULL,
          amount_sats BIGINT NOT NULL CHECK (amount_sats > 0),
          status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'accepted', 'settled', 'cancelled')),
          -- TIMESTAMPTZ because this is timeout arithmetic input, not a
          -- display value; see the column comment in db/schema.sql.
          accepted_at TIMESTAMPTZ,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          expires_at TIMESTAMP NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_hodl_escrow_orders_buyer ON hodl_escrow_orders(buyer_nostr_pubkey);
      CREATE INDEX IF NOT EXISTS idx_hodl_escrow_orders_seller ON hodl_escrow_orders(seller_nostr_pubkey);

      -- Migration for tables created before accepted_at existed.
      ALTER TABLE hodl_escrow_orders ADD COLUMN IF NOT EXISTS accepted_at TIMESTAMPTZ;
      ALTER TABLE hodl_escrow_orders ADD COLUMN IF NOT EXISTS order_details TEXT;
      ALTER TABLE hodl_escrow_orders ADD COLUMN IF NOT EXISTS fulfillment_updates TEXT;
      ALTER TABLE hodl_escrow_orders ADD COLUMN IF NOT EXISTS fulfillment_status TEXT;
      ALTER TABLE hodl_escrow_orders ADD COLUMN IF NOT EXISTS hold_expiry_height BIGINT;
      ALTER TABLE hodl_escrow_orders ADD COLUMN IF NOT EXISTS observed_block_height BIGINT;
      ALTER TABLE hodl_escrow_orders ADD COLUMN IF NOT EXISTS deadline_observed_at TIMESTAMPTZ;


      -- Seller payouts owed after a hold invoice settles. One row per order,
      -- keyed on the same payment hash; db/schema.sql documents why the
      -- invoice is written before it is paid and why every timestamp here is
      -- TIMESTAMPTZ.
      CREATE TABLE IF NOT EXISTS hodl_checkout_requests (
        buyer_pubkey TEXT NOT NULL, checkout_id TEXT NOT NULL,
        request_digest TEXT NOT NULL, response JSONB NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY(buyer_pubkey,checkout_id)
      );
      CREATE TABLE IF NOT EXISTS hodl_escrow_payouts (
          payment_hash TEXT PRIMARY KEY,
          payout_invoice TEXT,
          payout_invoice_verify_url TEXT,
          status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'failed', 'abandoned')),
          attempt_count INTEGER NOT NULL DEFAULT 0,
          last_error TEXT,
          -- Lease held by the attempt currently working this payout. Compared
          -- against CURRENT_TIMESTAMP, so TIMESTAMPTZ for the same reason as
          -- hodl_escrow_orders.accepted_at: this is arithmetic input.
          claimed_at TIMESTAMPTZ,
          invoice_stored_at TIMESTAMPTZ,
          paid_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      );

      -- The reconciliation query: every payout that owes a seller money and
      -- has not delivered it.
      CREATE INDEX IF NOT EXISTS idx_hodl_escrow_payouts_attention
        ON hodl_escrow_payouts(status)
        WHERE status IN ('failed', 'abandoned');

      -- Shop slugs table (storefront URL slugs)
      CREATE TABLE IF NOT EXISTS shop_slugs (
          pubkey TEXT PRIMARY KEY,
          slug TEXT NOT NULL UNIQUE,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );

      CREATE INDEX IF NOT EXISTS idx_shop_slugs_slug ON shop_slugs(slug);

      -- Custom domains table (storefront custom domains)
      CREATE TABLE IF NOT EXISTS custom_domains (
          pubkey TEXT PRIMARY KEY,
          domain TEXT NOT NULL UNIQUE,
          shop_slug TEXT NOT NULL,
          verified BOOLEAN DEFAULT FALSE,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );

      CREATE INDEX IF NOT EXISTS idx_custom_domains_domain ON custom_domains(domain);

      CREATE TABLE IF NOT EXISTS inventory_reservations (
          id SERIAL PRIMARY KEY,
          listing_address TEXT NOT NULL,
          variant_key TEXT NOT NULL DEFAULT '',
          source_type TEXT NOT NULL CHECK (source_type IN ('mint_quote', 'hodl', 'mcp_order')),
          source_id TEXT NOT NULL,
          quantity INTEGER NOT NULL CHECK (quantity > 0),
          status TEXT NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved', 'consumed', 'released', 'expired')),
          expires_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          consumed_at TIMESTAMPTZ,
          released_at TIMESTAMPTZ,
          UNIQUE (source_type, source_id, listing_address, variant_key)
      );

      CREATE INDEX IF NOT EXISTS idx_inventory_reservations_lookup
          ON inventory_reservations (listing_address, variant_key, status);

      CREATE INDEX IF NOT EXISTS idx_inventory_reservations_expires_at
          ON inventory_reservations (expires_at)
          WHERE status = 'reserved';

      CREATE TABLE IF NOT EXISTS listing_inventory_state (
          listing_address TEXT NOT NULL,
          variant_key TEXT NOT NULL DEFAULT '',
          last_published_stock INTEGER,
          last_event_created_at BIGINT NOT NULL DEFAULT 0,
          consumed_baseline INTEGER NOT NULL DEFAULT 0,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (listing_address, variant_key)
      );
    `);

    // Migration: Add is_read, order_status, order_id columns to existing message_events tables
    await client.query(`
      DO $$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM information_schema.table_constraints
          WHERE table_name = 'config_events' AND constraint_name = 'config_events_kind_check'
        ) THEN
          ALTER TABLE config_events DROP CONSTRAINT config_events_kind_check;
        END IF;
        ALTER TABLE config_events
          ADD CONSTRAINT config_events_kind_check CHECK (kind IN (10002, 10063, 30407, 30405, 30406));

        IF NOT EXISTS (
          SELECT 1 FROM information_schema.columns 
          WHERE table_name = 'message_events' AND column_name = 'is_read'
        ) THEN
          ALTER TABLE message_events ADD COLUMN is_read BOOLEAN DEFAULT FALSE;
        END IF;
        
        IF NOT EXISTS (
          SELECT 1 FROM information_schema.columns 
          WHERE table_name = 'message_events' AND column_name = 'order_status'
        ) THEN
          ALTER TABLE message_events ADD COLUMN order_status TEXT DEFAULT NULL;
        END IF;
        
        IF NOT EXISTS (
          SELECT 1 FROM information_schema.columns 
          WHERE table_name = 'message_events' AND column_name = 'order_id'
        ) THEN
          ALTER TABLE message_events ADD COLUMN order_id TEXT DEFAULT NULL;
        END IF;
      END $$;
    `);

    // Created unconditionally, after the migration above guarantees the
    // columns exist. They used to be created only inside the "column is
    // missing" branch, so a database whose message_events was created with
    // the columns already in CREATE TABLE never got either index.
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_message_events_is_read ON message_events(is_read);
      CREATE INDEX IF NOT EXISTS idx_message_events_order_id ON message_events(order_id);
    `);

    // Migration: hodl_escrow_orders.accepted_at was first shipped as a plain
    // TIMESTAMP, which stores wall-clock digits with no zone. Left that way it
    // skews evaluateHodlDisputeActionability's timeout by the reading process's
    // UTC offset, so convert in place on any database that already has the old
    // type. Guarded rather than unconditional: ALTER COLUMN ... TYPE rewrites
    // the table under an ACCESS EXCLUSIVE lock, and this runs on every cold
    // start.
    //
    // No USING clause on purpose. Existing values were written by
    // CURRENT_TIMESTAMP, which Postgres coerced from timestamptz down to
    // timestamp using the session TimeZone; the default conversion reads them
    // back with that same session TimeZone, which is the only interpretation
    // that reproduces the instant actually intended. An explicit
    // `AT TIME ZONE 'UTC'` would be wrong wherever that zone is not UTC.
    await client.query(`
      DO $$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_name = 'hodl_escrow_orders'
            AND column_name = 'accepted_at'
            AND data_type = 'timestamp without time zone'
        ) THEN
          ALTER TABLE hodl_escrow_orders
            ALTER COLUMN accepted_at TYPE TIMESTAMPTZ;
        END IF;
      END $$;
    `);

    await ensureFailedRelayPublishesTable(client);
    await client.query("COMMIT");

    // Upgrade plaintext secrets in bounded batches; CAS protects concurrent startup.
    if (process.env.HODL_ESCROW_ENCRYPTION_KEY) {
      for (;;) {
        const legacy = await client.query<{
          payment_hash: string;
          preimage: string;
        }>(
          "SELECT payment_hash, preimage FROM hodl_escrow_orders WHERE preimage ~ '^[0-9a-fA-F]{64}$' LIMIT 100"
        );
        if (!legacy.rows.length) break;
        for (const row of legacy.rows) {
          await client.query(
            "UPDATE hodl_escrow_orders SET preimage = $2 WHERE payment_hash = $1 AND preimage = $3",
            [
              row.payment_hash,
              encryptHodlValue(row.preimage, row.payment_hash, "preimage"),
              row.preimage,
            ]
          );
        }
      }
    }
    tablesInitialized = true;
  } catch (error) {
    if (client) {
      try {
        await client.query("ROLLBACK");
      } catch {
        discardClient = true;
      }
    }
    console.error("Failed to initialize tables:", error);
    throw error;
  } finally {
    if (client) {
      client.release(discardClient);
    }
  }
}

// Map event kinds to table names
export function getTableForKind(kind: number): string | null {
  // Contact list
  if (kind === 3) return "contact_list_events";

  // Products
  if (kind === 30402) return "product_events";

  // Reviews
  if (kind === 31555) return "review_events";

  // Reports
  if (kind === 1984) return "report_events";

  // Messages
  if (kind === 1059) return "message_events";

  // Profiles
  if (kind === 0 || kind === 30019) return "profile_events";

  // Wallet
  if ([7375, 7376, 17375, 37375].includes(kind)) return "wallet_events";

  // Community
  if ([34550, 1111, 4550].includes(kind)) return "community_events";

  // Config
  if ([10002, 10063, 30407, 30405, 30406].includes(kind))
    return "config_events";

  return null;
}

// Helper function to check if event kind should only keep latest per pubkey
export function shouldKeepOnlyLatest(kind: number): boolean {
  // Contact list (3), wallet config (17375), wallet state (37375), relay list (10002), blossom servers (10063)
  // User profile (0), shop profile (30019), community definition (34550)
  return [3, 17375, 37375, 10002, 10063, 0, 30019, 34550].includes(kind);
}

// Helper function to check if event is a review (needs special handling per product)
export function isReviewEvent(kind: number): boolean {
  return kind === 31555;
}

export function buildReviewDTagFilter(dTag: string): string {
  return JSON.stringify([["d", dTag]]);
}

function mapCachedEventRow(row: any): NostrEvent {
  return {
    id: row.id,
    pubkey: row.pubkey,
    created_at: Number(row.created_at),
    kind: Number(row.kind),
    tags: row.tags,
    content: row.content,
    sig: row.sig,
  };
}

function buildEventUpsertQuery(table: string, event: NostrEvent) {
  return {
    text: `INSERT INTO ${table} (id, pubkey, created_at, kind, tags, content, sig)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (id) DO UPDATE SET
             pubkey = EXCLUDED.pubkey,
             created_at = EXCLUDED.created_at,
             tags = EXCLUDED.tags,
             content = EXCLUDED.content,
             sig = EXCLUDED.sig,
             cached_at = CURRENT_TIMESTAMP`,
    values: [
      event.id,
      event.pubkey,
      event.created_at,
      event.kind,
      JSON.stringify(event.tags),
      event.content,
      event.sig,
    ] as any[],
  };
}

// Kinds where each "d" tag is its own slot (NIP-01 addressable events), so a
// pubkey can hold many of them at once. Every other keep-latest kind has a
// single slot per pubkey.
const D_TAG_SCOPED_KINDS: ReadonlySet<number> = new Set([34550, 31555]);

type ReplaceableScope = { dTag?: string };

// Describes the slot an event replaces, or null when the kind just accumulates
// (a plain upsert by id). Per NIP-01 a missing d tag means d = "", so those
// events share one slot per pubkey instead of piling up as separate rows.
function getReplaceableScope(event: NostrEvent): ReplaceableScope | null {
  if (D_TAG_SCOPED_KINDS.has(event.kind)) {
    return { dTag: event.tags.find((tag) => tag[0] === "d")?.[1] ?? "" };
  }
  return shouldKeepOnlyLatest(event.kind) ? {} : null;
}

// Rows in the d = "" slot: no d tag at all, or a d tag whose value is empty.
// `tags @> [["d",""]]` alone would miss the first case.
const EMPTY_D_TAG_SLOT_SQL = `COALESCE((
  SELECT e.elem->>1
  FROM jsonb_array_elements(tags) WITH ORDINALITY AS e(elem, ord)
  WHERE e.elem->>0 = 'd'
  ORDER BY e.ord
  LIMIT 1
), '') = ''`;

function getReplaceableSlotKey(
  event: NostrEvent,
  scope: ReplaceableScope
): string {
  return `${event.pubkey}:${event.kind}:${scope.dTag ?? ""}`;
}

// Stores `event` only if it is the newest of its slot, using the NIP-01 rule
// (highest created_at, lowest id on a tie). Older rows are dropped; an older
// incoming event is ignored. Returns whether the event was stored. Must run
// inside a transaction: the advisory lock serializes writers of the same slot,
// which row locks cannot do when the slot is still empty.
async function cacheNewestReplaceableEvent(
  client: PoolClient,
  table: string,
  event: NostrEvent,
  scope: ReplaceableScope
): Promise<boolean> {
  const dTagFilter = scope.dTag ? buildReviewDTagFilter(scope.dTag) : undefined;
  const emptyDTagSlot = scope.dTag === "" ? ` AND ${EMPTY_D_TAG_SLOT_SQL}` : "";

  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
    `${table}:${getReplaceableSlotKey(event, scope)}`,
  ]);

  const deleteValues: (string | number)[] = [event.pubkey, event.kind];
  if (dTagFilter) deleteValues.push(dTagFilter);
  const idParam = `$${deleteValues.length + 1}`;
  const createdAtParam = `$${deleteValues.length + 2}::bigint`;
  deleteValues.push(event.id, event.created_at);
  await client.query({
    text: `DELETE FROM ${table}
           WHERE pubkey = $1 AND kind = $2${dTagFilter ? " AND tags @> $3::jsonb" : ""}${emptyDTagSlot}
             AND id != ${idParam}
             AND (created_at < ${createdAtParam}
                  OR (created_at = ${createdAtParam} AND id > ${idParam}))`,
    values: deleteValues,
  });

  const insertValues: (string | number)[] = [
    event.id,
    event.pubkey,
    event.created_at,
    event.kind,
    JSON.stringify(event.tags),
    event.content,
    event.sig,
  ];
  if (dTagFilter) insertValues.push(dTagFilter);
  const result = await client.query({
    text: `INSERT INTO ${table} (id, pubkey, created_at, kind, tags, content, sig)
           SELECT $1::text, $2::text, $3::bigint, $4::integer, $5::jsonb, $6::text, $7::text
           WHERE NOT EXISTS (
             SELECT 1 FROM ${table}
             WHERE pubkey = $2 AND kind = $4${dTagFilter ? " AND tags @> $8::jsonb" : ""}${emptyDTagSlot}
               AND id != $1
               AND (created_at > $3 OR (created_at = $3 AND id < $1))
           )
           ON CONFLICT (id) DO UPDATE SET
             pubkey = EXCLUDED.pubkey,
             created_at = EXCLUDED.created_at,
             tags = EXCLUDED.tags,
             content = EXCLUDED.content,
             sig = EXCLUDED.sig,
             cached_at = CURRENT_TIMESTAMP
           RETURNING id`,
    values: insertValues,
  });
  return (result.rowCount ?? 0) > 0;
}

async function recordProductTombstone(
  client: PoolClient,
  pubkey: string,
  targetType: ProductTombstone["targetType"],
  target: string,
  deletedAt: number
): Promise<void> {
  await client.query(
    `INSERT INTO deleted_product_events (pubkey, target_type, target, deleted_at)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (pubkey, target_type, target) DO UPDATE SET
       deleted_at = GREATEST(deleted_product_events.deleted_at, EXCLUDED.deleted_at)`,
    [pubkey, targetType, target, deletedAt] as any[]
  );
}

// Remove every cached version of a listing address up to `deletedUpTo`.
async function deleteProductVersionsUpTo(
  client: PoolClient,
  pubkey: string,
  dTag: string,
  deletedUpTo: number
): Promise<void> {
  await client.query(
    `DELETE FROM product_events pe
     WHERE pe.pubkey = $1
       AND pe.kind = ${PRODUCT_KIND}
       AND pe.created_at <= $3
       AND EXISTS (
         SELECT 1 FROM jsonb_array_elements(pe.tags) elem
         WHERE elem->>0 = 'd' AND elem->>1 = $2
       )`,
    [pubkey, dTag, deletedUpTo] as any[]
  );
}

// Applies a NIP-09 deletion from the listing's author: drops cached versions
// and leaves tombstones so relays cannot re-introduce them. Must run inside a
// transaction. Only listings already cached for the deletion's pubkey are
// touched or tombstoned, so deletions for unknown or foreign listings add no
// rows and cannot be used to grow the tombstone table.
async function applyProductDeletion(
  client: PoolClient,
  event: NostrEvent
): Promise<void> {
  const { eventIds, dTags } = extractProductDeletionTargets(event);
  if (eventIds.length === 0 && dTags.length === 0) return;

  const deletionTime = Number(event.created_at);
  const deletedUpToByDTag = new Map<string, number>();

  if (dTags.length > 0) {
    const known = await client.query<{ d_tag: string }>(
      `SELECT DISTINCT elem->>1 AS d_tag
       FROM product_events pe, jsonb_array_elements(pe.tags) elem
       WHERE pe.pubkey = $1
         AND pe.kind = ${PRODUCT_KIND}
         AND elem->>0 = 'd'
         AND elem->>1 = ANY($2)`,
      [event.pubkey, dTags] as any[]
    );
    for (const row of known.rows) {
      deletedUpToByDTag.set(row.d_tag, deletionTime);
    }
  }

  if (eventIds.length > 0) {
    const cached = await client.query<{
      id: string;
      created_at: string | number;
      tags: string[][];
    }>(
      `SELECT id, created_at, tags FROM product_events
       WHERE pubkey = $1 AND id = ANY($2)`,
      [event.pubkey, eventIds] as any[]
    );

    // Deleting a version also retires older versions of the same listing,
    // matching deleteCachedEventsByIds.
    for (const row of cached.rows) {
      await recordProductTombstone(
        client,
        event.pubkey,
        "event",
        row.id,
        deletionTime
      );
      const dTag = getProductDTag({ tags: row.tags } as NostrEvent);
      if (!dTag) continue;
      deletedUpToByDTag.set(
        dTag,
        Math.max(deletedUpToByDTag.get(dTag) ?? 0, Number(row.created_at))
      );
    }

    await client.query(
      `DELETE FROM product_events WHERE pubkey = $1 AND id = ANY($2)`,
      [event.pubkey, eventIds] as any[]
    );
  }

  for (const [dTag, deletedUpTo] of deletedUpToByDTag) {
    await recordProductTombstone(
      client,
      event.pubkey,
      "address",
      buildProductAddress(event.pubkey, dTag),
      deletedUpTo
    );
    await deleteProductVersionsUpTo(client, event.pubkey, dTag, deletedUpTo);
  }
}

async function fetchProductTombstones(
  client: PoolClient,
  events: NostrEvent[]
): Promise<ProductTombstone[]> {
  const products = events.filter((event) => event.kind === PRODUCT_KIND);
  if (products.length === 0) return [];

  const pubkeys = new Set<string>();
  const ids = new Set<string>();
  const addresses = new Set<string>();
  for (const product of products) {
    pubkeys.add(product.pubkey);
    ids.add(product.id);
    const dTag = getProductDTag(product);
    if (dTag) addresses.add(buildProductAddress(product.pubkey, dTag));
  }

  const result = await client.query<{
    pubkey: string;
    target_type: ProductTombstone["targetType"];
    target: string;
    deleted_at: string | number;
  }>(
    `SELECT pubkey, target_type, target, deleted_at
     FROM deleted_product_events
     WHERE pubkey = ANY($1)
       AND ((target_type = 'event' AND target = ANY($2))
         OR (target_type = 'address' AND target = ANY($3)))`,
    [[...pubkeys], [...ids], [...addresses]] as any[]
  );

  return result.rows.map((row) => ({
    pubkey: row.pubkey,
    targetType: row.target_type,
    target: row.target,
    deletedAt: Number(row.deleted_at),
  }));
}

async function cacheDeletionEvent(
  event: NostrEvent,
  throwOnError: boolean
): Promise<void> {
  // Gift wraps, wallet events, and deletions of other kinds are not handled
  // here, so skip the DB round trip entirely.
  const { eventIds, dTags } = extractProductDeletionTargets(event);
  if (eventIds.length === 0 && dTags.length === 0) return;

  const dbPool = throwOnError ? await getInitializedDbPool() : getDbPool();
  let client;

  try {
    client = await dbPool.connect();
    await client.query("BEGIN");
    await applyProductDeletion(client, event);
    await client.query("COMMIT");
  } catch (error) {
    if (client) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        console.error("Failed to rollback transaction:", rollbackError);
      }
    }
    console.error("Failed to apply deletion event %s:", event.id, error);
    if (throwOnError) throw error;
  } finally {
    if (client) {
      client.release();
    }
  }
}

async function cacheEventInternal(
  event: NostrEvent,
  throwOnError: boolean
): Promise<boolean> {
  if (event.kind === 5) {
    await cacheDeletionEvent(event, throwOnError);
    return true;
  }

  const table = getTableForKind(event.kind);
  if (!table) {
    console.warn(`No table mapping for event kind ${event.kind}`);
    return false;
  }

  const dbPool =
    event.kind === 30407 || throwOnError
      ? await getInitializedDbPool()
      : getDbPool();
  let client;

  try {
    client = await dbPool.connect();
    if (event.kind === PRODUCT_KIND) {
      const tombstones = await fetchProductTombstones(client, [event]);
      if (isProductTombstoned(event, tombstones)) return false;
    }

    const scope = getReplaceableScope(event);
    if (scope) {
      await client.query("BEGIN");
      const stored = await cacheNewestReplaceableEvent(
        client,
        table,
        event,
        scope
      );
      await client.query("COMMIT");
      return stored;
    }

    await client.query(buildEventUpsertQuery(table, event));
    return true;
  } catch (error) {
    if (client) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        console.error("Failed to rollback transaction:", rollbackError);
      }
    }
    console.error("Failed to cache event %s:", event.id, error);
    if (throwOnError) throw error;
    return false;
  } finally {
    if (client) {
      client.release();
    }
  }
}

// Best-effort cache used by ordinary relay ingestion paths.
export async function cacheEvent(event: NostrEvent): Promise<void> {
  await cacheEventInternal(event, false);
}

// Fail-closed cache used before security-sensitive delivery side effects.
// Resolves to false when the event was valid but not stored: a newer event
// already holds its replaceable slot, or the listing was deleted (NIP-09).
export async function cacheEventStrict(event: NostrEvent): Promise<boolean> {
  return cacheEventInternal(event, true);
}

// Cache multiple events in a batch with retry logic for deadlocks
export async function cacheEvents(events: NostrEvent[]): Promise<void> {
  if (events.length === 0) return;

  // Queue the operation to prevent overwhelming the pool
  return new Promise((resolve, reject) => {
    cacheQueue = cacheQueue
      .then(async () => {
        const maxRetries = 3;
        let attempt = 0;

        while (attempt < maxRetries) {
          try {
            await cacheEventsTransaction(events);
            resolve();
            return;
          } catch (error: any) {
            const isDeadlock = error?.code === "40P01";
            const isConnectionError =
              error?.message?.includes("Connection terminated") ||
              error?.message?.includes("Connection timeout");

            if ((isDeadlock || isConnectionError) && attempt < maxRetries - 1) {
              attempt++;
              const delay = 100 * Math.pow(2, attempt);
              await new Promise((res) => setTimeout(res, delay));
            } else {
              reject(error);
              return;
            }
          }
        }
      })
      .catch(reject);
  });
}

// Internal function to perform the actual transaction
async function cacheEventsTransaction(events: NostrEvent[]): Promise<void> {
  const eventsByTable = new Map<string, NostrEvent[]>();

  // Group events by table
  for (const event of events) {
    const table = getTableForKind(event.kind);
    if (table) {
      if (!eventsByTable.has(table)) {
        eventsByTable.set(table, []);
      }
      eventsByTable.get(table)!.push(event);
    }
  }

  const dbPool = events.some((event) => event.kind === 30407)
    ? await getInitializedDbPool()
    : getDbPool();
  let client;

  try {
    client = await dbPool.connect();
    await client.query("BEGIN");

    const productEvents = eventsByTable.get("product_events");
    if (productEvents) {
      const tombstones = await fetchProductTombstones(client, productEvents);
      eventsByTable.set(
        "product_events",
        productEvents.filter((event) => !isProductTombstoned(event, tombstones))
      );
    }

    for (const [table, tableEvents] of eventsByTable.entries()) {
      // Keep one candidate per slot; the database copy is compared below.
      const newestBySlot = new Map<
        string,
        { event: NostrEvent; scope: ReplaceableScope }
      >();
      const regularEvents: NostrEvent[] = [];
      for (const event of tableEvents) {
        const scope = getReplaceableScope(event);
        if (!scope) {
          regularEvents.push(event);
          continue;
        }

        const slot = getReplaceableSlotKey(event, scope);
        const current = newestBySlot.get(slot);
        if (
          !current ||
          selectPreferredReplaceableEvent(event, current.event) === event
        ) {
          newestBySlot.set(slot, { event, scope });
        }
      }

      // Fixed order so concurrent batches take their slot locks in the same
      // order and cannot deadlock each other.
      for (const slot of Array.from(newestBySlot.keys()).sort()) {
        const { event, scope } = newestBySlot.get(slot)!;
        await cacheNewestReplaceableEvent(client, table, event, scope);
      }

      for (const event of regularEvents) {
        await client.query(buildEventUpsertQuery(table, event));
      }
    }

    // Deletions run after inserts so a deletion batched with the listing it
    // targets still finds it cached.
    for (const event of events) {
      if (event.kind === 5) {
        await applyProductDeletion(client, event);
      }
    }

    await client.query("COMMIT");
  } catch (error) {
    if (client) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        console.error("Failed to rollback transaction:", rollbackError);
      }
    }
    console.error("Failed to cache events batch:", error);
    throw error;
  } finally {
    if (client) {
      client.release();
    }
  }
}

// Fetch events from cache by kind and optional filters
export async function fetchCachedEvents(
  kind: number,
  filters?: {
    pubkey?: string;
    limit?: number;
    offset?: number;
    since?: number;
    until?: number;
  },
  opts?: DbFetchOptions
): Promise<NostrEvent[]> {
  const table = getTableForKind(kind);
  if (!table) return [];

  const dbPool = kind === 30407 ? await getInitializedDbPool() : getDbPool();
  let client;

  try {
    client = await dbPool.connect();
    let query = `SELECT id, pubkey, created_at, kind, tags, content, sig FROM ${table} WHERE kind = $1`;
    const params: any[] = [kind];
    let paramIndex = 2;

    if (filters?.pubkey) {
      query += ` AND pubkey = $${paramIndex++}`;
      params.push(filters.pubkey);
    }

    if (filters?.since) {
      query += ` AND created_at >= $${paramIndex++}`;
      params.push(filters.since);
    }

    if (filters?.until) {
      query += ` AND created_at <= $${paramIndex++}`;
      params.push(filters.until);
    }

    query += " ORDER BY created_at DESC, id ASC";

    if (filters?.limit) {
      query += ` LIMIT $${paramIndex++}`;
      params.push(filters.limit);
    }

    if (filters?.offset) {
      query += ` OFFSET $${paramIndex++}`;
      params.push(filters.offset);
    }

    const result = await client.query(query, params);

    return result.rows.map(mapCachedEventRow);
  } catch (error) {
    console.error("Failed to fetch cached events:", error);
    if (opts?.rethrow) {
      throw new DatabaseUnavailableError("Failed to fetch cached events");
    }
    return [];
  } finally {
    if (client) {
      client.release();
    }
  }
}

// Delete cached event by ID
export async function deleteCachedEvent(
  eventId: string,
  kind: number
): Promise<void> {
  const table = getTableForKind(kind);
  if (!table) return;

  const dbPool = getDbPool();
  let client;

  try {
    client = await dbPool.connect();
    await client.query(`DELETE FROM ${table} WHERE id = $1`, [eventId]);
  } catch (error) {
    console.error(`Failed to delete cached event ${eventId}:`, error);
  } finally {
    if (client) {
      client.release();
    }
  }
}

// Delete cached events by IDs across all tables
export async function deleteCachedEventsByIds(
  eventIds: string[]
): Promise<void> {
  if (eventIds.length === 0) return;

  const dbPool = getDbPool();
  let client;

  // All tables that can store events
  const otherTables = [
    "contact_list_events",
    "review_events",
    "report_events",
    "message_events",
    "profile_events",
    "wallet_events",
    "community_events",
    "config_events",
  ];

  try {
    client = await dbPool.connect();
    await client.query("BEGIN");

    // Tombstone the listings first so relays that still hold them cannot
    // re-cache them after this delete.
    const doomedProducts = await client.query<{
      id: string;
      pubkey: string;
      created_at: string | number;
      tags: string[][];
    }>(
      `SELECT id, pubkey, created_at, tags FROM product_events
       WHERE id = ANY($1)`,
      [eventIds]
    );
    for (const row of doomedProducts.rows ?? []) {
      const createdAt = Number(row.created_at);
      await recordProductTombstone(
        client,
        row.pubkey,
        "event",
        row.id,
        createdAt
      );
      const dTag = getProductDTag({ tags: row.tags } as NostrEvent);
      if (dTag) {
        await recordProductTombstone(
          client,
          row.pubkey,
          "address",
          buildProductAddress(row.pubkey, dTag),
          createdAt
        );
      }
    }

    // For product_events: delete by ID, and also remove any versions that are
    // strictly OLDER than the deleted event (same pubkey + d-tag, smaller
    // created_at). This cleans up stale versions without touching a newer
    // version that may already exist (e.g. an edit published before the old
    // one was explicitly removed).
    await client.query(
      `WITH refs AS (
         SELECT
           ref.pubkey,
           ref.created_at,
           d.d_tag
         FROM product_events ref
         CROSS JOIN LATERAL (
           SELECT elem->>1 AS d_tag
           FROM jsonb_array_elements(ref.tags) elem
           WHERE elem->>0 = 'd'
           LIMIT 1
         ) d
         WHERE ref.id = ANY($1)
       )
       DELETE FROM product_events pe
       WHERE pe.id = ANY($1)
         OR EXISTS (
           SELECT 1
           FROM refs
           WHERE pe.kind = 30402
             AND pe.pubkey = refs.pubkey
             AND pe.created_at < refs.created_at
             AND EXISTS (
               SELECT 1
               FROM jsonb_array_elements(pe.tags) elem
               WHERE elem->>0 = 'd'
                 AND elem->>1 = refs.d_tag
             )
         )`,
      [eventIds]
    );

    // For all other tables, delete by ID only
    for (const table of otherTables) {
      await client.query(`DELETE FROM ${table} WHERE id = ANY($1)`, [eventIds]);
    }

    await client.query("COMMIT");
  } catch (error) {
    if (client) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        console.error("Failed to rollback transaction:", rollbackError);
      }
    }
    console.error("Failed to delete cached events:", error);
  } finally {
    if (client) {
      client.release();
    }
  }
}

export async function cachedEventsBelongToPubkey(
  eventIds: string[],
  pubkey: string
): Promise<boolean> {
  if (eventIds.length === 0) return true;

  const uniqueEventIds = Array.from(new Set(eventIds));

  const dbPool = getDbPool();
  let client;

  const eventTables = [
    "product_events",
    "contact_list_events",
    "review_events",
    "message_events",
    "profile_events",
    "wallet_events",
    "community_events",
    "config_events",
  ];

  try {
    client = await dbPool.connect();
    const unionQuery = eventTables
      .map((table) => `SELECT id, pubkey FROM ${table} WHERE id = ANY($1)`)
      .join(" UNION ALL ");

    const result = await client.query<{ id: string; pubkey: string }>(
      unionQuery,
      [uniqueEventIds]
    );

    // Fail closed: every requested ID must exist somewhere in the cache AND
    // every row found for those IDs must belong to the caller. An unknown ID
    // (no row in any table) is treated as not-owned so the route refuses the
    // whole batch instead of silently succeeding.
    const ownedIds = new Set<string>();
    for (const row of result.rows) {
      if (row.pubkey !== pubkey) {
        return false;
      }
      ownedIds.add(row.id);
    }

    return uniqueEventIds.every((id) => ownedIds.has(id));
  } catch (error) {
    console.error("Failed to verify cached event ownership:", error);
    throw error;
  } finally {
    if (client) {
      client.release();
    }
  }
}

// The newest event of every listing address (pubkey, d-tag). On equal
// timestamps the lowest id wins, as in NIP-01.
const LATEST_PRODUCT_PER_LISTING_SQL = `
  SELECT DISTINCT ON (p.pubkey, d.d_tag)
    p.id, p.pubkey, p.created_at, p.kind, p.tags, p.content, p.sig
  FROM product_events p,
  LATERAL (
    SELECT COALESCE(
      (SELECT elem->>1
       FROM jsonb_array_elements(p.tags) elem
       WHERE elem->>0 = 'd'
       LIMIT 1),
      p.id
    ) AS d_tag
  ) d
  WHERE p.kind = 30402
  ORDER BY p.pubkey, d.d_tag, p.created_at DESC, p.id ASC`;

// Fetch all products from database, returning only the latest version per
// (pubkey, d-tag) so that updated or deleted-then-re-listed products never
// show stale duplicates.
export async function fetchAllProductsFromDb(
  limit = 500,
  offset = 0
): Promise<NostrEvent[]> {
  const dbPool = getDbPool();
  let client;

  try {
    client = await dbPool.connect();

    // Inner query: DISTINCT ON (pubkey, d_tag) with ORDER BY created_at DESC
    // selects the single newest event per listing address.
    // Outer query re-sorts by created_at DESC so callers get recent products
    // first, then applies LIMIT/OFFSET for batched pagination. The id
    // tie-break keeps equal-time listings in the same order on every page.
    const result = await client.query(
      `SELECT pe.id, pe.pubkey, pe.created_at, pe.kind,
              pe.tags, pe.content, pe.sig
       FROM (${LATEST_PRODUCT_PER_LISTING_SQL}) pe
       ORDER BY pe.created_at DESC, pe.id ASC
       LIMIT $1 OFFSET $2`,
      [limit, offset]
    );

    return result.rows.map((row) => ({
      id: row.id,
      pubkey: row.pubkey,
      created_at: Number(row.created_at),
      kind: row.kind,
      tags: row.tags,
      content: row.content,
      sig: row.sig,
    }));
  } finally {
    // Errors reach the caller: an empty page would tell the browser the
    // catalogue has ended. The API route logs them and answers 500.
    if (client) {
      client.release();
    }
  }
}

// One page of listings, newest first with the id as tie-break, starting after
// the given listing. Throws on failure, so an error cannot pass for the end of
// the list.
export async function fetchProductPageFromDb(
  limit: number,
  after?: { createdAt: number; id: string }
): Promise<NostrEvent[]> {
  const dbPool = getDbPool();
  let client;

  try {
    client = await dbPool.connect();

    const result = await client.query(
      `SELECT pe.id, pe.pubkey, pe.created_at, pe.kind,
              pe.tags, pe.content, pe.sig
       FROM (${LATEST_PRODUCT_PER_LISTING_SQL}) pe
       ${
         after
           ? "WHERE pe.created_at < $2 OR (pe.created_at = $2 AND pe.id > $3)"
           : ""
       }
       ORDER BY pe.created_at DESC, pe.id ASC
       LIMIT $1`,
      after ? [limit, after.createdAt, after.id] : [limit]
    );

    return result.rows.map(mapCachedEventRow);
  } finally {
    if (client) {
      client.release();
    }
  }
}

// Counts every listing, grouped by (pubkey, d-tag) as in
// fetchAllProductsFromDb but without its row limit.
export async function fetchProductStatsFromDb(options?: {
  rethrow?: boolean;
}): Promise<{
  count: number;
  latestCreatedAt: number;
}> {
  const dbPool = getDbPool();
  let client;

  try {
    client = await dbPool.connect();

    const result = await client.query(
      `SELECT COUNT(DISTINCT (p.pubkey, COALESCE(
                (SELECT elem->>1
                 FROM jsonb_array_elements(p.tags) elem
                 WHERE elem->>0 = 'd'
                 LIMIT 1),
                p.id
              ))) AS count,
              MAX(p.created_at) AS latest_created_at
       FROM product_events p
       WHERE p.kind = 30402`
    );

    return {
      count: Number(result.rows[0].count),
      latestCreatedAt: Number(result.rows[0].latest_created_at ?? 0),
    };
  } catch (error) {
    console.error("Failed to fetch product stats from database:", error);
    if (options?.rethrow) throw error;
    return { count: 0, latestCreatedAt: 0 };
  } finally {
    if (client) {
      client.release();
    }
  }
}

// Fetch all reviews from database
export async function fetchAllReviewsFromDb(): Promise<NostrEvent[]> {
  return fetchCachedEvents(31555);
}

export async function fetchRelevantReportsFromDb(
  productIds: string[],
  profilePubkeys: string[],
  limit = 500
): Promise<NostrEvent[]> {
  if (productIds.length === 0 && profilePubkeys.length === 0) {
    return [];
  }

  const dbPool = getDbPool();
  let client;

  try {
    client = await dbPool.connect();
    const clauses: string[] = [];
    const params: any[] = [];
    let paramIndex = 1;

    if (profilePubkeys.length > 0) {
      clauses.push(`
        EXISTS (
          SELECT 1
          FROM jsonb_array_elements(tags) elem
          WHERE elem->>0 = 'p' AND elem->>1 = ANY($${paramIndex++})
        )
      `);
      params.push(profilePubkeys);
    }

    if (productIds.length > 0) {
      clauses.push(`
        EXISTS (
          SELECT 1
          FROM jsonb_array_elements(tags) elem
          WHERE elem->>0 = 'e' AND elem->>1 = ANY($${paramIndex++})
        )
      `);
      params.push(productIds);
    }

    const boundedLimit = Math.max(1, Math.min(limit, 500));
    params.push(boundedLimit);

    const result = await client.query(
      `SELECT id, pubkey, created_at, kind, tags, content, sig
       FROM report_events
       WHERE ${clauses.join(" OR ")}
       ORDER BY created_at DESC
       LIMIT $${paramIndex}`,
      params
    );

    return result.rows.map((row) => ({
      id: row.id,
      pubkey: row.pubkey,
      created_at: Number(row.created_at),
      kind: row.kind,
      tags: row.tags,
      content: row.content,
      sig: row.sig,
    }));
  } catch (error) {
    console.error("Failed to fetch relevant reports from database:", error);
    return [];
  } finally {
    if (client) client.release();
  }
}

// Fetch all messages from database with read status
export async function fetchAllMessagesFromDb(
  pubkey?: string
): Promise<(NostrEvent & { is_read: boolean })[]> {
  const dbPool = getDbPool();
  let client;

  try {
    client = await dbPool.connect();
    let query = `SELECT id, pubkey, created_at, kind, tags, content, sig, COALESCE(is_read, FALSE) as is_read 
                 FROM message_events WHERE 1=1`;
    const params: any[] = [];
    let paramIndex = 1;

    if (pubkey) {
      query += ` AND EXISTS (SELECT 1 FROM jsonb_array_elements(tags) elem WHERE elem->>0 = 'p' AND elem->>1 = $${paramIndex++})`;
      params.push(pubkey);
    }

    query += " ORDER BY created_at DESC";

    const result = await client.query(query, params);

    return result.rows.map((row) => ({
      ...mapCachedEventRow(row),
      is_read: row.is_read,
    }));
  } catch (error) {
    console.error("Failed to fetch messages from database:", error);
    return [];
  } finally {
    if (client) {
      client.release();
    }
  }
}

// Mark messages as read in database
export async function markMessagesAsRead(
  messageIds: string[],
  pubkey: string
): Promise<void> {
  if (messageIds.length === 0) return;

  const dbPool = getDbPool();
  let client;

  try {
    client = await dbPool.connect();
    await client.query(
      `UPDATE message_events
       SET is_read = TRUE
       WHERE id = ANY($1)
       AND (
         pubkey = $2
         OR EXISTS (
           SELECT 1
           FROM jsonb_array_elements(tags) elem
           WHERE elem->>0 = 'p' AND elem->>1 = $2
         )
       )`,
      [messageIds, pubkey] as any[]
    );
  } catch (error) {
    console.error("Failed to mark messages as read:", error);
  } finally {
    if (client) {
      client.release();
    }
  }
}

// Get unread message count for a user
export async function getUnreadMessageCount(pubkey: string): Promise<number> {
  const dbPool = getDbPool();
  let client;

  try {
    client = await dbPool.connect();
    const result = await client.query(
      `SELECT COUNT(*)
       FROM message_events
       WHERE (
         pubkey = $1
         OR EXISTS (
           SELECT 1
           FROM jsonb_array_elements(tags) elem
           WHERE elem->>0 = 'p' AND elem->>1 = $1
         )
       )
       AND (is_read = FALSE OR is_read IS NULL)`,
      [pubkey]
    );
    return parseInt(result.rows[0].count, 10);
  } catch (error) {
    console.error("Failed to get unread message count:", error);
    return 0;
  } finally {
    if (client) {
      client.release();
    }
  }
}

export type P2pkEscrowOrderRecord = {
  // H(escrow token). Keyed by the token rather than the invoice order id so
  // registrations cannot be squatted by someone who merely saw the order id.
  orderId: string;
  // The order id from the invoice, bound inside the P2PK secret. Null only
  // for rows registered before this column existed.
  invoiceOrderId: string | null;
  buyerNostrPubkey: string;
  sellerNostrPubkey: string;
  sellerCashuPubkey: string;
  buyerCashuPubkey: string;
  arbiterCashuPubkey: string;
  amountSats: number;
  locktime: number;
  tokenHash: string;
  rulingFor: "buyer" | "seller" | null;
};

type P2pkEscrowOrderRegistration = Omit<
  P2pkEscrowOrderRecord,
  "rulingFor" | "invoiceOrderId"
> & { invoiceOrderId: string };

type P2pkEscrowOrderRow = {
  order_id: string;
  invoice_order_id: string | null;
  buyer_nostr_pubkey: string;
  seller_nostr_pubkey: string;
  seller_cashu_pubkey: string;
  buyer_cashu_pubkey: string;
  arbiter_cashu_pubkey: string;
  amount_sats: string | number;
  locktime: string | number;
  token_hash: string;
  ruling_for: "buyer" | "seller" | null;
};

function mapP2pkEscrowOrderRow(row: P2pkEscrowOrderRow): P2pkEscrowOrderRecord {
  return {
    orderId: row.order_id,
    invoiceOrderId: row.invoice_order_id ?? null,
    buyerNostrPubkey: row.buyer_nostr_pubkey,
    sellerNostrPubkey: row.seller_nostr_pubkey,
    sellerCashuPubkey: row.seller_cashu_pubkey,
    buyerCashuPubkey: row.buyer_cashu_pubkey,
    arbiterCashuPubkey: row.arbiter_cashu_pubkey,
    amountSats: Number(row.amount_sats),
    locktime: Number(row.locktime),
    tokenHash: row.token_hash,
    rulingFor: row.ruling_for,
  };
}

function registrationsEqual(
  left: P2pkEscrowOrderRecord,
  right: P2pkEscrowOrderRegistration
): boolean {
  return (
    left.orderId === right.orderId &&
    left.invoiceOrderId === right.invoiceOrderId &&
    left.buyerNostrPubkey === right.buyerNostrPubkey &&
    left.sellerNostrPubkey === right.sellerNostrPubkey &&
    left.sellerCashuPubkey === right.sellerCashuPubkey &&
    left.buyerCashuPubkey === right.buyerCashuPubkey &&
    left.arbiterCashuPubkey === right.arbiterCashuPubkey &&
    left.amountSats === right.amountSats &&
    left.locktime === right.locktime &&
    left.tokenHash === right.tokenHash
  );
}

export async function registerP2pkEscrowOrder(
  registration: P2pkEscrowOrderRegistration
): Promise<"created" | "existing" | "conflict"> {
  const dbPool = await getInitializedDbPool();
  const client = await dbPool.connect();

  try {
    const inserted = await client.query(
      `INSERT INTO p2pk_escrow_orders (
         order_id,
         invoice_order_id,
         buyer_nostr_pubkey,
         seller_nostr_pubkey,
         seller_cashu_pubkey,
         buyer_cashu_pubkey,
         arbiter_cashu_pubkey,
         amount_sats,
         locktime,
         token_hash
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (order_id) DO NOTHING
       RETURNING order_id`,
      [
        registration.orderId,
        registration.invoiceOrderId,
        registration.buyerNostrPubkey,
        registration.sellerNostrPubkey,
        registration.sellerCashuPubkey,
        registration.buyerCashuPubkey,
        registration.arbiterCashuPubkey,
        registration.amountSats,
        registration.locktime,
        registration.tokenHash,
      ]
    );
    if ((inserted.rowCount ?? 0) > 0) return "created";

    const existing = await client.query<P2pkEscrowOrderRow>(
      `SELECT order_id,
              invoice_order_id,
              buyer_nostr_pubkey,
              seller_nostr_pubkey,
              seller_cashu_pubkey,
              buyer_cashu_pubkey,
              arbiter_cashu_pubkey,
              amount_sats,
              locktime,
              token_hash,
              ruling_for
       FROM p2pk_escrow_orders
       WHERE order_id = $1`,
      [registration.orderId]
    );
    const row = existing.rows[0];
    if (!row) return "conflict";
    return registrationsEqual(mapP2pkEscrowOrderRow(row), registration)
      ? "existing"
      : "conflict";
  } finally {
    client.release();
  }
}

export async function getP2pkEscrowOrder(
  orderId: string
): Promise<P2pkEscrowOrderRecord | null> {
  const dbPool = await getInitializedDbPool();
  const client = await dbPool.connect();

  try {
    const result = await client.query<P2pkEscrowOrderRow>(
      `SELECT order_id,
              invoice_order_id,
              buyer_nostr_pubkey,
              seller_nostr_pubkey,
              seller_cashu_pubkey,
              buyer_cashu_pubkey,
              arbiter_cashu_pubkey,
              amount_sats,
              locktime,
              token_hash,
              ruling_for
       FROM p2pk_escrow_orders
       WHERE order_id = $1
       LIMIT 1`,
      [orderId]
    );
    return result.rows[0] ? mapP2pkEscrowOrderRow(result.rows[0]) : null;
  } finally {
    client.release();
  }
}

export async function recordP2pkEscrowRuling(
  orderId: string,
  rulingFor: "buyer" | "seller"
): Promise<"recorded" | "already-recorded" | "conflict" | "not-found"> {
  const dbPool = await getInitializedDbPool();
  const client = await dbPool.connect();

  try {
    await client.query("BEGIN");
    const result = await client.query<{
      ruling_for: "buyer" | "seller" | null;
    }>(
      `SELECT ruling_for
       FROM p2pk_escrow_orders
       WHERE order_id = $1
       FOR UPDATE`,
      [orderId]
    );
    const existingRuling = result.rows[0]?.ruling_for;
    if (result.rows.length === 0) {
      await client.query("COMMIT");
      return "not-found";
    }
    if (existingRuling === rulingFor) {
      await client.query("COMMIT");
      return "already-recorded";
    }
    if (existingRuling) {
      await client.query("COMMIT");
      return "conflict";
    }

    await client.query(
      `UPDATE p2pk_escrow_orders
       SET ruling_for = $2, resolved_at = CURRENT_TIMESTAMP
       WHERE order_id = $1`,
      [orderId, rulingFor]
    );
    await client.query("COMMIT");
    return "recorded";
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Preserve the original database error.
    }
    throw error;
  } finally {
    client.release();
  }
}

/**
 * The commitment written when a Lightning (hold-invoice) escrow order is
 * created.
 *
 * There is no `arbiterNostrPubkey` field on purpose: the arbiter is resolved
 * from configuration inside {@link registerHodlEscrowOrder}, so no caller —
 * now or later — can pick which arbiter a row is bound to.
 */
export type HodlEscrowOrderRegistration = {
  /** sha256 of `preimage`, 32 bytes of hex. Primary key. */
  paymentHash: string;
  /**
   * The settlement secret, stored so the arbiter can settle later. Read
   * back by exactly one function, {@link getHodlEscrowSettlementSecret},
   * which exists only to feed the provider's settleInvoice; no other query
   * in this module selects this column.
   */
  preimage: string;
  /** From the NIP-98-authenticated request, never from a request body. */
  buyerNostrPubkey: string;
  /** From the listing event's signer, never from a request body. */
  sellerNostrPubkey: string;
  invoice: string;
  amountSats: number;
  expiresAt: Date;
  details?: HodlOrderDetails;
};

/**
 * Raised when a hodl escrow commitment is refused before it is attempted,
 * because the arbiter identity is missing or a caller tried to supply one.
 * Distinct from a database failure: nothing was written and nothing was tried.
 */
export class HodlEscrowArbiterConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HodlEscrowArbiterConfigError";
  }
}

/**
 * The fields compared to decide whether a second write of the same payment
 * hash describes the same order.
 *
 * Excludes `preimage` (never read back), `created_at`/`expires_at`
 * (wall-clock, so two writes of an identical order legitimately differ), and
 * `status` (mutates after creation). `invoice` is included and pins the
 * terms: a BOLT-11 payment request encodes its own amount and expiry, so two
 * equal invoice strings cannot disagree about them.
 */
type HodlEscrowOrderIdentityRow = {
  payment_hash: string;
  buyer_nostr_pubkey: string;
  seller_nostr_pubkey: string;
  arbiter_nostr_pubkey: string;
  invoice: string;
  amount_sats: string | number;
};

/**
 * Writes the single commitment row for a hold-invoice escrow order.
 *
 * First-write-wins: `ON CONFLICT DO NOTHING` means an existing row is never
 * overwritten. Re-writing an identical order reports `existing`, so a retry
 * is a no-op; a write that disagrees with the stored row reports `conflict`,
 * which the caller must surface as an error rather than assume its own view
 * of the order won.
 *
 * Callers must have created the hold invoice already. This row is the record
 * of an invoice that exists, so a row must never appear for one that does not.
 *
 * @throws {HodlEscrowArbiterConfigError} if the arbiter pubkey is
 * unconfigured, or if `registration` carries an arbiter pubkey of its own.
 */
export async function registerHodlEscrowOrder(
  registration: HodlEscrowOrderRegistration,
  transactionClient?: PoolClient
): Promise<"created" | "existing" | "conflict"> {
  const arbiterNostrPubkey = getConfiguredArbiterNostrPubkey();
  if (!arbiterNostrPubkey) {
    throw new HodlEscrowArbiterConfigError(
      "Arbiter Nostr pubkey is not configured; refusing to write a hodl escrow commitment"
    );
  }

  // The type has no arbiter field, so this can only fire on an object that
  // smuggled one past the compiler — a request body spread into the
  // registration, say. Rejecting beats ignoring: the caller would otherwise
  // get a success for a row bound to an arbiter it did not ask for.
  const suppliedArbiter = (registration as { arbiterNostrPubkey?: unknown })
    .arbiterNostrPubkey;
  if (suppliedArbiter !== undefined) {
    throw new HodlEscrowArbiterConfigError(
      "Hodl escrow arbiter pubkey comes from configuration and cannot be supplied by the caller"
    );
  }

  const paymentHash = registration.paymentHash.toLowerCase();
  const buyerNostrPubkey = registration.buyerNostrPubkey.toLowerCase();
  const sellerNostrPubkey = registration.sellerNostrPubkey.toLowerCase();

  const client =
    transactionClient ?? (await (await getInitializedDbPool()).connect());

  try {
    // Every column is populated by this one statement: there is no moment at
    // which a row exists without the preimage that settles it, or without the
    // parties it binds.
    const inserted = await client.query(
      `INSERT INTO hodl_escrow_orders (
         payment_hash,
         preimage,
         buyer_nostr_pubkey,
         seller_nostr_pubkey,
         arbiter_nostr_pubkey,
         invoice,
         amount_sats,
         status,
         expires_at,
         order_details
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'open', $8, $9)
       ON CONFLICT (payment_hash) DO NOTHING
       RETURNING payment_hash`,
      [
        paymentHash,
        encryptHodlValue(registration.preimage, paymentHash, "preimage"),
        buyerNostrPubkey,
        sellerNostrPubkey,
        arbiterNostrPubkey,
        registration.invoice,
        registration.amountSats,
        registration.expiresAt,
        registration.details
          ? encryptHodlValue(
              JSON.stringify(registration.details),
              paymentHash,
              "order"
            )
          : null,
      ]
    );
    if ((inserted.rowCount ?? 0) > 0) return "created";

    // Note the column list: the preimage is not selected here, so it cannot
    // reach a caller by way of an equality check.
    const existing = await client.query<HodlEscrowOrderIdentityRow>(
      `SELECT payment_hash,
              buyer_nostr_pubkey,
              seller_nostr_pubkey,
              arbiter_nostr_pubkey,
              invoice,
              amount_sats
       FROM hodl_escrow_orders
       WHERE payment_hash = $1`,
      [paymentHash]
    );
    const row = existing.rows[0];
    // A row that vanished between the two statements is a conflict, not a
    // reason to retry into a race.
    if (!row) return "conflict";

    const matches =
      row.payment_hash === paymentHash &&
      row.buyer_nostr_pubkey === buyerNostrPubkey &&
      row.seller_nostr_pubkey === sellerNostrPubkey &&
      row.arbiter_nostr_pubkey === arbiterNostrPubkey &&
      row.invoice === registration.invoice &&
      Number(row.amount_sats) === registration.amountSats;
    return matches ? "existing" : "conflict";
  } finally {
    if (!transactionClient) client.release();
  }
}

/**
 * The identities a hold-invoice escrow order was bound to when it was created.
 *
 * No preimage field, and the query below does not select that column. Deciding
 * whether an event's author is a party to an order needs to know who the
 * parties are; it never needs the secret that settles the invoice.
 */
export type HodlEscrowOrderParties = {
  paymentHash: string;
  buyerNostrPubkey: string;
  sellerNostrPubkey: string;
  arbiterNostrPubkey: string;
};

type HodlEscrowOrderPartiesRow = Pick<
  HodlEscrowOrderIdentityRow,
  | "payment_hash"
  | "buyer_nostr_pubkey"
  | "seller_nostr_pubkey"
  | "arbiter_nostr_pubkey"
>;

/**
 * Loads the parties committed to a payment hash, or null when no commitment
 * row exists.
 *
 * Null means "no order was ever registered under this payment hash". That is a
 * refusal, not an absent constraint: an unregistered payment hash has no
 * buyer and no arbiter, so nothing can be authorized against it.
 *
 * @throws {DatabaseUnavailableError} when the read could not be performed, so
 * that "we asked and there is no such order" (null, a 404/403 downstream) can
 * never be confused with "we could not ask" (a 503, retry).
 */
export async function getHodlEscrowOrderParties(
  paymentHash: string
): Promise<HodlEscrowOrderParties | null> {
  const normalizedHash = paymentHash.toLowerCase();
  let client;

  try {
    const dbPool = await getInitializedDbPool();
    client = await dbPool.connect();
    // Column list is exhaustive on purpose — no SELECT * anywhere near a table
    // that holds a settlement secret.
    const result = await client.query<HodlEscrowOrderPartiesRow>(
      `SELECT payment_hash,
              buyer_nostr_pubkey,
              seller_nostr_pubkey,
              arbiter_nostr_pubkey
       FROM hodl_escrow_orders
       WHERE payment_hash = $1`,
      [normalizedHash]
    );

    const row = result.rows[0];
    if (!row) return null;

    return {
      paymentHash: row.payment_hash,
      buyerNostrPubkey: row.buyer_nostr_pubkey,
      sellerNostrPubkey: row.seller_nostr_pubkey,
      arbiterNostrPubkey: row.arbiter_nostr_pubkey,
    };
  } catch (error) {
    console.error("Failed to load hodl escrow order parties:", error);
    throw new DatabaseUnavailableError(
      "Failed to load hodl escrow order parties"
    );
  } finally {
    if (client) client.release();
  }
}

/**
 * Reads the settlement secret for an order.
 *
 * This is the one read path in this module that selects `preimage`, and it
 * exists solely so the settle endpoint can hand the secret straight to
 * {@link HodlInvoiceProvider.settleInvoice}. The value it returns releases
 * money: it must never be written to a response body, a log line, or an error
 * message, and it must never be returned to a caller that has not first
 * authorized the settlement against the order's committed buyer.
 *
 * Deliberately NOT folded into {@link getHodlEscrowOrderParties}. Authorizing
 * an event needs the parties and never the secret, so the call that decides
 * *whether* to settle cannot come back holding the means to do it.
 *
 * @returns the preimage, or null when no commitment row exists.
 *
 * @throws {DatabaseUnavailableError} when the read could not be performed.
 * This read happens *before* the provider is asked to settle, so nothing has
 * moved when it fails and a retry is the correct advice — unlike the status
 * write that follows a successful settle, which must never be reported as
 * retryable.
 */
export async function getHodlEscrowSettlementSecret(
  paymentHash: string
): Promise<string | null> {
  const normalizedHash = paymentHash.toLowerCase();
  let client;

  try {
    const dbPool = await getInitializedDbPool();
    client = await dbPool.connect();
    const result = await client.query<{ preimage: string }>(
      `SELECT preimage
       FROM hodl_escrow_orders
       WHERE payment_hash = $1`,
      [normalizedHash]
    );

    const row = result.rows[0];
    if (!row || typeof row.preimage !== "string" || row.preimage.length === 0) {
      return null;
    }
    return decryptHodlValue(row.preimage, normalizedHash, "preimage");
  } catch {
    // The only read in this module that selects `preimage`, and so the only
    // one whose driver error can quote the secret back — a failed query is
    // exactly the case where the row it could not read ends up in the message.
    // Nothing about the caught error is logged or chained onto the throw; the
    // thrown message below is a constant. Callers that want a diagnosable log
    // line have one, via the redacting `describeFailure` in the escrow routes.
    throw new DatabaseUnavailableError(
      "Failed to load the hodl escrow settlement secret"
    );
  } finally {
    if (client) client.release();
  }
}

/**
 * Records that an order's hold invoice has been settled.
 *
 * Call this only *after* the provider's settle succeeded. The row is a record
 * of what the Lightning node did, so the write is unconditional on the current
 * status rather than guarded by a state machine: once the HTLC is settled the
 * funds are gone, and a row still reading `accepted` would be a lie that a
 * later cancel path might act on.
 *
 * @returns "not-found" when no row matched, so the caller can surface a
 * settled invoice whose commitment has vanished instead of reporting success.
 *
 * Deliberately NOT wrapped in {@link DatabaseUnavailableError}, unlike the
 * reads above. By the time this runs the HTLC has settled and the money is
 * gone; a failure here is a row that disagrees with the Lightning node, which
 * needs a human, not the "temporarily unavailable, please try again" that a
 * 503 promises. The raw error propagates and the caller reports a 500.
 */
export async function markHodlEscrowOrderSettled(
  paymentHash: string
): Promise<"settled" | "not-found"> {
  const dbPool = await getInitializedDbPool();
  const client = await dbPool.connect();
  const normalizedHash = paymentHash.toLowerCase();

  try {
    const result = await client.query(
      `UPDATE hodl_escrow_orders
       SET status = 'settled'
       WHERE payment_hash = $1`,
      [normalizedHash]
    );
    if ((result.rowCount ?? 0) > 0) {
      await client.query(
        `UPDATE inventory_reservations
         SET status = 'consumed',
             consumed_at = COALESCE(consumed_at, CURRENT_TIMESTAMP),
             expires_at = NULL,
             updated_at = CURRENT_TIMESTAMP
         WHERE source_type = 'hodl'
           AND source_id = $1
           AND status IN ('reserved', 'consumed', 'expired')`,
        [normalizedHash]
      );
      return "settled";
    }
    return "not-found";
  } finally {
    client.release();
  }
}

/**
 * Records that an order's hold invoice has been cancelled, returning funds to
 * the buyer. Same "call only after the provider confirms" contract as
 * {@link markHodlEscrowOrderSettled}, and the same unconditional write: the
 * row records what the Lightning node did, not what state it thinks it was
 * transitioning from.
 *
 * @returns "not-found" when no row matched, so the caller can surface a
 * cancelled invoice whose commitment has vanished instead of reporting
 * success.
 *
 * Deliberately NOT wrapped in {@link DatabaseUnavailableError}, for the same
 * reason as {@link markHodlEscrowOrderSettled}: the HTLC has already been
 * cancelled when this runs, so a failure is an inconsistency to investigate
 * rather than an outage to retry through.
 */
export async function markHodlEscrowOrderCancelled(
  paymentHash: string
): Promise<"cancelled" | "not-found"> {
  const dbPool = await getInitializedDbPool();
  const client = await dbPool.connect();
  const normalizedHash = paymentHash.toLowerCase();

  try {
    const result = await client.query(
      `UPDATE hodl_escrow_orders
       SET status = 'cancelled'
       WHERE payment_hash = $1`,
      [normalizedHash]
    );
    if ((result.rowCount ?? 0) > 0) {
      await client.query(
        `UPDATE inventory_reservations
         SET status = 'released',
             released_at = COALESCE(released_at, CURRENT_TIMESTAMP),
             updated_at = CURRENT_TIMESTAMP
         WHERE source_type = 'hodl'
           AND source_id = $1
           AND status IN ('reserved', 'consumed')`,
        [normalizedHash]
      );
      return "cancelled";
    }
    return "not-found";
  } finally {
    client.release();
  }
}

/**
 * The lifecycle states a hold-invoice escrow order's `status` column can
 * hold. Kept local to this module rather than imported from
 * utils/lightning/hodl-invoice-provider.ts, on the same reasoning as the rest
 * of this file's hodl escrow section: nothing here reaches into the
 * Lightning provider layer.
 */
export type HodlEscrowOrderStatus =
  "open" | "accepted" | "settled" | "cancelled";

/**
 * Reads the current status of a hold-invoice escrow order.
 *
 * @returns null when no commitment row exists.
 *
 * @throws {DatabaseUnavailableError} when the read could not be performed, so
 * an outage cannot pass for "this order has no status".
 */
export async function getHodlEscrowOrderStatus(
  paymentHash: string
): Promise<HodlEscrowOrderStatus | null> {
  const normalizedHash = paymentHash.toLowerCase();
  let client;

  try {
    const dbPool = await getInitializedDbPool();
    client = await dbPool.connect();
    const result = await client.query<{ status: HodlEscrowOrderStatus }>(
      `SELECT status
       FROM hodl_escrow_orders
       WHERE payment_hash = $1`,
      [normalizedHash]
    );
    return result.rows[0]?.status ?? null;
  } catch (error) {
    console.error("Failed to load hodl escrow order status:", error);
    throw new DatabaseUnavailableError(
      "Failed to load hodl escrow order status"
    );
  } finally {
    if (client) client.release();
  }
}

/**
 * Every status transition {@link updateHodlEscrowOrderStatusIfAdvancing} will
 * actually write. `settled` and `cancelled` map to an empty set: once a row
 * reaches either, nothing — including a stale provider read claiming
 * `open` — can move it anywhere else.
 */
const HODL_ADVANCING_TRANSITIONS: Record<
  HodlEscrowOrderStatus,
  ReadonlySet<HodlEscrowOrderStatus>
> = {
  open: new Set(["accepted", "settled", "cancelled"]),
  accepted: new Set(["settled", "cancelled"]),
  settled: new Set(),
  cancelled: new Set(),
};

/**
 * Moves a hold-invoice escrow order's status forward to `newStatus`, or
 * leaves it untouched if that would not be a forward move.
 *
 * This is the one place that enforces the lifecycle's direction. Row-locked
 * inside a transaction rather than a bare `UPDATE ... WHERE status = ...`, so
 * that two concurrent syncs reading the same stale row cannot both decide a
 * transition is legal and race to apply it — the second transaction blocks on
 * the `FOR UPDATE` lock and re-checks the (by then updated) status before
 * writing anything.
 *
 * @returns the row's status after this call — `newStatus` if the transition
 * was applied, the unchanged current status if it was not a legal forward
 * move (including "already `newStatus`"), or "not-found" if no row matched.
 *
 * `open` -> `accepted` also stamps `accepted_at` with the current time, in
 * this same statement rather than a follow-up write: it is the one moment
 * that transition happens, and folding it into the same UPDATE means there
 * is never a window where `status = 'accepted'` is visible with
 * `accepted_at` still null. No other transition touches the column.
 *
 * `CURRENT_TIMESTAMP` is itself a `timestamptz`, so against the TIMESTAMPTZ
 * column it stores the current instant with no narrowing coercion — nothing
 * here depends on the session's TimeZone setting.
 */
export async function updateHodlEscrowOrderStatusIfAdvancing(
  paymentHash: string,
  newStatus: HodlEscrowOrderStatus
): Promise<HodlEscrowOrderStatus | "not-found"> {
  const normalizedHash = paymentHash.toLowerCase();
  const dbPool = await getInitializedDbPool();
  const client = await dbPool.connect();

  try {
    await client.query("BEGIN");
    const result = await client.query<{ status: HodlEscrowOrderStatus }>(
      `SELECT status
       FROM hodl_escrow_orders
       WHERE payment_hash = $1
       FOR UPDATE`,
      [normalizedHash]
    );
    const row = result.rows[0];
    if (!row) {
      await client.query("COMMIT");
      return "not-found";
    }

    const currentStatus = row.status;
    if (!HODL_ADVANCING_TRANSITIONS[currentStatus].has(newStatus)) {
      await client.query("COMMIT");
      return currentStatus;
    }

    if (currentStatus === "open" && newStatus === "accepted") {
      await client.query(
        `UPDATE hodl_escrow_orders
         SET status = $2, accepted_at = CURRENT_TIMESTAMP
         WHERE payment_hash = $1`,
        [normalizedHash, newStatus]
      );
    } else {
      await client.query(
        `UPDATE hodl_escrow_orders
         SET status = $2
         WHERE payment_hash = $1`,
        [normalizedHash, newStatus]
      );
    }
    if (newStatus === "accepted" || newStatus === "settled") {
      await client.query(
        `UPDATE inventory_reservations
         SET status = 'consumed',
             consumed_at = COALESCE(consumed_at, CURRENT_TIMESTAMP),
             expires_at = NULL,
             updated_at = CURRENT_TIMESTAMP
         WHERE source_type = 'hodl'
           AND source_id = $1
           AND status IN ('reserved', 'consumed', 'expired')`,
        [normalizedHash]
      );
    } else if (newStatus === "cancelled") {
      await client.query(
        `UPDATE inventory_reservations
         SET status = 'released',
             released_at = COALESCE(released_at, CURRENT_TIMESTAMP),
             updated_at = CURRENT_TIMESTAMP
         WHERE source_type = 'hodl'
           AND source_id = $1
           AND status IN ('reserved', 'consumed')`,
        [normalizedHash]
      );
    }
    await client.query("COMMIT");
    return newStatus;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Preserve the original database error.
    }
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Payment hashes of every hold-invoice escrow order still in a non-terminal
 * state (`open` or `accepted`).
 *
 * Feeds the batch sync sweep: a row that has already reached `settled` or
 * `cancelled` never needs to be checked against the provider again, since
 * {@link updateHodlEscrowOrderStatusIfAdvancing} would refuse to move it
 * regardless.
 */
export async function listPendingHodlEscrowOrderPaymentHashes(): Promise<
  string[]
> {
  const dbPool = await getInitializedDbPool();
  const client = await dbPool.connect();

  try {
    const result = await client.query<{ payment_hash: string }>(
      `SELECT payment_hash
       FROM hodl_escrow_orders
       WHERE status IN ('open', 'accepted')`
    );
    return result.rows.map((row) => row.payment_hash);
  } finally {
    client.release();
  }
}

/**
 * The fields {@link evaluateHodlDisputeActionability} in
 * utils/nostr/hodl-dispute-actionability.ts needs to tell who filed a
 * dispute and, if it was the seller, how long the buyer's payment has been
 * held. No `arbiterNostrPubkey` and no `status` — this is a narrower cut than
 * {@link HodlEscrowOrderParties} for exactly the one caller that needs
 * `acceptedAt` alongside the parties.
 */
export type HodlEscrowOrderDisputeContext = {
  buyerNostrPubkey: string;
  sellerNostrPubkey: string;
  /**
   * Null until status first transitions open -> accepted; see the column
   * comment in db/schema.sql. An absolute instant, because the column is
   * TIMESTAMPTZ — node-postgres parses the offset the server sends rather
   * than reinterpreting bare digits in the local zone.
   */
  acceptedAt: Date | null;
};

/**
 * Loads the parties and acceptance timing committed to a payment hash, or
 * null when no commitment row exists.
 *
 * @throws {DatabaseUnavailableError} when the read could not be performed.
 * The caller decides whether a dispute is actionable; an outage returning
 * null here would read as "no such order" and answer that question wrongly.
 */
export async function getHodlEscrowOrderDisputeContext(
  paymentHash: string
): Promise<HodlEscrowOrderDisputeContext | null> {
  const normalizedHash = paymentHash.toLowerCase();
  let client;

  try {
    const dbPool = await getInitializedDbPool();
    client = await dbPool.connect();
    const result = await client.query<{
      buyer_nostr_pubkey: string;
      seller_nostr_pubkey: string;
      accepted_at: Date | null;
    }>(
      `SELECT buyer_nostr_pubkey,
              seller_nostr_pubkey,
              accepted_at
       FROM hodl_escrow_orders
       WHERE payment_hash = $1`,
      [normalizedHash]
    );

    const row = result.rows[0];
    if (!row) return null;

    return {
      buyerNostrPubkey: row.buyer_nostr_pubkey,
      sellerNostrPubkey: row.seller_nostr_pubkey,
      acceptedAt: row.accepted_at,
    };
  } catch (error) {
    console.error("Failed to load hodl escrow dispute context:", error);
    throw new DatabaseUnavailableError(
      "Failed to load hodl escrow dispute context"
    );
  } finally {
    if (client) client.release();
  }
}

export type OrderParticipantsRegistration = {
  orderId: string;
  buyerPubkey: string;
  sellerPubkey: string;
  productAddress: string;
};

type OrderParticipantsRow = {
  buyer_pubkey: string;
  seller_pubkey: string;
  product_address: string;
};

// First write wins. Repeating the same registration is a no-op so clients
// can retry; any different claim for an existing order id is a conflict and
// never overwrites the stored participants.
export async function registerOrderParticipants(
  registration: OrderParticipantsRegistration
): Promise<"created" | "existing" | "conflict"> {
  const dbPool = await getInitializedDbPool();
  const client = await dbPool.connect();

  try {
    // An order id that already has cached order messages belongs to an order
    // placed before this record existed (a real checkout registers before the
    // id leaves the buyer's device, and messages only get an order id through
    // update-order-status, which needs a registered order). Registering it now
    // could pair a status the seller set back then with a product of the
    // buyer's choosing, so it is refused and comes back as a conflict below.
    const inserted = await client.query(
      `INSERT INTO order_participants (
         order_id,
         buyer_pubkey,
         seller_pubkey,
         product_address
       )
       SELECT $1, $2, $3, $4
       WHERE NOT EXISTS (
         SELECT 1 FROM message_events WHERE order_id = $1
       )
       ON CONFLICT (order_id) DO NOTHING
       RETURNING order_id`,
      [
        registration.orderId,
        registration.buyerPubkey,
        registration.sellerPubkey,
        registration.productAddress,
      ]
    );
    if ((inserted.rowCount ?? 0) > 0) return "created";

    const existing = await client.query<OrderParticipantsRow>(
      `SELECT buyer_pubkey, seller_pubkey, product_address
       FROM order_participants
       WHERE order_id = $1`,
      [registration.orderId]
    );
    const row = existing.rows[0];
    if (!row) return "conflict";
    return row.buyer_pubkey === registration.buyerPubkey &&
      row.seller_pubkey === registration.sellerPubkey &&
      row.product_address === registration.productAddress
      ? "existing"
      : "conflict";
  } finally {
    client.release();
  }
}

export type OrderParticipantsSource =
  "order_participants" | "mcp_orders" | "legacy_message_tags";

export type OrderParticipants = {
  buyerPubkey: string;
  sellerPubkey: string;
  source: OrderParticipantsSource;
};

// Pre-order_participants behaviour, kept only for orders placed before that
// table existed. Message tags are written by whoever sends the message, so
// this is not trustworthy; the cached_at cutoff (server clock) stops it from
// resolving any order whose messages arrived after the table was introduced.
async function getLegacyOrderParticipants(
  client: PoolClient,
  orderIds: string[]
): Promise<Map<string, OrderParticipants>> {
  const result = await client.query<{ order_id: string; tags: string[][] }>(
    `SELECT order_id, tags
     FROM message_events
     WHERE order_id = ANY($1)
       AND cached_at < (
         SELECT reached_at
         FROM schema_milestones
         WHERE name = 'order_participants'
       )
     ORDER BY created_at DESC`,
    [orderIds]
  );

  const found = new Map<
    string,
    { buyerPubkey: string | null; sellerPubkey: string | null }
  >();

  for (const row of result.rows) {
    const current = found.get(row.order_id) ?? {
      buyerPubkey: null,
      sellerPubkey: null,
    };
    const tags = Array.isArray(row.tags) ? row.tags : [];

    if (!current.buyerPubkey) {
      const buyerTag = tags.find((tag) => tag[0] === "b");
      if (buyerTag?.[1]) {
        current.buyerPubkey = buyerTag[1];
      }
    }

    if (!current.sellerPubkey) {
      const itemTag = tags.find((tag) => tag[0] === "item");
      const productAddress =
        tags.find((tag) => tag[0] === "a")?.[1] || itemTag?.[1];
      const addressParts = productAddress?.split(":");
      if (addressParts && addressParts.length >= 2 && addressParts[1]) {
        current.sellerPubkey = addressParts[1];
      }
    }

    found.set(row.order_id, current);
  }

  const participants = new Map<string, OrderParticipants>();
  for (const [orderId, { buyerPubkey, sellerPubkey }] of found) {
    if (buyerPubkey && sellerPubkey) {
      participants.set(orderId, {
        buyerPubkey,
        sellerPubkey,
        source: "legacy_message_tags",
      });
    }
  }
  return participants;
}

// Resolves buyer/seller from records written by authenticated server code.
// p2pk_escrow_orders is not a source, because its invoice_order_id is neither
// unique nor bound to the real buyer. With includeLegacy, orders that have no
// record at all fall back to the legacy lookup above; orders whose records
// disagree stay unresolved either way. Unresolved orders are absent from the
// returned map.
export async function getOrderParticipantsForOrders(
  orderIds: string[],
  options: { includeLegacy: boolean }
): Promise<Map<string, OrderParticipants>> {
  const participants = new Map<string, OrderParticipants>();
  if (orderIds.length === 0) return participants;

  let client;

  try {
    const dbPool = await getInitializedDbPool();
    client = await dbPool.connect();
    const result = await client.query<{
      order_id: string;
      source: OrderParticipantsSource;
      buyer_pubkey: string;
      seller_pubkey: string;
    }>(
      `SELECT order_id, 'order_participants' AS source, buyer_pubkey, seller_pubkey
       FROM order_participants
       WHERE order_id = ANY($1)
       UNION ALL
       SELECT order_id, 'mcp_orders' AS source, buyer_pubkey, seller_pubkey
       FROM mcp_orders
       WHERE order_id = ANY($1)
       ORDER BY order_id, source DESC`,
      [orderIds]
    );

    const conflicted = new Set<string>();
    for (const row of result.rows) {
      if (conflicted.has(row.order_id)) continue;

      const existing = participants.get(row.order_id);
      if (!existing) {
        participants.set(row.order_id, {
          buyerPubkey: row.buyer_pubkey,
          sellerPubkey: row.seller_pubkey,
          source: row.source,
        });
        continue;
      }

      if (
        existing.buyerPubkey !== row.buyer_pubkey ||
        existing.sellerPubkey !== row.seller_pubkey
      ) {
        console.warn(
          `Order ${row.order_id} has conflicting participant records; leaving it unresolved.`
        );
        participants.delete(row.order_id);
        conflicted.add(row.order_id);
      }
    }

    if (options.includeLegacy) {
      const unrecorded = orderIds.filter(
        (orderId) => !participants.has(orderId) && !conflicted.has(orderId)
      );
      if (unrecorded.length > 0) {
        const legacy = await getLegacyOrderParticipants(client, unrecorded);
        for (const [orderId, legacyParticipants] of legacy) {
          participants.set(orderId, legacyParticipants);
        }
      }
    }

    return participants;
  } catch (error) {
    console.error("Failed to get order participants:", error);
    throw error;
  } finally {
    if (client) {
      client.release();
    }
  }
}

export async function getOrderParticipants(
  orderId: string
): Promise<OrderParticipants | null> {
  const participants = await getOrderParticipantsForOrders([orderId], {
    includeLegacy: true,
  });
  return participants.get(orderId) ?? null;
}

// Update order status in database
export async function updateOrderStatus(
  orderId: string,
  status: string,
  pubkey: string,
  messageId?: string
): Promise<void> {
  const dbPool = getDbPool();
  let client;

  try {
    client = await dbPool.connect();

    if (messageId) {
      await client.query(
        `UPDATE message_events
         SET order_status = $1,
             order_id = $3
         WHERE id = $2
         AND (order_id IS NULL OR order_id = $3)
         AND (
           pubkey = $4
           OR EXISTS (
             SELECT 1
             FROM jsonb_array_elements(tags) elem
             WHERE elem->>0 = 'p' AND elem->>1 = $4
           )
         )`,
        [status, messageId, orderId, pubkey]
      );
    }

    await client.query(
      `UPDATE message_events
       SET order_status = $1
       WHERE order_id = $2
       AND (
         pubkey = $3
         OR EXISTS (
           SELECT 1
           FROM jsonb_array_elements(tags) elem
           WHERE elem->>0 = 'p' AND elem->>1 = $3
         )
       )`,
      [status, orderId, pubkey]
    );
  } catch (error) {
    console.error("Failed to update order status:", error);
  } finally {
    if (client) {
      client.release();
    }
  }
}

// Get order statuses from database
export async function getOrderStatuses(
  orderIds: string[]
): Promise<Record<string, string>> {
  if (orderIds.length === 0) return {};

  const dbPool = getDbPool();
  let client;

  try {
    client = await dbPool.connect();

    const result = await client.query(
      `SELECT DISTINCT ON (order_id) order_id, order_status 
       FROM message_events 
       WHERE order_id = ANY($1) AND order_status IS NOT NULL
       ORDER BY order_id, created_at DESC`,
      [orderIds]
    );

    const statuses: Record<string, string> = {};
    for (const row of result.rows) {
      if (row.order_id && row.order_status) {
        statuses[row.order_id] = row.order_status;
      }
    }

    return statuses;
  } catch (error) {
    console.error("Failed to get order statuses:", error);
    return {};
  } finally {
    if (client) {
      client.release();
    }
  }
}

// The furthest status on any message of the order. Each side's status write
// only reaches the messages it sent or received, so the newest message can
// still show a status the other side has already moved past (e.g. a seller's
// "confirmed" after the buyer canceled on their own message). Errors are
// thrown so callers guarding a status change fail closed.
export async function getHighestOrderStatus(
  orderId: string
): Promise<string | undefined> {
  const dbPool = getDbPool();
  let client;

  try {
    client = await dbPool.connect();
    const result = await client.query(
      `SELECT DISTINCT order_status
       FROM message_events
       WHERE order_id = $1 AND order_status IS NOT NULL`,
      [orderId]
    );

    let highest: string | undefined;
    for (const row of result.rows) {
      if (
        getOrderStatusPriority(row.order_status) >
        getOrderStatusPriority(highest)
      ) {
        highest = row.order_status;
      }
    }
    return highest;
  } finally {
    if (client) {
      client.release();
    }
  }
}

// Reviewers of the listing `30402:<merchantPubkey>:<d>` whose purchase of it
// rests only on records the reviewer cannot write:
// - the reviewer has a cached review of this listing (so nobody can ask about
//   a pubkey that never publicly reviewed it), and is not the merchant;
// - an order_participants row names them as the buyer of this listing from
//   this merchant (first write wins, never updated);
// - the merchant set that order to shipped or completed: only rows the
//   merchant's own status writes reach (pubkey or p tag = merchant) count,
//   and a buyer's cancel on any row of the order removes it. MCP orders count
//   when their server-written mcp_orders row is shipped or delivered.
// Tags inside the review event itself are never trusted.
//
// Known limitations:
// - A seller can badge their own fake review by buying with a second key.
// - product_address on an order_participants row is the buyer's claim at
//   checkout and is never compared with what the seller shipped. A buyer with
//   a modified client and a real, shipped order from this seller could record
//   it as another product of the same seller. It cannot reach another seller,
//   and MCP orders are unaffected (their address is derived on the server).
export async function getVerifiedReviewers(
  merchantPubkey: string,
  d: string
): Promise<string[]> {
  const productAddress = `30402:${merchantPubkey}:${d}`;
  const dbPool = await getInitializedDbPool();
  const client = await dbPool.connect();

  try {
    const result = await client.query<{ pubkey: string }>(
      `SELECT DISTINCT r.pubkey
       FROM review_events r
       JOIN order_participants op
         ON op.buyer_pubkey = r.pubkey
        AND op.seller_pubkey = $1
        AND op.product_address = $2
       WHERE r.tags @> $3::jsonb
         AND r.pubkey <> $1
         AND (
           (
             EXISTS (
               SELECT 1 FROM message_events me
               WHERE me.order_id = op.order_id
                 AND me.order_status IN ('shipped', 'completed')
                 AND (
                   me.pubkey = op.seller_pubkey
                   OR me.tags @> jsonb_build_array(
                     jsonb_build_array('p', op.seller_pubkey)
                   )
                 )
             )
             AND NOT EXISTS (
               SELECT 1 FROM message_events me
               WHERE me.order_id = op.order_id
                 AND me.order_status = 'canceled'
             )
           )
           OR EXISTS (
             SELECT 1 FROM mcp_orders mo
             WHERE mo.order_id = op.order_id
               AND mo.buyer_pubkey = op.buyer_pubkey
               AND mo.seller_pubkey = op.seller_pubkey
               AND mo.order_status IN ('shipped', 'delivered')
           )
         )
       ORDER BY r.pubkey
       LIMIT 1000`,
      [
        merchantPubkey,
        productAddress,
        buildReviewDTagFilter(`a:${productAddress}`),
      ]
    );
    return result.rows.map((row) => row.pubkey);
  } finally {
    client.release();
  }
}

// The cached seller replies (kind 1111) to the cached reviews of one listing.
// Only events signed by the listing's seller, whose root (`A`) is the address
// of a review of this listing by someone else, and that are comments on a
// review (`K` = 31555). The client checks every rule again (signature,
// top-level, deletions), so this only narrows the rows; it never decides
// what is shown.
export async function fetchReviewRepliesFromDb(
  merchantPubkey: string,
  d: string
): Promise<NostrEvent[]> {
  const reviewDTag = `a:30402:${merchantPubkey}:${d}`;
  const dbPool = await getInitializedDbPool();
  const client = await dbPool.connect();

  try {
    const result = await client.query(
      `SELECT c.id, c.pubkey, c.created_at, c.kind, c.tags, c.content, c.sig
       FROM community_events c
       WHERE c.kind = 1111
         AND c.pubkey = $1
         AND c.tags @> '[["K","31555"]]'::jsonb
         AND EXISTS (
           SELECT 1 FROM review_events r
           WHERE r.tags @> $3::jsonb
             AND r.pubkey <> $1
             AND c.tags @> jsonb_build_array(
               jsonb_build_array('A', '31555:' || r.pubkey || ':' || $2::text)
             )
         )
       ORDER BY c.created_at DESC, c.id ASC
       LIMIT 500`,
      [merchantPubkey, reviewDTag, buildReviewDTagFilter(reviewDTag)]
    );
    return result.rows.map(mapCachedEventRow);
  } finally {
    client.release();
  }
}

export async function fetchAllProfilesFromDb(
  scope?: ProfileCacheScope
): Promise<NostrEvent[]> {
  const dbPool = getDbPool();
  let client;

  try {
    client = await dbPool.connect();
    const query = `SELECT id, pubkey, created_at, kind, tags, content, sig
                   FROM profile_events
                   ${scope ? "WHERE kind = $1 AND pubkey = ANY($2::text[])" : ""}
                   ORDER BY created_at DESC`;

    const result = scope
      ? await client.query(query, [scope.kind, scope.pubkeys])
      : await client.query(query);

    return result.rows.map((row) => ({
      id: row.id,
      pubkey: row.pubkey,
      created_at: Number(row.created_at),
      kind: row.kind,
      tags: row.tags,
      content: row.content,
      sig: row.sig,
    }));
  } catch (error) {
    console.error("Failed to fetch profiles from database:", error);
    return [];
  } finally {
    if (client) {
      client.release();
    }
  }
}

// Fetch wallet events from database
export async function fetchAllWalletEventsFromDb(
  pubkey: string
): Promise<NostrEvent[]> {
  const dbPool = getDbPool();
  let client;

  try {
    client = await dbPool.connect();
    const query = `SELECT id, pubkey, created_at, kind, tags, content, sig 
                   FROM wallet_events 
                   WHERE pubkey = $1
                   ORDER BY created_at DESC`;

    const result = await client.query(query, [pubkey]);

    return result.rows.map((row) => ({
      id: row.id,
      pubkey: row.pubkey,
      created_at: Number(row.created_at),
      kind: row.kind,
      tags: row.tags,
      content: row.content,
      sig: row.sig,
    }));
  } catch (error) {
    console.error("Failed to fetch wallet events from database:", error);
    return [];
  } finally {
    if (client) {
      client.release();
    }
  }
}

// Fetch all communities from database
export async function fetchAllCommunitiesFromDb(): Promise<NostrEvent[]> {
  return fetchCachedEvents(34550);
}

// Fetch relay config events from database
export async function fetchRelayConfigFromDb(
  pubkey: string
): Promise<NostrEvent[]> {
  return fetchCachedEvents(10002, { pubkey });
}

// Fetch blossom server config from database
export async function fetchBlossomConfigFromDb(
  pubkey: string
): Promise<NostrEvent[]> {
  return fetchCachedEvents(10063, { pubkey });
}

// Fetch buyer P2PK escrow records from database
export async function fetchEscrowRecordsFromDb(
  pubkey: string
): Promise<NostrEvent[]> {
  return fetchCachedEvents(30406, { pubkey });
}

// Add discount code
export async function addDiscountCode(
  code: string,
  pubkey: string,
  discountPercentage: number,
  expiration?: number
): Promise<void> {
  const dbPool = getDbPool();
  let client;

  const normalizedCode = normalizeDiscountCode(code);

  try {
    client = await dbPool.connect();
    await client.query("BEGIN");
    // Codes saved before normalization may be in another case; replace them
    // so the seller does not end up with two spellings of the same code.
    await client.query(
      `DELETE FROM discount_codes WHERE UPPER(code) = $1 AND pubkey = $2 AND code <> $1`,
      [normalizedCode, pubkey]
    );
    const query = {
      text: `INSERT INTO discount_codes (code, pubkey, discount_percentage, expiration)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (code, pubkey) DO UPDATE SET
               discount_percentage = EXCLUDED.discount_percentage,
               expiration = EXCLUDED.expiration`,
      values: [
        normalizedCode,
        pubkey,
        discountPercentage,
        expiration ?? null,
      ] as any[],
    };
    await client.query(query);
    await client.query("COMMIT");
  } catch (error) {
    if (client) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        console.error("Failed to rollback transaction:", rollbackError);
      }
    }
    console.error("Failed to add discount code:", error);
    throw error;
  } finally {
    if (client) {
      client.release();
    }
  }
}

// Get discount codes for a merchant
export async function getDiscountCodesByPubkey(pubkey: string): Promise<
  Array<{
    code: string;
    discount_percentage: number;
    expiration: number | null;
  }>
> {
  const dbPool = getDbPool();
  let client;

  try {
    client = await dbPool.connect();
    const result = await client.query(
      `SELECT code, discount_percentage, expiration FROM discount_codes WHERE pubkey = $1 ORDER BY created_at DESC`,
      [pubkey]
    );
    return result.rows.map((row) => ({
      code: row.code,
      discount_percentage: Number(row.discount_percentage),
      expiration: row.expiration === null ? null : Number(row.expiration),
    }));
  } catch (error) {
    console.error("Failed to fetch discount codes:", error);
    return [];
  } finally {
    if (client) {
      client.release();
    }
  }
}

// Validate and get discount code
export async function validateDiscountCode(
  code: string,
  pubkey: string,
  opts?: DbFetchOptions
): Promise<{ valid: boolean; discount_percentage?: number }> {
  const dbPool = getDbPool();
  let client;

  try {
    client = await dbPool.connect();
    const result = await client.query(
      // UPPER(code) also matches codes saved in lower case before normalization.
      `SELECT discount_percentage, expiration FROM discount_codes
       WHERE UPPER(code) = $1 AND pubkey = $2
       ORDER BY (code = $1) DESC LIMIT 1`,
      [normalizeDiscountCode(code), pubkey]
    );

    if (result.rows.length === 0) {
      return { valid: false };
    }

    const { discount_percentage, expiration } = result.rows[0];

    // Check if code is expired
    if (expiration && Date.now() / 1000 > expiration) {
      return { valid: false };
    }

    return { valid: true, discount_percentage: Number(discount_percentage) };
  } catch (error) {
    console.error("Failed to validate discount code:", error);
    if (opts?.rethrow) {
      throw new DatabaseUnavailableError("Failed to validate discount code");
    }
    return { valid: false };
  } finally {
    if (client) {
      client.release();
    }
  }
}

// Delete discount code
export async function deleteDiscountCode(
  code: string,
  pubkey: string
): Promise<void> {
  const dbPool = getDbPool();
  let client;

  try {
    client = await dbPool.connect();
    await client.query(
      `DELETE FROM discount_codes WHERE UPPER(code) = $1 AND pubkey = $2`,
      [normalizeDiscountCode(code), pubkey]
    );
  } catch (error) {
    console.error("Failed to delete discount code:", error);
    throw error;
  } finally {
    if (client) {
      client.release();
    }
  }
}

// Marketplace stats: listing count + distinct seller count
export async function fetchMarketplaceStats(): Promise<{
  listingCount: number;
  sellerCount: number;
}> {
  const dbPool = getDbPool();
  let client;
  try {
    client = await dbPool.connect();
    const result = await client.query<{
      listing_count: string;
      seller_count: string;
    }>(
      `SELECT COUNT(*) AS listing_count, COUNT(DISTINCT pubkey) AS seller_count FROM product_events`
    );
    const row = result.rows[0];
    return {
      listingCount: parseInt(row?.listing_count ?? "0", 10) || 0,
      sellerCount: parseInt(row?.seller_count ?? "0", 10) || 0,
    };
  } catch (err) {
    console.error("fetchMarketplaceStats error:", err);
    return { listingCount: 0, sellerCount: 0 };
  } finally {
    if (client) client.release();
  }
}

// Close the database pool
export async function closeDbPool(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = null;
  }
}

export function profileNameToSlug(name: string): string {
  if (!name) return "";
  return name
    .trim()
    .replace(/[#?&\/\\%=+<>{}|^~\[\]`@!$*()"';:,]/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

/**
 * Raised (only when callers opt in via `{ rethrow: true }`) when a DB read
 * fails for infrastructure reasons. Lets payment-critical API routes return
 * 503 instead of misreporting a transient outage as a 404 "not found".
 * Default behavior (swallow + return null) is preserved for SSR/OG callers
 * that intentionally degrade to "no data".
 */
export class DatabaseUnavailableError extends Error {
  constructor(message = "Database unavailable") {
    super(message);
    this.name = "DatabaseUnavailableError";
  }
}

export type DbFetchOptions = {
  rethrow?: boolean;
};

export async function fetchProductByIdFromDb(
  id: string,
  opts?: DbFetchOptions
): Promise<NostrEvent | null> {
  const dbPool = getDbPool();
  let client;
  try {
    client = await dbPool.connect();
    const result = await client.query(
      `SELECT id, pubkey, created_at, kind, tags, content, sig
       FROM product_events WHERE id = $1 LIMIT 1`,
      [id]
    );
    if (result.rows.length === 0) return null;
    const row = result.rows[0];
    return {
      id: row.id,
      pubkey: row.pubkey,
      created_at: Number(row.created_at),
      kind: row.kind,
      tags: row.tags,
      content: row.content,
      sig: row.sig,
    };
  } catch (error) {
    console.error("Failed to fetch product by id:", error);
    if (opts?.rethrow) {
      throw new DatabaseUnavailableError("Failed to fetch product by id");
    }
    return null;
  } finally {
    if (client) client.release();
  }
}

export async function fetchProductByDTagAndPubkey(
  dTag: string,
  pubkey: string,
  opts?: DbFetchOptions
): Promise<NostrEvent | null> {
  const dbPool = getDbPool();
  let client;
  try {
    client = await dbPool.connect();
    const result = await client.query(
      `SELECT id, pubkey, created_at, kind, tags, content, sig
       FROM product_events
       WHERE pubkey = $1
         AND EXISTS (
           SELECT 1 FROM jsonb_array_elements(tags) t
           WHERE t->>0 = 'd' AND t->>1 = $2
         )
       ORDER BY created_at DESC, id ASC LIMIT 1`,
      [pubkey, dTag]
    );
    if (result.rows.length === 0) return null;
    const row = result.rows[0];
    return {
      id: row.id,
      pubkey: row.pubkey,
      created_at: Number(row.created_at),
      kind: row.kind,
      tags: row.tags,
      content: row.content,
      sig: row.sig,
    };
  } catch (error) {
    console.error("Failed to fetch product by d-tag and pubkey:", error);
    if (opts?.rethrow) {
      throw new DatabaseUnavailableError(
        "Failed to fetch product by d-tag and pubkey"
      );
    }
    return null;
  } finally {
    if (client) client.release();
  }
}

export async function fetchProductByListingSlug(
  slug: string
): Promise<NostrEvent | null> {
  const dbPool = getDbPool();
  let client;
  try {
    client = await dbPool.connect();
    const result = await client.query(
      `SELECT id, pubkey, created_at, kind, tags, content, sig
       FROM product_events
       WHERE EXISTS (
         SELECT 1 FROM jsonb_array_elements(tags) t WHERE t->>0 = 'title'
       )
       ORDER BY created_at DESC`
    );
    const matchingRow = findListingBySlug(
      slug,
      result.rows
        .map((row) => {
          const tags: string[][] = row.tags;
          const titleTag = tags.find((t) => t[0] === "title");
          const title = titleTag?.[1];

          if (!title) {
            return null;
          }

          return {
            row,
            id: row.id,
            pubkey: row.pubkey,
            title,
          };
        })
        .filter(
          (
            candidate
          ): candidate is {
            row: (typeof result.rows)[number];
            id: string;
            pubkey: string;
            title: string;
          } => candidate !== null
        )
    );

    if (!matchingRow) return null;

    const row = matchingRow.row;
    return {
      id: row.id,
      pubkey: row.pubkey,
      created_at: Number(row.created_at),
      kind: row.kind,
      tags: row.tags,
      content: row.content,
      sig: row.sig,
    };
  } catch (error) {
    console.error("Failed to fetch product by listing slug:", error);
    return null;
  } finally {
    if (client) client.release();
  }
}

export async function fetchShopProfileByPubkeyFromDb(
  pubkey: string,
  opts?: DbFetchOptions
): Promise<NostrEvent | null> {
  const dbPool = getDbPool();
  let client;
  try {
    client = await dbPool.connect();
    const result = await client.query(
      `SELECT id, pubkey, created_at, kind, tags, content, sig
       FROM profile_events
       WHERE pubkey = $1 AND kind = 30019
       ORDER BY created_at DESC LIMIT 1`,
      [pubkey]
    );
    if (result.rows.length === 0) return null;
    const row = result.rows[0];
    return {
      id: row.id,
      pubkey: row.pubkey,
      created_at: Number(row.created_at),
      kind: row.kind,
      tags: row.tags,
      content: row.content,
      sig: row.sig,
    };
  } catch (error) {
    console.error("Failed to fetch shop profile by pubkey:", error);
    if (opts?.rethrow) {
      throw new DatabaseUnavailableError(
        "Failed to fetch shop profile by pubkey"
      );
    }
    return null;
  } finally {
    if (client) client.release();
  }
}

export async function fetchProfilePubkeyByNameSlug(
  nameSlug: string
): Promise<string | null> {
  const dbPool = getDbPool();
  let client;
  try {
    client = await dbPool.connect();
    const result = await client.query(
      `SELECT pubkey, content FROM profile_events WHERE kind = 0 ORDER BY created_at DESC`
    );
    const pubkeySuffixMatch = nameSlug.match(/^(.+)-([a-f0-9]{8})$/);
    const baseSlug = pubkeySuffixMatch?.[1];
    const pubkeyFragment = pubkeySuffixMatch?.[2];

    let exactMatch: string | null = null;
    let exactMatchCount = 0;
    let disambiguatedMatch: string | null = null;

    for (const row of result.rows) {
      let profileName: string | undefined;
      try {
        const content = JSON.parse(row.content);
        profileName = content.name;
      } catch {
        continue;
      }
      if (!profileName) continue;
      const slug = profileNameToSlug(profileName);

      if (slug === nameSlug) {
        exactMatchCount += 1;
        if (exactMatchCount > 1) {
          return null;
        }

        exactMatch = row.pubkey;
      }

      if (
        !exactMatch &&
        !disambiguatedMatch &&
        baseSlug &&
        pubkeyFragment &&
        slug === baseSlug &&
        row.pubkey.startsWith(pubkeyFragment)
      ) {
        disambiguatedMatch = row.pubkey;
      }
    }

    if (exactMatch) {
      return exactMatch;
    }

    return disambiguatedMatch;
  } catch (error) {
    console.error("Failed to fetch profile pubkey by name slug:", error);
    return null;
  } finally {
    if (client) client.release();
  }
}

export async function fetchShopPubkeyBySlug(
  slug: string
): Promise<string | null> {
  const dbPool = getDbPool();
  let client;
  try {
    client = await dbPool.connect();
    const result = await client.query(
      `SELECT pubkey FROM shop_slugs WHERE slug = $1 LIMIT 1`,
      [slug.toLowerCase().trim()]
    );
    if (result.rows.length === 0) return null;
    return result.rows[0].pubkey;
  } catch (error) {
    console.error("Failed to fetch shop pubkey by slug:", error);
    return null;
  } finally {
    if (client) client.release();
  }
}

export async function fetchCommunityByPubkeyAndIdentifier(
  pubkey: string,
  identifier: string
): Promise<NostrEvent | null> {
  const dbPool = getDbPool();
  let client;
  try {
    client = await dbPool.connect();
    const result = await client.query(
      `SELECT id, pubkey, created_at, kind, tags, content, sig
       FROM community_events
       WHERE pubkey = $1 AND kind = 34550
         AND EXISTS (
           SELECT 1 FROM jsonb_array_elements(tags) t
           WHERE t->>0 = 'd' AND t->>1 = $2
         )
       ORDER BY created_at DESC LIMIT 1`,
      [pubkey, identifier]
    );
    if (result.rows.length === 0) return null;
    const row = result.rows[0];
    return {
      id: row.id,
      pubkey: row.pubkey,
      created_at: Number(row.created_at),
      kind: row.kind,
      tags: row.tags,
      content: row.content,
      sig: row.sig,
    };
  } catch (error) {
    console.error("Failed to fetch community by pubkey and identifier:", error);
    return null;
  } finally {
    if (client) client.release();
  }
}

// Counts and newest times for /api/mcp/status, computed in the database
// instead of loading every profile and review. Shops are kind 30019 profiles;
// the newest profile time covers every profile kind.
export async function fetchMcpStatusCountsFromDb(): Promise<{
  shopProfiles: number;
  latestProfileCreatedAt: number;
  reviews: number;
  latestReviewCreatedAt: number;
}> {
  const dbPool = getDbPool();
  let client;

  try {
    client = await dbPool.connect();
    const result = await client.query(
      `SELECT
         (SELECT COUNT(*) FROM profile_events WHERE kind = 30019) AS shop_profiles,
         (SELECT MAX(created_at) FROM profile_events) AS latest_profile,
         (SELECT COUNT(*) FROM review_events WHERE kind = 31555) AS reviews,
         (SELECT MAX(created_at) FROM review_events WHERE kind = 31555) AS latest_review`
    );
    const row = result.rows[0];
    return {
      shopProfiles: Number(row.shop_profiles),
      latestProfileCreatedAt: Number(row.latest_profile ?? 0),
      reviews: Number(row.reviews),
      latestReviewCreatedAt: Number(row.latest_review ?? 0),
    };
  } catch (error) {
    console.error("Failed to fetch MCP status counts from database:", error);
    return {
      shopProfiles: 0,
      latestProfileCreatedAt: 0,
      reviews: 0,
      latestReviewCreatedAt: 0,
    };
  } finally {
    if (client) client.release();
  }
}
