-- Nostr Event Caching Database Schema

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
    -- Set only by update-order-status, on the rows addressed to the actor
    -- (pubkey or p tag), so each party's rows hold that party's status.
    order_status TEXT DEFAULT NULL,
    order_id TEXT DEFAULT NULL,
    CONSTRAINT message_events_kind_check CHECK (kind = 1059)
);

CREATE INDEX IF NOT EXISTS idx_message_events_pubkey ON message_events(pubkey);
CREATE INDEX IF NOT EXISTS idx_message_events_created_at ON message_events(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_message_events_tags_p ON message_events USING gin (tags jsonb_path_ops);
CREATE INDEX IF NOT EXISTS idx_message_events_is_read ON message_events(is_read);
CREATE INDEX IF NOT EXISTS idx_message_events_order_id ON message_events(order_id);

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
CREATE INDEX IF NOT EXISTS idx_config_events_kind ON config_events(kind);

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

-- Failed relay publish tracking table
CREATE TABLE IF NOT EXISTS failed_relay_publishes (
    event_id TEXT PRIMARY KEY,
    event_data TEXT,
    relays TEXT NOT NULL,
    created_at BIGINT NOT NULL,
    retry_count INTEGER DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_failed_relay_publishes_created_at ON failed_relay_publishes(created_at ASC);
CREATE INDEX IF NOT EXISTS idx_failed_relay_publishes_retry_count ON failed_relay_publishes(retry_count);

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

-- Stores completed MCP order responses so retries with the same key cannot
-- create duplicate invoices or Cashu orders.
CREATE TABLE IF NOT EXISTS mcp_idempotency_requests (
    api_key_id INTEGER NOT NULL REFERENCES mcp_api_keys(id) ON DELETE CASCADE,
    idempotency_key TEXT NOT NULL,
    request_hash TEXT NOT NULL,
    order_id TEXT,
    response_status INTEGER,
    response_body JSONB,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at TIMESTAMP WITH TIME ZONE NOT NULL,
    lease_until TIMESTAMP WITH TIME ZONE NOT NULL,
    PRIMARY KEY (api_key_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_mcp_idempotency_requests_expires_at
    ON mcp_idempotency_requests(expires_at);

-- Browser P2PK escrow order commitments. The buyer authenticates the
-- immutable commitment with NIP-98; only final-ruling fields may change.
CREATE TABLE IF NOT EXISTS p2pk_escrow_orders (
    -- H(escrow token), not the invoice order id: keyed by something only the
    -- token holder can know, so an order id visible on an invoice cannot be
    -- squatted with a counterfeit token. The invoice order id is kept in
    -- invoice_order_id for the P2PK secret binding check and display.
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

-- Buyer/seller of web checkout orders. The buyer registers the record with
-- NIP-98 before the order id leaves their device; the first write wins and
-- rows can never be updated or deleted, because a freed order id could be
-- re-claimed by the seller, who learns it from the order DM.
CREATE TABLE IF NOT EXISTS order_participants (
    order_id TEXT PRIMARY KEY,
    buyer_pubkey TEXT NOT NULL,
    seller_pubkey TEXT NOT NULL,
    -- 30402 listing address, or the note id of a zapsnag listing. The buyer's
    -- claim at checkout; never compared with what the seller shipped.
    product_address TEXT NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- When a feature first reached this database. Orders placed before
-- order_participants existed fall back to the legacy message-tag lookup, but
-- only for messages cached before this moment.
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
-- Hold-invoice (HODL) escrow order commitments. One row per Lightning escrow
-- order, written whole at order creation and never overwritten.
--
-- The row exists so a later step has an authoritative answer to "who are the
-- three parties on this order?". A Nostr event about an order proves only
-- which key signed it, and anyone can sign an event about a payment hash they
-- have seen, so identity has to come from a record written before any such
-- event could exist. That record is this table.
CREATE TABLE IF NOT EXISTS hodl_escrow_orders (
    -- Server-generated: sha256 of a CSPRNG preimage nothing outside this
    -- process has seen. Keying on it means a seller who saw an order id
    -- cannot pre-register the row, the same reason p2pk_escrow_orders is
    -- keyed on H(token) rather than on the invoice order id.
    payment_hash TEXT PRIMARY KEY,
    -- Custodial by design: the arbiter holds the secret that settles the
    -- invoice, not the seller. Never leaves the server and never appears in
    -- an API response. Exactly one read path in db-service selects this
    -- column -- getHodlEscrowSettlementSecret -- and its only caller passes
    -- the value straight to the Lightning provider's settleInvoice.
    -- Versioned AES-256-GCM ciphertext, using HODL_ESCROW_ENCRYPTION_KEY.
    preimage TEXT NOT NULL,
    order_details TEXT,
    -- The NIP-98-authenticated caller, never a client-submitted field.
    buyer_nostr_pubkey TEXT NOT NULL,
    -- The listing event's signer.
    seller_nostr_pubkey TEXT NOT NULL,
    -- Resolved from ARBITER_NOSTR_PUBKEY at write time; not caller-supplied.
    arbiter_nostr_pubkey TEXT NOT NULL,
    invoice TEXT NOT NULL,
    amount_sats BIGINT NOT NULL CHECK (amount_sats > 0),
    -- Mirrors HodlInvoiceStatus in utils/lightning/hodl-invoice-provider.ts.
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'accepted', 'settled', 'cancelled')),
    -- Set exactly once, the moment status first transitions open -> accepted
    -- (see updateHodlEscrowOrderStatusIfAdvancing in db-service.ts). Null
    -- means the buyer's payment has never been accepted, which is what lets
    -- evaluateHodlDisputeActionability tell "seller dispute filed before any
    -- funds were locked" apart from "seller dispute filed too soon after".
    --
    -- TIMESTAMPTZ, not TIMESTAMP: this column is arithmetic input, not a
    -- display value. A plain TIMESTAMP stores wall-clock digits with no zone,
    -- and node-postgres parses those digits in the Node process's local zone —
    -- so a server running in a non-UTC zone reads back an instant shifted by
    -- its own UTC offset, silently skewing the SELLER_DISPUTE_TIMEOUT_SECONDS
    -- window by exactly that many hours. TIMESTAMPTZ round-trips one
    -- unambiguous instant regardless of server or session zone.
    accepted_at TIMESTAMPTZ,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    expires_at TIMESTAMP NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_hodl_escrow_orders_buyer ON hodl_escrow_orders(buyer_nostr_pubkey);
CREATE INDEX IF NOT EXISTS idx_hodl_escrow_orders_seller ON hodl_escrow_orders(seller_nostr_pubkey);

-- Money owed to a seller after their hold invoice settled.
--
-- Settlement moves the buyer's funds into the arbiter's node, not into the
-- seller's wallet. This table is the record of the second leg: a fresh
-- invoice fetched from the seller's own Lightning address, and the outcome of
-- paying it. One row per order, keyed on the same payment hash, so "does this
-- order still owe its seller money?" is a primary-key lookup.
--
-- The ordering the whole table exists to support: the invoice is written here
-- BEFORE any payment is attempted. Written afterwards, a crash in between
-- would leave a paid invoice that no record mentions, and the next retry
-- would fetch a second invoice and pay the seller twice out of platform
-- funds. Stored first, every retry has something to check against.

      ALTER TABLE hodl_escrow_orders ADD COLUMN IF NOT EXISTS fulfillment_updates TEXT;
      ALTER TABLE hodl_escrow_orders ADD COLUMN IF NOT EXISTS fulfillment_status TEXT;
      ALTER TABLE hodl_escrow_orders ADD COLUMN IF NOT EXISTS hold_expiry_height BIGINT;
      ALTER TABLE hodl_escrow_orders ADD COLUMN IF NOT EXISTS observed_block_height BIGINT;
      ALTER TABLE hodl_escrow_orders ADD COLUMN IF NOT EXISTS deadline_observed_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS hodl_checkout_requests (
        buyer_pubkey TEXT NOT NULL, checkout_id TEXT NOT NULL,
        request_digest TEXT NOT NULL, response JSONB NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY(buyer_pubkey,checkout_id)
      );
      CREATE TABLE IF NOT EXISTS hodl_escrow_payouts (
    -- The settled order this payout belongs to. Deliberately not a foreign
    -- key: a payout row records money owed, and it has to stay findable even
    -- if the commitment row it came from is ever removed.
    payment_hash TEXT PRIMARY KEY,
    -- Stored before sending and never replaced; LND tracks payment by its hash.
    payout_invoice TEXT,
    -- Legacy column retained for existing deployments; never trusted as payment proof.
    payout_invoice_verify_url TEXT,
    -- pending   -- an invoice may be stored and a payment may be in flight;
    --              the real outcome is not known. The only non-terminal state
    --              a payment can be attempted from.
    -- paid      -- confirmed delivered. Terminal.
    -- failed    -- this attempt did not deliver and a later one may; the
    --              seller is still owed. Retryable, and findable.
    -- abandoned -- given up on, needs a human. Terminal, and findable.
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'failed', 'abandoned')),
    -- Bounds the retries. Past the limit the row is abandoned rather than
    -- retried forever in silence.
    attempt_count INTEGER NOT NULL DEFAULT 0,
    -- Why the last attempt did not deliver, for whoever reconciles this row.
    last_error TEXT,
    -- Last send attempt time. Worker exclusion uses a PostgreSQL session advisory lock.
    claimed_at TIMESTAMPTZ,
    invoice_stored_at TIMESTAMPTZ,
    paid_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- The reconciliation query: every payout that owes a seller money and has not
-- delivered it. Partial, because those are the only rows anyone sweeps for.
CREATE INDEX IF NOT EXISTS idx_hodl_escrow_payouts_attention
  ON hodl_escrow_payouts(status)
  WHERE status IN ('failed', 'abandoned');

-- Server-side inventory reservations and consumption per stable listing
-- identity (30402:<seller_pubkey>:<d_tag>) and optional variant (size:<name>).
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

-- Tracks seller listing stock revisions so edits don't double-count or
-- forget prior sales, and restocking from 0 baselines prior consumed units.
CREATE TABLE IF NOT EXISTS listing_inventory_state (
    listing_address TEXT NOT NULL,
    variant_key TEXT NOT NULL DEFAULT '',
    last_published_stock INTEGER,
    last_event_created_at BIGINT NOT NULL DEFAULT 0,
    consumed_baseline INTEGER NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (listing_address, variant_key)
);
