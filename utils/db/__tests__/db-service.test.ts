/**
 * @jest-environment node
 */

jest.setTimeout(180000);

import {
  ensureFailedRelayPublishesTable,
  getTableForKind,
  shouldKeepOnlyLatest,
  isReviewEvent,
  buildReviewDTagFilter,
  profileNameToSlug,
} from "../db-service";
import type { NostrEvent } from "../../types/types";
import { Invoice } from "@getalby/lightning-tools";

type DbServiceModule = typeof import("../db-service");

type SharedPostgresContainer = {
  getHost(): string;
  getMappedPort(port: number): number;
  stop(): Promise<unknown>;
};

type QueryInput = string | { text?: string };

type MockDbClient = {
  query: jest.Mock;
  release: jest.Mock;
};

type MockDbPool = {
  connect: jest.Mock;
  on: jest.Mock;
  end?: jest.Mock;
};

type FakePoolOptions = {
  connectionString: string;
  [key: string]: unknown;
};

let sharedPostgresContainer: SharedPostgresContainer | null = null;
let sharedPostgresHost = "";
let sharedPostgresPort = 0;

async function ensureSharedPostgresContainer(): Promise<void> {
  if (sharedPostgresContainer) return;
  const { PostgreSqlContainer } = await import("@testcontainers/postgresql");
  const container = await new PostgreSqlContainer("postgres:15-alpine")
    .withDatabase("shopstr")
    .withUsername("shopstr")
    .withPassword("shopstr")
    .start();
  sharedPostgresContainer = container;

  sharedPostgresHost = container.getHost();
  sharedPostgresPort = container.getMappedPort(5432);
}

function getDatabaseUrl(dbName: string): string {
  return `postgres://shopstr:shopstr@${sharedPostgresHost}:${sharedPostgresPort}/${dbName}`;
}

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name];
  } else {
    process.env[name] = value;
  }
}

function quoteIdentifier(identifier: string): string {
  return `"${identifier.replace(/"/g, '""')}"`;
}

async function withIsolatedDatabase<T>(
  callback: (databaseUrl: string) => Promise<T>
): Promise<T> {
  await ensureSharedPostgresContainer();

  // Unit tests in this file mock `pg`; ensure admin DB operations always use
  // the real driver.
  jest.unmock("pg");

  const dbName = `shopstr_test_${Date.now()}_${Math.floor(
    Math.random() * 1_000_000
  )}`;
  const adminUrl = getDatabaseUrl("postgres");
  const testDbUrl = getDatabaseUrl(dbName);

  const { Pool } = await import("pg");
  const adminPool = new Pool({ connectionString: adminUrl });
  const adminClient = await adminPool.connect();

  try {
    await adminClient.query(`CREATE DATABASE ${quoteIdentifier(dbName)}`);
  } finally {
    adminClient.release();
    await adminPool.end();
  }

  try {
    return await callback(testDbUrl);
  } finally {
    const cleanupPool = new Pool({ connectionString: adminUrl });
    const cleanupClient = await cleanupPool.connect();
    try {
      await cleanupClient.query(
        `SELECT pg_terminate_backend(pid)
         FROM pg_stat_activity
         WHERE datname = $1 AND pid <> pg_backend_pid()`,
        [dbName]
      );
      await cleanupClient.query(
        `DROP DATABASE IF EXISTS ${quoteIdentifier(dbName)}`
      );
    } finally {
      cleanupClient.release();
      await cleanupPool.end();
    }
  }
}

async function withPostgresTestContainer<T>(
  callback: (databaseUrl: string) => Promise<T>
): Promise<T> {
  return withIsolatedDatabase(callback);
}

async function withPostgresDbService<T>(
  callback: (db: DbServiceModule) => Promise<T>,
  options: {
    /**
     * Runs against the fresh database before db-service is imported, so
     * before its table initialization has had a chance to run. For tests that
     * need to stand up a legacy schema shape and watch a migration convert it.
     */
    beforeInit?: (databaseUrl: string) => Promise<void>;
  } = {}
): Promise<T> {
  return withPostgresTestContainer(async (databaseUrl) => {
    const prev = process.env.DATABASE_URL;
    const prevAutoInit = process.env.SHOPSTR_DB_AUTO_INIT_IN_TESTS;
    process.env.DATABASE_URL = databaseUrl;
    process.env.SHOPSTR_DB_AUTO_INIT_IN_TESTS = "1";

    try {
      if (options.beforeInit) {
        await options.beforeInit(databaseUrl);
      }

      let result: T | undefined;
      await jest.isolateModulesAsync(async () => {
        jest.resetModules();
        jest.unmock("pg");
        const db = await import("../db-service");

        try {
          result = await callback(db);
        } finally {
          await db.closeDbPool();
        }
      });

      return result as T;
    } finally {
      restoreEnv("DATABASE_URL", prev);
      restoreEnv("SHOPSTR_DB_AUTO_INIT_IN_TESTS", prevAutoInit);
    }
  });
}

async function waitForTables(
  db: DbServiceModule,
  tableNames: string[]
): Promise<void> {
  const deadline = Date.now() + 10000;
  const pool = db.getDbPool();

  while (Date.now() < deadline) {
    const client = await pool.connect();
    try {
      const result = await client.query<{ tablename: string }>(
        `SELECT tablename
         FROM pg_tables
         WHERE schemaname = 'public'
           AND tablename = ANY($1::text[])`,
        [tableNames]
      );

      if (result.rows.length === tableNames.length) {
        return;
      }
    } finally {
      client.release();
    }

    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  throw new Error(`Timed out waiting for tables: ${tableNames.join(", ")}`);
}

async function waitForColumns(
  db: DbServiceModule,
  tableName: string,
  columnNames: string[]
): Promise<void> {
  const deadline = Date.now() + 10000;
  const pool = db.getDbPool();

  while (Date.now() < deadline) {
    const client = await pool.connect();
    try {
      const result = await client.query<{ column_name: string }>(
        `SELECT column_name
         FROM information_schema.columns
         WHERE table_schema = 'public'
           AND table_name = $1
           AND column_name = ANY($2::text[])`,
        [tableName, columnNames]
      );

      if (result.rows.length === columnNames.length) {
        return;
      }
    } finally {
      client.release();
    }

    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  throw new Error(
    `Timed out waiting for columns on ${tableName}: ${columnNames.join(", ")}`
  );
}

async function withLegacyPostgresDbService<T>(
  callback: (db: DbServiceModule) => Promise<T>
): Promise<T> {
  return withPostgresTestContainer(async (databaseUrl) => {
    const prev = process.env.DATABASE_URL;
    const prevAutoInit = process.env.SHOPSTR_DB_AUTO_INIT_IN_TESTS;
    process.env.DATABASE_URL = databaseUrl;
    process.env.SHOPSTR_DB_AUTO_INIT_IN_TESTS = "1";

    try {
      const { Pool } = await import("pg");
      const setupPool = new Pool({ connectionString: databaseUrl });
      const client = await setupPool.connect();

      try {
        await client.query(`
          CREATE TABLE message_events (
              id TEXT PRIMARY KEY,
              pubkey TEXT NOT NULL,
              created_at BIGINT NOT NULL,
              kind INTEGER NOT NULL,
              tags JSONB NOT NULL,
              content TEXT NOT NULL,
              sig TEXT NOT NULL,
              cached_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
          );

          CREATE TABLE failed_relay_publishes (
              event_id TEXT PRIMARY KEY,
              event_data TEXT NOT NULL,
              relays TEXT NOT NULL,
              created_at BIGINT NOT NULL,
              retry_count INTEGER DEFAULT 0
          );

          INSERT INTO failed_relay_publishes (
            event_id,
            event_data,
            relays,
            created_at,
            retry_count
          ) VALUES (
            'legacy-failed',
            '{}',
            '[]',
            1,
            0
          );
        `);
      } finally {
        client.release();
        await setupPool.end();
      }

      try {
        let result: T | undefined;

        await jest.isolateModulesAsync(async () => {
          jest.resetModules();
          jest.unmock("pg");

          const db = await import("../db-service");

          try {
            result = await callback(db);
          } finally {
            await db.closeDbPool();
          }
        });

        return result as T;
      } finally {
        restoreEnv("DATABASE_URL", prev);
        restoreEnv("SHOPSTR_DB_AUTO_INIT_IN_TESTS", prevAutoInit);
      }
    } catch (error) {
      restoreEnv("DATABASE_URL", prev);
      restoreEnv("SHOPSTR_DB_AUTO_INIT_IN_TESTS", prevAutoInit);
      throw error;
    }
  });
}

function productEvent(overrides: Partial<NostrEvent>): NostrEvent {
  return {
    id: "product-event",
    pubkey: "seller",
    created_at: 1,
    kind: 30402,
    tags: [],
    content: "content",
    sig: "sig",
    ...overrides,
  };
}

function latestOnlyEvent(overrides: Partial<NostrEvent>): NostrEvent {
  return {
    id: "latest-only-event",
    pubkey: "latest-owner",
    created_at: 1,
    kind: 17375,
    tags: [],
    content: "content",
    sig: "sig",
    ...overrides,
  };
}

function reviewEvent(overrides: Partial<NostrEvent>): NostrEvent {
  return {
    id: "review-event",
    pubkey: "review-owner",
    created_at: 1,
    kind: 31555,
    tags: [["d", "listing-1"]],
    content: "content",
    sig: "sig",
    ...overrides,
  };
}

async function withMockedDbService<T>(
  client: MockDbClient,
  callback: (db: DbServiceModule, pool: MockDbPool) => Promise<T>
): Promise<T> {
  let result: T | undefined;

  await jest.isolateModulesAsync(async () => {
    const prev = process.env.DATABASE_URL;
    process.env.DATABASE_URL = "postgres://test@localhost/testdb";
    try {
      const pool: MockDbPool = {
        connect: jest.fn(async () => client),
        on: jest.fn(),
        end: jest.fn(async () => undefined),
      };

      jest.doMock("pg", () => ({
        Pool: class {
          constructor() {
            return pool;
          }
        },
      }));

      const db = await import("../db-service");
      result = await callback(db, pool);
    } finally {
      process.env.DATABASE_URL = prev;
    }
  });

  return result as T;
}

describe("db-service helpers", () => {
  afterAll(async () => {
    if (sharedPostgresContainer) {
      await sharedPostgresContainer.stop();
      sharedPostgresContainer = null;
      sharedPostgresHost = "";
      sharedPostgresPort = 0;
    }
  });

  test("getTableForKind maps known kinds and returns null for unknown", () => {
    expect(getTableForKind(30402)).toBe("product_events");
    expect(getTableForKind(31555)).toBe("review_events");
    expect(getTableForKind(1059)).toBe("message_events");
    expect(getTableForKind(0)).toBe("profile_events");
    expect(getTableForKind(30406)).toBe("config_events");
    expect(getTableForKind(999999)).toBeNull();
  });

  const maybeItTc = process.env.RUN_TESTCONTAINERS === "1" ? test : test.skip;

  maybeItTc("concurrent cold starts initialize one fresh schema", async () => {
    await withIsolatedDatabase(async (databaseUrl) => {
      const previousUrl = process.env.DATABASE_URL;
      const previousAutoInit = process.env.SHOPSTR_DB_AUTO_INIT_IN_TESTS;
      process.env.DATABASE_URL = databaseUrl;
      process.env.SHOPSTR_DB_AUTO_INIT_IN_TESTS = "1";
      const instances: DbServiceModule[] = [];
      try {
        // Separate module instances reproduce API and instrumentation bundles.
        for (let i = 0; i < 4; i++) {
          jest.resetModules();
          jest.unmock("pg");
          instances.push(await import("../db-service"));
        }
        const pools = await Promise.all(
          instances.map((instance) => instance.getInitializedDbPool())
        );
        for (const pool of pools) {
          const result = await pool.query(
            "SELECT count(*) FROM hodl_escrow_orders"
          );
          expect(result.rows[0].count).toBe("0");
        }
      } finally {
        await Promise.all(instances.map((instance) => instance.closeDbPool()));
        restoreEnv("DATABASE_URL", previousUrl);
        restoreEnv("SHOPSTR_DB_AUTO_INIT_IN_TESTS", previousAutoInit);
      }
    });
  });

  maybeItTc(
    "HODL: encrypted orders, durable payout recovery and concurrent workers",
    async () => {
      const previous = process.env.ARBITER_NOSTR_PUBKEY;
      process.env.ARBITER_NOSTR_PUBKEY = "a".repeat(64);
      try {
        await withPostgresDbService(async (db) => {
          // Real LND regtest invoice for the preimage below (42 sats, 1h expiry).
          const invoice =
            "lnbcrt420n1p4f7xrlpp5ct6gp4xa4869y2uld4vsqytrdkgy4n87t8cjl8tx5q3pcf2cuw3qdpa2d5x7urnw3ezq5r0wd6xwun92dg5cgrfde6x2emjv96xjmmwypnxj7r5w4ex2cqzzsxqrrsssp5u323smey4fwja6hqy95s6rm0v34723xn4pehy6xmms2k23scafts9qxpqysgqcyzxln02gfscmenuguuqrkgy2wdarwrt3r0ywscaglxynqcnhk8407fsz8tlc6fzzlgtmazcnmr94j2sdxu2uvhtpw6dxcju7cz4k0gpjsevae";
          const decoded = new Invoice({ pr: invoice });
          const hash = decoded.paymentHash;
          const preimage = "c".repeat(64);
          const buyer = "1".repeat(64),
            seller = "2".repeat(64);
          const details = {
            productId: "listing",
            productAddress: `30402:${seller}:item`,
            productTitle: "Test item",
            fulfillment: { address: "Private shipping address" },
          };
          await db.registerHodlEscrowOrder({
            paymentHash: hash,
            preimage,
            buyerNostrPubkey: buyer,
            sellerNostrPubkey: seller,
            invoice,
            amountSats: decoded.satoshi,
            expiresAt: new Date((decoded.timestamp + 3600) * 1000),
            details,
          });
          const pool = await db.getInitializedDbPool();
          const raw = (
            await pool.query(
              "SELECT preimage, order_details FROM hodl_escrow_orders WHERE payment_hash=$1",
              [hash]
            )
          ).rows[0];
          expect(raw.preimage).toMatch(/^v1:/);
          expect(raw.preimage).not.toContain(preimage);
          expect(raw.order_details).not.toContain("Private shipping address");
          expect(await db.getHodlEscrowSettlementSecret(hash)).toBe(preimage);
          const { listHodlOrders } = await import("../hodl-order-store");
          expect((await listHodlOrders(buyer))[0]).toMatchObject({
            details,
            invoice,
            amountSats: 42,
            createdAt: decoded.timestamp,
            expiresAt: decoded.timestamp + 3600,
          });
          expect((await listHodlOrders(seller))[0]?.details).toEqual(details);
          expect(await listHodlOrders("3".repeat(64))).toEqual([]);
          await db.updateHodlEscrowOrderStatusIfAdvancing(hash, "settled");
          const { withHodlPayout, listOwedHodlPayouts } =
            await import("../hodl-payout-store");
          expect(await listOwedHodlPayouts()).toContain(hash);
          await withHodlPayout(hash, async (row) => {
            expect(row?.orderStatus).toBe("settled");
            const competing = jest.fn();
            expect(await withHodlPayout(hash, competing)).toBeNull();
            expect(competing).not.toHaveBeenCalled();
            await row!.saveInvoice("immutable-invoice");
            // A different connection sees this write before the worker sends money.
            expect(
              (
                await pool.query(
                  "SELECT payout_invoice FROM hodl_escrow_payouts WHERE payment_hash=$1",
                  [hash]
                )
              ).rows[0]?.payout_invoice
            ).toBe("immutable-invoice");
          });
          await expect(
            withHodlPayout(hash, async (row) => {
              expect(row!.invoice).toBe("immutable-invoice");
              await row!.saveInvoice("replacement");
            })
          ).rejects.toThrow("already recorded");
          await withHodlPayout(hash, async (row) => {
            await row!.finish("paid", null);
            await row!.finish("failed", "late stale failure");
          });
          expect(
            (
              await pool.query(
                "SELECT status FROM hodl_escrow_payouts WHERE payment_hash=$1",
                [hash]
              )
            ).rows[0]?.status
          ).toBe("paid");
          expect((await listHodlOrders(seller))[0]).toMatchObject({
            payoutStatus: "paid",
            payoutConfirmedAt: expect.any(Number),
          });
          expect(
            (await listHodlOrders(buyer))[0]?.payoutConfirmedAt
          ).toBeUndefined();
          expect(await listOwedHodlPayouts()).not.toContain(hash);
        });
      } finally {
        restoreEnv("ARBITER_NOSTR_PUBKEY", previous);
      }
    }
  );

  maybeItTc(
    "HODL: lease expiration allows worker takeover and blocks stale worker writes and cleanup",
    async () => {
      const previous = process.env.ARBITER_NOSTR_PUBKEY;
      process.env.ARBITER_NOSTR_PUBKEY = "a".repeat(64);
      try {
        await withPostgresDbService(async (db) => {
          const pool = await db.getInitializedDbPool();
          const { withHodlPayout, listOwedHodlPayouts } =
            await import("../hodl-payout-store");
          type PayoutRecord = import("../hodl-payout-store").PayoutRecord;

          const registerSettled = async (paymentHash: string) => {
            await db.registerHodlEscrowOrder({
              paymentHash,
              preimage: "c".repeat(64),
              buyerNostrPubkey: "1".repeat(64),
              sellerNostrPubkey: "2".repeat(64),
              invoice: "lnbcrt420n1test",
              amountSats: 42,
              expiresAt: new Date(Date.now() + 3_600_000),
            });
            await db.updateHodlEscrowOrderStatusIfAdvancing(
              paymentHash,
              "settled"
            );
          };

          const startPausedWorker = async <R>(
            paymentHash: string,
            onResume: (row: PayoutRecord) => Promise<R>
          ) => {
            let row!: PayoutRecord;
            let markEntered!: () => void;
            let release!: () => void;
            const entered = new Promise<void>((resolve) => {
              markEntered = resolve;
            });
            const gate = new Promise<void>((resolve) => {
              release = resolve;
            });
            const done = withHodlPayout(paymentHash, async (claimed) => {
              row = claimed!;
              markEntered();
              await gate;
              return onResume(row);
            });
            await entered;
            return { row, release, done };
          };

          // Case 1: lease expires -> Worker B claims -> stale Worker A cannot write or clear B's lease.
          const hash1 = "d".repeat(64);
          await registerSettled(hash1);
          const a1 = await startPausedWorker(hash1, async () => undefined);
          let b1:
            Awaited<ReturnType<typeof startPausedWorker<string>>> | undefined;
          try {
            expect(await withHodlPayout(hash1, async () => "busy")).toBeNull();

            await pool.query(
              "UPDATE hodl_escrow_payouts SET claimed_at = clock_timestamp() - INTERVAL '181 seconds', updated_at = clock_timestamp() - INTERVAL '31 seconds' WHERE payment_hash = $1",
              [hash1]
            );
            expect(await listOwedHodlPayouts()).toContain(hash1);

            b1 = await startPausedWorker(hash1, async (row) => {
              await row.saveInvoice("winner-invoice-1");
              await row.recordAttempt();
              await row.finish("paid", null);
              return "paid";
            });

            const tokenB1 = (
              await pool.query(
                "SELECT claimed_at::text AS token FROM hodl_escrow_payouts WHERE payment_hash = $1",
                [hash1]
              )
            ).rows[0]?.token;
            expect(tokenB1).toBeTruthy();

            await expect(a1.row.saveInvoice("stale-invoice")).rejects.toThrow(
              "already recorded"
            );
            await expect(a1.row.recordAttempt()).rejects.toThrow("lease lost");

            a1.release();
            await a1.done;

            const afterA1Exit = (
              await pool.query(
                "SELECT status, payout_invoice, attempt_count, claimed_at::text AS token FROM hodl_escrow_payouts WHERE payment_hash = $1",
                [hash1]
              )
            ).rows[0];
            expect(afterA1Exit).toMatchObject({
              status: "pending",
              payout_invoice: null,
              attempt_count: 0,
              token: tokenB1,
            });

            b1.release();
            expect(await b1.done).toBe("paid");

            const afterB1 = (
              await pool.query(
                "SELECT status, payout_invoice, attempt_count, claimed_at FROM hodl_escrow_payouts WHERE payment_hash = $1",
                [hash1]
              )
            ).rows[0];
            expect(afterB1).toMatchObject({
              status: "paid",
              payout_invoice: "winner-invoice-1",
              attempt_count: 1,
              claimed_at: null,
            });
          } finally {
            a1.release();
            b1?.release();
            await Promise.allSettled([a1.done, b1?.done].filter(Boolean));
          }

          // Case 2: stale Worker A calls finish() after Worker B took over -> rejects without updating status or clearing B's lease.
          const hash2 = "e".repeat(64);
          await registerSettled(hash2);
          const a2 = await startPausedWorker(hash2, async () => undefined);
          let b2:
            Awaited<ReturnType<typeof startPausedWorker<string>>> | undefined;
          try {
            await pool.query(
              "UPDATE hodl_escrow_payouts SET claimed_at = clock_timestamp() - INTERVAL '181 seconds' WHERE payment_hash = $1",
              [hash2]
            );

            b2 = await startPausedWorker(hash2, async (row) => {
              await row.finish("paid", null);
              return "paid";
            });

            const tokenB2 = (
              await pool.query(
                "SELECT claimed_at::text AS token FROM hodl_escrow_payouts WHERE payment_hash = $1",
                [hash2]
              )
            ).rows[0]?.token;
            expect(tokenB2).toBeTruthy();

            await expect(a2.row.finish("paid", null)).rejects.toThrow(
              "lease lost"
            );

            const duringB2 = (
              await pool.query(
                "SELECT status, claimed_at::text AS token FROM hodl_escrow_payouts WHERE payment_hash = $1",
                [hash2]
              )
            ).rows[0];
            expect(duringB2).toEqual({ status: "pending", token: tokenB2 });

            a2.release();
            await a2.done;
            b2.release();
            expect(await b2.done).toBe("paid");

            const finalRow2 = (
              await pool.query(
                "SELECT status, claimed_at FROM hodl_escrow_payouts WHERE payment_hash = $1",
                [hash2]
              )
            ).rows[0];
            expect(finalRow2).toEqual({ status: "paid", claimed_at: null });
          } finally {
            a2.release();
            b2?.release();
            await Promise.allSettled([a2.done, b2?.done].filter(Boolean));
          }
        });
      } finally {
        restoreEnv("ARBITER_NOSTR_PUBKEY", previous);
      }
    }
  );

  maybeItTc("testcontainers: initialize + failed publish flow", async () => {
    await withPostgresTestContainer(async (databaseUrl) => {
      const prev = process.env.DATABASE_URL;
      process.env.DATABASE_URL = databaseUrl;

      try {
        const { Pool } = await import("pg");
        const prepPool = new Pool({
          connectionString: process.env.DATABASE_URL,
        });
        const client = await prepPool.connect();
        try {
          // Use the inline ensure function exported from db-service to prepare table
          const dbSvc = await import("../db-service");
          await dbSvc.ensureFailedRelayPublishesTable(client);
        } finally {
          client.release();
          await prepPool.end();
        }

        const db = await import("../db-service");

        const event: NostrEvent = {
          id: `tc-${Date.now()}`,
          pubkey: "owner-tc",
          created_at: Math.floor(Date.now() / 1000),
          kind: 0,
          tags: [],
          content: "x",
          sig: "s",
        };

        const inserted = await db.trackFailedRelayPublishRecord({
          eventId: event.id,
          ownerPubkey: "owner-tc",
          event,
          relays: ["tc-relay"],
        });
        expect(inserted).toBe(true);

        const rows = await db.getFailedRelayPublishesForOwner("owner-tc");
        expect(rows.length).toBeGreaterThanOrEqual(1);
        expect(rows.some((r) => r?.eventId === event.id)).toBe(true);

        await db.closeDbPool();
      } finally {
        process.env.DATABASE_URL = prev;
      }
    });
  });

  test("trackFailedRelayPublishRecord returns false when ownership conflict blocks update", async () => {
    await jest.isolateModulesAsync(async () => {
      const prev = process.env.DATABASE_URL;
      process.env.DATABASE_URL = "postgres://test@localhost/testdb";

      try {
        const queries: Array<string | { text?: string }> = [];
        const client: MockDbClient = {
          query: jest.fn(async (q: QueryInput) => {
            queries.push(q);
            const text = typeof q === "string" ? q : q.text || "";

            if (text.includes("INSERT INTO failed_relay_publishes")) {
              return { rows: [], rowCount: 0 };
            }

            return { rows: [], rowCount: 1 };
          }),
          release: jest.fn(),
        };

        const pool: MockDbPool = {
          connect: jest.fn(async () => client),
          on: jest.fn(),
          end: jest.fn(async () => undefined),
        };

        jest.doMock("pg", () => ({
          Pool: class {
            constructor() {
              return pool;
            }
          },
        }));

        const db = await import("../db-service");

        const inserted = await db.trackFailedRelayPublishRecord({
          eventId: "failed-relay-1",
          ownerPubkey: "owner-a",
          event: {
            id: "failed-relay-1",
            pubkey: "owner-a",
            created_at: 1,
            kind: 0,
            tags: [],
            content: "x",
            sig: "s",
          } as NostrEvent,
          relays: ["relay-a"],
        });

        expect(inserted).toBe(false);
        expect(
          queries.some((query) =>
            (typeof query === "string" ? query : query.text || "").includes(
              "WHERE failed_relay_publishes.owner_pubkey = EXCLUDED.owner_pubkey"
            )
          )
        ).toBe(true);
        expect(client.release).toHaveBeenCalled();
      } finally {
        process.env.DATABASE_URL = prev;
      }
    });
  });

  test("getFailedRelayPublishesForOwner drops malformed rows and releases client", async () => {
    const errorSpy = jest
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    try {
      const client: MockDbClient = {
        query: jest.fn(async (q: QueryInput) => {
          const text = typeof q === "string" ? q : q.text || "";

          if (
            text.includes("SELECT event_id, event_data, relays, retry_count")
          ) {
            return {
              rows: [
                {
                  event_id: "malformed-event",
                  event_data: "{",
                  relays: "[]",
                  retry_count: 1,
                },
                {
                  event_id: "valid-event",
                  event_data: JSON.stringify({
                    id: "valid-event",
                    pubkey: "owner-1",
                    created_at: 1,
                    kind: 0,
                    tags: [],
                    content: "x",
                    sig: "s",
                  }),
                  relays: JSON.stringify(["relay-1"]),
                  retry_count: 2,
                },
                {
                  event_id: "missing-data",
                  event_data: null,
                  relays: JSON.stringify(["relay-2"]),
                  retry_count: 0,
                },
              ],
              rowCount: 3,
            };
          }

          return { rows: [], rowCount: 1 };
        }),
        release: jest.fn(),
      };

      await withMockedDbService(client, async (mod) => {
        await expect(
          mod.getFailedRelayPublishesForOwner("owner-1")
        ).resolves.toEqual([
          {
            eventId: "valid-event",
            relays: ["relay-1"],
            event: {
              id: "valid-event",
              pubkey: "owner-1",
              created_at: 1,
              kind: 0,
              tags: [],
              content: "x",
              sig: "s",
            },
            retryCount: 2,
          },
        ]);
      });

      expect(client.release).toHaveBeenCalled();
      expect(errorSpy).toHaveBeenCalledWith(
        "Failed to parse row:",
        "malformed-event",
        expect.any(Error)
      );
    } finally {
      errorSpy.mockRestore();
    }
  });

  test("ensureFailedRelayPublishesTable creates and migrates failed publish storage", async () => {
    const queries: string[] = [];
    const client = {
      query: jest.fn(async (q: string) => {
        queries.push(q);
        return { rows: [], rowCount: 1 };
      }),
    };

    await ensureFailedRelayPublishesTable(client as unknown as any);

    expect(
      queries.some((query) => query.includes("CREATE TABLE IF NOT EXISTS"))
    ).toBe(true);
    expect(
      queries.some((query) =>
        query.includes("ADD COLUMN IF NOT EXISTS event_data")
      )
    ).toBe(true);
    expect(
      queries.some((query) =>
        query.includes("ADD COLUMN IF NOT EXISTS owner_pubkey")
      )
    ).toBe(true);
    expect(
      queries.some((query) =>
        query.includes("DELETE FROM failed_relay_publishes")
      )
    ).toBe(true);
  });

  test("clear and increment failed relay publishes scope updates by owner and release clients", async () => {
    const queries: Array<{ text: string; params?: unknown[] }> = [];
    const client: MockDbClient = {
      query: jest.fn(async (q: QueryInput, params?: unknown[]) => {
        const text = typeof q === "string" ? q : q.text || "";
        queries.push({ text, params });
        return { rows: [], rowCount: 1 };
      }),
      release: jest.fn(),
    };

    await withMockedDbService(client, async (mod) => {
      await mod.clearFailedRelayPublishForOwner("event-1", "owner-1");
      await mod.incrementFailedRelayPublishRetryForOwner("event-2", "owner-2");
    });

    expect(
      queries.some(
        (query) =>
          query.text.includes("DELETE FROM failed_relay_publishes") &&
          query.text.includes("WHERE event_id = $1 AND owner_pubkey = $2") &&
          query.params?.[0] === "event-1" &&
          query.params?.[1] === "owner-1"
      )
    ).toBe(true);
    expect(
      queries.some(
        (query) =>
          query.text.includes("UPDATE failed_relay_publishes") &&
          query.text.includes("SET retry_count = retry_count + 1") &&
          query.params?.[0] === "event-2" &&
          query.params?.[1] === "owner-2"
      )
    ).toBe(true);
    expect(client.release.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  maybeItTc(
    "initializeTables creates tables and applies message/relay migrations",
    async () => {
      await withLegacyPostgresDbService(async (db) => {
        await waitForTables(db, ["product_events", "discount_codes"]);
        await waitForColumns(db, "message_events", [
          "is_read",
          "order_status",
          "order_id",
        ]);
        await waitForColumns(db, "failed_relay_publishes", ["owner_pubkey"]);

        const pool = db.getDbPool();
        const client = await pool.connect();

        try {
          const messageColumns = await client.query<{ column_name: string }>(
            `SELECT column_name
             FROM information_schema.columns
             WHERE table_schema = 'public'
               AND table_name = 'message_events'
               AND column_name IN ('is_read', 'order_id', 'order_status')
             ORDER BY column_name`
          );

          expect(messageColumns.rows.map((row) => row.column_name)).toEqual([
            "is_read",
            "order_id",
            "order_status",
          ]);

          const legacyRows = await client.query<{ count: string }>(
            `SELECT COUNT(*) AS count
             FROM failed_relay_publishes
             WHERE owner_pubkey IS NULL`
          );

          expect(Number(legacyRows.rows[0]?.count ?? 0)).toBe(0);

          const productColumns = await client.query<{ table_name: string }>(
            `SELECT table_name
             FROM information_schema.tables
             WHERE table_schema = 'public'
               AND table_name = 'product_events'`
          );

          expect(productColumns.rows).toHaveLength(1);
        } finally {
          client.release();
        }
      });
    }
  );

  test("shouldKeepOnlyLatest returns true for configured kinds", () => {
    const trueKinds = [17375, 37375, 10002, 10063, 0, 30019, 34550];
    for (const k of trueKinds) {
      expect(shouldKeepOnlyLatest(k)).toBe(true);
    }

    expect(shouldKeepOnlyLatest(30402)).toBe(false);
    expect(shouldKeepOnlyLatest(31555)).toBe(false);
  });

  test("isReviewEvent identifies review kind", () => {
    expect(isReviewEvent(31555)).toBe(true);
    expect(isReviewEvent(30402)).toBe(false);
  });

  test("buildReviewDTagFilter returns JSON array filter for d tag", () => {
    const json = buildReviewDTagFilter("my-d-tag");
    expect(json).toBe(JSON.stringify([["d", "my-d-tag"]]));
  });

  test("profileNameToSlug sanitizes and slugifies names", () => {
    expect(profileNameToSlug("")).toBe("");
    expect(profileNameToSlug("   Hello   World  ")).toBe("Hello-World");
    expect(profileNameToSlug("Shop #1 / Best!!")).toBe("Shop-1-Best");
    expect(profileNameToSlug("--Leading and trailing--")).toBe(
      "Leading-and-trailing"
    );
    expect(profileNameToSlug("Multiple   spaces")).toBe("Multiple-spaces");
    // Removes many special characters
    expect(profileNameToSlug("Name@with*weird^chars%and+symbols")).toBe(
      "Namewithweirdcharsandsymbols"
    );
  });

  test("profileNameToSlug returns empty for only-special-chars names", () => {
    expect(profileNameToSlug("!!!@@@###")).toBe("");
  });

  test("cacheEvents short-circuits on empty input (no DB calls)", async () => {
    await jest.isolateModulesAsync(async () => {
      const prev = process.env.DATABASE_URL;
      process.env.DATABASE_URL = "postgres://test@localhost/testdb";
      try {
        let connectCalled = false;
        const pool: MockDbPool = {
          connect: jest.fn(async () => {
            connectCalled = true;
            return { query: jest.fn(), release: jest.fn() };
          }),
          on: jest.fn(),
        };

        jest.doMock("pg", () => ({
          Pool: class {
            constructor() {
              return pool;
            }
          },
        }));

        const mod = await import("../db-service");
        await mod.cacheEvents([]);
        expect(connectCalled).toBe(false);
      } finally {
        process.env.DATABASE_URL = prev;
      }
    });
  });

  test("cacheEvent returns early for unknown kind (no DB calls)", async () => {
    await jest.isolateModulesAsync(async () => {
      const prev = process.env.DATABASE_URL;
      process.env.DATABASE_URL = "postgres://test@localhost/testdb";
      try {
        let connectCalled = false;
        const pool: MockDbPool = {
          connect: jest.fn(async () => {
            connectCalled = true;
            return { query: jest.fn(), release: jest.fn() };
          }),
          on: jest.fn(),
        };

        jest.doMock("pg", () => ({
          Pool: class {
            constructor() {
              return pool;
            }
          },
        }));

        const mod = await import("../db-service");
        await mod.cacheEvent({
          id: "e1",
          pubkey: "p1",
          created_at: Date.now(),
          kind: 999999,
          tags: [],
          content: "x",
          sig: "s",
        } as NostrEvent);
        expect(connectCalled).toBe(false);
      } finally {
        process.env.DATABASE_URL = prev;
      }
    });
  });

  test("cacheEvent upserts regular events with ON CONFLICT", async () => {
    await jest.isolateModulesAsync(async () => {
      const prev = process.env.DATABASE_URL;
      process.env.DATABASE_URL = "postgres://test@localhost/testdb";

      let mod: typeof import("../db-service") | undefined;

      try {
        const queries: Array<string | { text?: string }> = [];
        const client: MockDbClient = {
          query: jest.fn(async (q: QueryInput) => {
            queries.push(q);
            return { rows: [], rowCount: 1 };
          }),
          release: jest.fn(),
        };

        const pool: MockDbPool = {
          connect: jest.fn(async () => client),
          on: jest.fn(),
          end: jest.fn(async () => undefined),
        };

        jest.doMock("pg", () => ({
          Pool: class {
            constructor() {
              return pool;
            }
          },
        }));

        mod = await import("../db-service");

        const event = {
          id: "regular-1",
          pubkey: "seller-1",
          created_at: 123,
          kind: 30402,
          tags: [["d", "listing-1"]],
          content: "regular content",
          sig: "regular-sig",
        } as NostrEvent;

        await mod.cacheEvent(event);

        expect(pool.connect).toHaveBeenCalled();
        expect(
          queries.some(
            (query) =>
              typeof query === "object" &&
              typeof query.text === "string" &&
              query.text.includes("ON CONFLICT (id) DO UPDATE SET")
          )
        ).toBe(true);
        expect(client.query).toHaveBeenCalledWith(
          expect.objectContaining({
            text: expect.stringContaining("INSERT INTO product_events"),
          })
        );
      } finally {
        if (mod) {
          await mod.closeDbPool();
        }
        process.env.DATABASE_URL = prev;
      }
    });
  });

  test("cacheEvent logs rollback failures when single-event caching fails", async () => {
    const errorSpy = jest
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    try {
      const insertError = new Error("single insert failed");
      const rollbackError = new Error("single rollback failed");
      const client: MockDbClient = {
        query: jest.fn(async (q: QueryInput) => {
          const text = typeof q === "string" ? q : q.text || "";

          if (text === "ROLLBACK") {
            throw rollbackError;
          }

          if (text.includes("INSERT INTO product_events")) {
            throw insertError;
          }

          return { rows: [], rowCount: 1 };
        }),
        release: jest.fn(),
      };

      await withMockedDbService(client, async (mod) => {
        await expect(
          mod.cacheEvent(
            productEvent({
              id: "single-cache-fail",
              pubkey: "seller-1",
              created_at: 10,
            })
          )
        ).resolves.toBeUndefined();
      });

      expect(client.release).toHaveBeenCalled();
      expect(errorSpy).toHaveBeenCalledWith(
        "Failed to rollback transaction:",
        rollbackError
      );
      expect(errorSpy).toHaveBeenCalledWith(
        "Failed to cache event %s:",
        "single-cache-fail",
        insertError
      );
    } finally {
      errorSpy.mockRestore();
    }
  });

  test("cacheEvents retries once after a synthetic deadlock and then succeeds", async () => {
    await jest.isolateModulesAsync(async () => {
      const prev = process.env.DATABASE_URL;
      process.env.DATABASE_URL = "postgres://test@localhost/testdb";

      let mod: typeof import("../db-service") | undefined;
      let insertAttempts = 0;

      try {
        const client: MockDbClient = {
          query: jest.fn(async (q: QueryInput) => {
            const text = typeof q === "string" ? q : q.text || q;

            if (text === "BEGIN" || text === "COMMIT" || text === "ROLLBACK") {
              return { rows: [], rowCount: 1 };
            }

            if (
              typeof text === "string" &&
              text.includes("INSERT INTO product_events")
            ) {
              insertAttempts += 1;
              if (insertAttempts === 1) {
                const error = new Error("synthetic deadlock") as Error & {
                  code: string;
                };
                error.code = "40P01";
                throw error;
              }
            }

            return { rows: [], rowCount: 1 };
          }),
          release: jest.fn(),
        };

        const pool: MockDbPool = {
          connect: jest.fn(async () => client),
          on: jest.fn(),
          end: jest.fn(async () => undefined),
        };

        jest.doMock("pg", () => ({
          Pool: class {
            constructor() {
              return pool;
            }
          },
        }));

        mod = await import("../db-service");

        await mod.cacheEvents([
          productEvent({
            id: "retry-product-1",
            pubkey: "retry-seller",
            created_at: 10,
          }),
        ]);

        expect(pool.connect).toHaveBeenCalledTimes(2);
        expect(insertAttempts).toBe(2);
      } finally {
        if (mod) {
          await mod.closeDbPool();
        }
        process.env.DATABASE_URL = prev;
      }
    });
  });

  test("cacheEvents rejects non-retryable query errors and releases client", async () => {
    const errorSpy = jest
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    try {
      const insertError = new Error("insert failed");
      const client: MockDbClient = {
        query: jest.fn(async (q: QueryInput) => {
          const text = typeof q === "string" ? q : q.text || "";

          if (text.includes("INSERT INTO product_events")) {
            throw insertError;
          }

          return { rows: [], rowCount: 1 };
        }),
        release: jest.fn(),
      };

      await withMockedDbService(client, async (mod) => {
        await expect(
          mod.cacheEvents([
            productEvent({
              id: "non-retry-product-1",
              pubkey: "seller-1",
              created_at: 10,
            }),
          ])
        ).rejects.toThrow(insertError);
      });

      expect(client.release).toHaveBeenCalled();
      expect(errorSpy).toHaveBeenCalledWith(
        "Failed to cache events batch:",
        insertError
      );
    } finally {
      errorSpy.mockRestore();
    }
  });

  test("cacheEvents logs rollback failures when transaction rollback fails", async () => {
    const errorSpy = jest
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    try {
      const insertError = new Error("insert failed before rollback");
      const rollbackError = new Error("rollback failed");
      const client: MockDbClient = {
        query: jest.fn(async (q: QueryInput) => {
          const text = typeof q === "string" ? q : q.text || "";

          if (text === "ROLLBACK") {
            throw rollbackError;
          }

          if (text.includes("INSERT INTO product_events")) {
            throw insertError;
          }

          return { rows: [], rowCount: 1 };
        }),
        release: jest.fn(),
      };

      await withMockedDbService(client, async (mod) => {
        await expect(
          mod.cacheEvents([
            productEvent({
              id: "rollback-product-1",
              pubkey: "seller-1",
              created_at: 10,
            }),
          ])
        ).rejects.toThrow(insertError);
      });

      expect(client.release).toHaveBeenCalled();
      expect(errorSpy).toHaveBeenCalledWith(
        "Failed to rollback transaction:",
        rollbackError
      );
      expect(errorSpy).toHaveBeenCalledWith(
        "Failed to cache events batch:",
        insertError
      );
    } finally {
      errorSpy.mockRestore();
    }
  });

  test("cacheEvents groups events and runs transaction (calls BEGIN)", async () => {
    // Use isolated module loading so we can mock 'pg.Pool' before the module is imported
    const queries: string[] = [];
    const client: MockDbClient & { on: jest.Mock } = {
      query: jest.fn(async (q: QueryInput) => {
        const text = typeof q === "string" ? q : q.text || "";
        queries.push(text.trim().split("\n")[0] ?? "");
        return { rows: [], rowCount: 1 };
      }),
      release: jest.fn(),
      on: jest.fn(),
    };

    const pool: MockDbPool = {
      connect: jest.fn(async () => client),
      on: jest.fn(),
    };

    await jest.isolateModulesAsync(async () => {
      const prev = process.env.DATABASE_URL;
      process.env.DATABASE_URL = "postgres://test@localhost/testdb";
      try {
        jest.doMock("pg", () => ({
          Pool: class {
            constructor() {
              return pool;
            }
          },
        }));
        const mod = await import("../db-service");

        const events = [
          {
            id: "a1",
            pubkey: "u1",
            created_at: 1,
            kind: 17375,
            tags: [],
            content: "",
            sig: "",
          },
          {
            id: "r1",
            pubkey: "u1",
            created_at: 2,
            kind: 31555,
            tags: [["d", "prod1"]],
            content: "",
            sig: "",
          },
          {
            id: "p1",
            pubkey: "u2",
            created_at: 3,
            kind: 30402,
            tags: [],
            content: "",
            sig: "",
          },
        ];

        await mod.cacheEvents(events as NostrEvent[]);

        // Expect that a transaction was started
        expect(queries.some((q) => /BEGIN/i.test(q))).toBe(true);
        expect(queries.some((q) => /COMMIT/i.test(q))).toBe(true);
      } finally {
        process.env.DATABASE_URL = prev;
      }
    });
  });

  describe("getDbPool / closeDbPool (unit)", () => {
    test("getDbPool throws when DATABASE_URL is not configured", async () => {
      await jest.isolateModulesAsync(async () => {
        const prev = process.env.DATABASE_URL;
        delete process.env.DATABASE_URL;

        try {
          const mod = await import("../db-service");
          expect(() => mod.getDbPool()).toThrow(
            "DATABASE_URL environment variable is not set"
          );
        } finally {
          process.env.DATABASE_URL = prev;
        }
      });
    });

    test.each([
      [
        "a direct Neon host",
        "postgres://test@ep-test-1234.us-east-2.aws.neon.tech/testdb",
        "postgres://test@ep-test-1234-pooler.us-east-2.aws.neon.tech/testdb",
      ],
      [
        "a direct Neon host without credentials",
        "postgres://ep-test-1234.us-east-2.aws.neon.tech/testdb",
        "postgres://ep-test-1234-pooler.us-east-2.aws.neon.tech/testdb",
      ],
      [
        "a direct Neon host with a port, password and query",
        "postgresql://u:secret@ep-test-1234.us-east-2.aws.neon.tech:5432/testdb?sslmode=require",
        "postgresql://u:secret@ep-test-1234-pooler.us-east-2.aws.neon.tech:5432/testdb?sslmode=require",
      ],
      [
        "a direct Neon host with an unencoded @ in the password",
        "postgres://u:p@ss@ep-test-1234.us-east-2.aws.neon.tech/testdb",
        "postgres://u:p@ss@ep-test-1234-pooler.us-east-2.aws.neon.tech/testdb",
      ],
      [
        "an already pooled Neon host",
        "postgres://test@ep-test-1234-pooler.us-east-2.aws.neon.tech/testdb",
        "postgres://test@ep-test-1234-pooler.us-east-2.aws.neon.tech/testdb",
      ],
      [
        "an AWS RDS host in us-east-2",
        "postgres://test@db.abc123.us-east-2.rds.amazonaws.com:5432/testdb",
        "postgres://test@db.abc123.us-east-2.rds.amazonaws.com:5432/testdb",
      ],
      [
        "a local host with a Neon host in a query value",
        "postgres://u@localhost/db?application_name=worker@ep-demo.us-east-2.aws.neon.tech",
        "postgres://u@localhost/db?application_name=worker@ep-demo.us-east-2.aws.neon.tech",
      ],
      [
        "a local host with a Neon host in the path",
        "postgres://u@localhost/ep-demo.us-east-2.aws.neon.tech",
        "postgres://u@localhost/ep-demo.us-east-2.aws.neon.tech",
      ],
      [
        "a local host with a Neon host as the password",
        "postgres://u:ep-demo.us-east-2.aws.neon.tech@localhost/db",
        "postgres://u:ep-demo.us-east-2.aws.neon.tech@localhost/db",
      ],
      [
        "a Neon host in another region",
        "postgres://u@ep-demo.eu-west-2.aws.neon.tech/db",
        "postgres://u@ep-demo.eu-west-2.aws.neon.tech/db",
      ],
      [
        "a host that only ends in the Neon domain",
        "postgres://u@ep-demo.us-east-2.aws.neon.tech.example.com/db",
        "postgres://u@ep-demo.us-east-2.aws.neon.tech.example.com/db",
      ],
    ])(
      "getDbPool uses the right host for %s",
      async (_, databaseUrl, expected) => {
        await jest.isolateModulesAsync(async () => {
          const prev = process.env.DATABASE_URL;
          process.env.DATABASE_URL = databaseUrl;
          const connectionStrings: string[] = [];

          try {
            jest.doMock("pg", () => ({
              Pool: class {
                on = jest.fn();
                end = jest.fn(async () => undefined);
                connect = jest.fn(async () => ({
                  query: jest.fn(async () => ({ rows: [], rowCount: 1 })),
                  release: jest.fn(),
                }));
                constructor(options: FakePoolOptions) {
                  connectionStrings.push(options.connectionString);
                }
              },
            }));

            const mod = await import("../db-service");
            mod.getDbPool();

            expect(connectionStrings).toEqual([expected]);

            await mod.closeDbPool();
          } finally {
            process.env.DATABASE_URL = prev;
          }
        });
      }
    );

    test("getDbPool registers and logs idle pool errors", async () => {
      await jest.isolateModulesAsync(async () => {
        const prev = process.env.DATABASE_URL;
        process.env.DATABASE_URL =
          "postgres://test@ep-test-1234.us-east-2.aws.neon.tech/testdb";
        const errorSpy = jest
          .spyOn(console, "error")
          .mockImplementation(() => undefined);
        let idleErrorHandler: ((error: Error) => void) | undefined;

        try {
          const client: MockDbClient = {
            query: jest.fn(async () => ({ rows: [], rowCount: 1 })),
            release: jest.fn(),
          };
          const pool: MockDbPool = {
            connect: jest.fn(async () => client),
            on: jest.fn((event: string, handler: (error: Error) => void) => {
              if (event === "error") {
                idleErrorHandler = handler;
              }
            }),
            end: jest.fn(async () => undefined),
          };

          jest.doMock("pg", () => ({
            Pool: class {
              constructor(options: FakePoolOptions) {
                expect(options.connectionString).toBe(
                  "postgres://test@ep-test-1234-pooler.us-east-2.aws.neon.tech/testdb"
                );
                return pool;
              }
            },
          }));

          const mod = await import("../db-service");
          mod.getDbPool();

          const idleError = new Error("idle client failed");
          idleErrorHandler?.(idleError);

          expect(pool.on).toHaveBeenCalledWith("error", expect.any(Function));
          expect(errorSpy).toHaveBeenCalledWith(
            "Unexpected error on idle database client",
            idleError
          );

          await mod.closeDbPool();
        } finally {
          errorSpy.mockRestore();
          process.env.DATABASE_URL = prev;
        }
      });
    });

    test("getDbPool constructs pg.Pool and closeDbPool ends it", async () => {
      await jest.isolateModulesAsync(async () => {
        const prev = process.env.DATABASE_URL;
        process.env.DATABASE_URL = "postgres://test@localhost/testdb";
        try {
          let constructed = false;
          const client = {
            query: jest.fn(async () => ({ rows: [], rowCount: 1 })),
            release: jest.fn(),
          };
          class FakePool {
            opts: FakePoolOptions;
            ended = false;
            constructor(opts: FakePoolOptions) {
              constructed = true;
              this.opts = opts;
            }
            async connect() {
              return client;
            }
            on() {
              return;
            }
            async end() {
              this.ended = true;
            }
          }

          jest.doMock("pg", () => ({ Pool: FakePool }));

          const mod = await import("../db-service");
          const pool = mod.getDbPool();
          expect(constructed).toBe(true);
          expect(pool).toBeInstanceOf(FakePool);

          // close should call end() and allow recreation on next getDbPool
          await mod.closeDbPool();

          const pool2 = mod.getDbPool();
          expect(pool2).toBeInstanceOf(FakePool);
        } finally {
          process.env.DATABASE_URL = prev;
        }
      });
    });

    test("fetchProductByListingSlug maps JSONB tags to slug candidates and delegates matching", async () => {
      await jest.isolateModulesAsync(async () => {
        const prev = process.env.DATABASE_URL;
        process.env.DATABASE_URL = "postgres://test@localhost/testdb";
        try {
          const rows = [
            {
              id: "product-1",
              pubkey: "seller1234abcd",
              created_at: 123,
              kind: 30402,
              tags: [
                ["title", "Listing A"],
                ["d", "listing-a"],
              ],
              content: "matched content",
              sig: "sig-1",
            },
          ];
          const matchingCandidate = {
            row: rows[0],
            id: "product-1",
            pubkey: "seller1234abcd",
            title: "Listing A",
          };

          const client: MockDbClient = {
            query: jest.fn(async () => ({ rows, rowCount: 1 })),
            release: jest.fn(),
          };

          const pool: MockDbPool = {
            connect: jest.fn(async () => client),
            on: jest.fn(),
            end: jest.fn(async () => undefined),
          };

          const findListingBySlug = jest.fn(() => matchingCandidate);

          jest.doMock("../../url-slugs", () => ({
            findListingBySlug,
          }));

          jest.doMock("pg", () => ({
            Pool: class {
              constructor() {
                return pool;
              }
            },
          }));

          const mod = await import("../db-service");
          const event =
            await mod.fetchProductByListingSlug("Listing-A-seller12");

          expect(findListingBySlug).toHaveBeenCalledWith("Listing-A-seller12", [
            matchingCandidate,
          ]);
          expect(event).toEqual({
            id: "product-1",
            pubkey: "seller1234abcd",
            created_at: 123,
            kind: 30402,
            tags: [
              ["title", "Listing A"],
              ["d", "listing-a"],
            ],
            content: "matched content",
            sig: "sig-1",
          });
        } finally {
          jest.unmock("../../url-slugs");
          process.env.DATABASE_URL = prev;
        }
      });
    });

    test("fetchProductByListingSlug ignores rows without title tags and returns null when nothing matches", async () => {
      await jest.isolateModulesAsync(async () => {
        const prev = process.env.DATABASE_URL;
        process.env.DATABASE_URL = "postgres://test@localhost/testdb";
        try {
          const rows = [
            {
              id: "product-no-title-1",
              pubkey: "seller-1",
              created_at: 123,
              kind: 30402,
              tags: [["price", "10"]],
              content: "untitled-1",
              sig: "sig-1",
            },
            {
              id: "product-no-title-2",
              pubkey: "seller-2",
              created_at: 124,
              kind: 30402,
              tags: [["d", "listing-a"]],
              content: "untitled-2",
              sig: "sig-2",
            },
          ];
          const client: MockDbClient = {
            query: jest.fn(async () => ({ rows, rowCount: 2 })),
            release: jest.fn(),
          };

          const pool: MockDbPool = {
            connect: jest.fn(async () => client),
            on: jest.fn(),
            end: jest.fn(async () => undefined),
          };

          const findListingBySlug = jest.fn(() => null);

          jest.doMock("../../url-slugs", () => ({
            findListingBySlug,
          }));

          jest.doMock("pg", () => ({
            Pool: class {
              constructor() {
                return pool;
              }
            },
          }));

          const mod = await import("../db-service");
          await expect(
            mod.fetchProductByListingSlug("Listing-A")
          ).resolves.toBeNull();
          expect(findListingBySlug).toHaveBeenCalledWith("Listing-A", []);
          expect(client.release).toHaveBeenCalled();
        } finally {
          jest.unmock("../../url-slugs");
          process.env.DATABASE_URL = prev;
        }
      });
    });

    test("fetchMarketplaceStats returns zeros when query fails", async () => {
      await jest.isolateModulesAsync(async () => {
        const prev = process.env.DATABASE_URL;
        process.env.DATABASE_URL = "postgres://test@localhost/testdb";
        const errorSpy = jest
          .spyOn(console, "error")
          .mockImplementation(() => undefined);
        try {
          const client: MockDbClient = {
            query: jest.fn(async () => {
              throw new Error("stats query failed");
            }),
            release: jest.fn(),
          };

          const pool: MockDbPool = {
            connect: jest.fn(async () => client),
            on: jest.fn(),
            end: jest.fn(async () => undefined),
          };

          jest.doMock("pg", () => ({
            Pool: class {
              constructor() {
                return pool;
              }
            },
          }));

          const mod = await import("../db-service");
          await expect(mod.fetchMarketplaceStats()).resolves.toEqual({
            listingCount: 0,
            sellerCount: 0,
          });
          expect(client.release).toHaveBeenCalled();
          expect(errorSpy).toHaveBeenCalledWith(
            "fetchMarketplaceStats error:",
            expect.any(Error)
          );
        } finally {
          errorSpy.mockRestore();
          process.env.DATABASE_URL = prev;
        }
      });
    });

    test("fetchMarketplaceStats falls back to zero when aggregate row values are missing", async () => {
      await jest.isolateModulesAsync(async () => {
        const prev = process.env.DATABASE_URL;
        process.env.DATABASE_URL = "postgres://test@localhost/testdb";
        try {
          const client: MockDbClient = {
            query: jest.fn(async () => ({ rows: [{}] })),
            release: jest.fn(),
          };

          const pool: MockDbPool = {
            connect: jest.fn(async () => client),
            on: jest.fn(),
            end: jest.fn(async () => undefined),
          };

          jest.doMock("pg", () => ({
            Pool: class {
              constructor() {
                return pool;
              }
            },
          }));

          const mod = await import("../db-service");
          await expect(mod.fetchMarketplaceStats()).resolves.toEqual({
            listingCount: 0,
            sellerCount: 0,
          });
          expect(client.release).toHaveBeenCalled();
        } finally {
          process.env.DATABASE_URL = prev;
        }
      });
    });

    test("fetchProductByIdFromDb returns null on query error and releases client", async () => {
      await jest.isolateModulesAsync(async () => {
        const prev = process.env.DATABASE_URL;
        process.env.DATABASE_URL = "postgres://test@localhost/testdb";
        const errorSpy = jest
          .spyOn(console, "error")
          .mockImplementation(() => undefined);
        try {
          const client: MockDbClient = {
            query: jest.fn(async () => {
              throw new Error("product by id failed");
            }),
            release: jest.fn(),
          };

          const pool: MockDbPool = {
            connect: jest.fn(async () => client),
            on: jest.fn(),
            end: jest.fn(async () => undefined),
          };

          jest.doMock("pg", () => ({
            Pool: class {
              constructor() {
                return pool;
              }
            },
          }));

          const mod = await import("../db-service");
          await expect(
            mod.fetchProductByIdFromDb("product-x")
          ).resolves.toBeNull();
          expect(client.release).toHaveBeenCalled();
          expect(errorSpy).toHaveBeenCalledWith(
            "Failed to fetch product by id:",
            expect.any(Error)
          );
        } finally {
          errorSpy.mockRestore();
          process.env.DATABASE_URL = prev;
        }
      });
    });

    test("fetchProductByDTagAndPubkey returns null on query error and releases client", async () => {
      await jest.isolateModulesAsync(async () => {
        const prev = process.env.DATABASE_URL;
        process.env.DATABASE_URL = "postgres://test@localhost/testdb";
        const errorSpy = jest
          .spyOn(console, "error")
          .mockImplementation(() => undefined);
        try {
          const client: MockDbClient = {
            query: jest.fn(async () => {
              throw new Error("product by d-tag failed");
            }),
            release: jest.fn(),
          };

          const pool: MockDbPool = {
            connect: jest.fn(async () => client),
            on: jest.fn(),
            end: jest.fn(async () => undefined),
          };

          jest.doMock("pg", () => ({
            Pool: class {
              constructor() {
                return pool;
              }
            },
          }));

          const mod = await import("../db-service");
          await expect(
            mod.fetchProductByDTagAndPubkey("listing-x", "seller-x")
          ).resolves.toBeNull();
          expect(client.release).toHaveBeenCalled();
          expect(errorSpy).toHaveBeenCalledWith(
            "Failed to fetch product by d-tag and pubkey:",
            expect.any(Error)
          );
        } finally {
          errorSpy.mockRestore();
          process.env.DATABASE_URL = prev;
        }
      });
    });

    test("validateDiscountCode returns invalid on query error and releases client", async () => {
      await jest.isolateModulesAsync(async () => {
        const prev = process.env.DATABASE_URL;
        process.env.DATABASE_URL = "postgres://test@localhost/testdb";
        const errorSpy = jest
          .spyOn(console, "error")
          .mockImplementation(() => undefined);
        try {
          const client: MockDbClient = {
            query: jest.fn(async () => {
              throw new Error("validate discount failed");
            }),
            release: jest.fn(),
          };

          const pool: MockDbPool = {
            connect: jest.fn(async () => client),
            on: jest.fn(),
            end: jest.fn(async () => undefined),
          };

          jest.doMock("pg", () => ({
            Pool: class {
              constructor() {
                return pool;
              }
            },
          }));

          const mod = await import("../db-service");
          await expect(
            mod.validateDiscountCode("SAVE10", "merchant-1")
          ).resolves.toEqual({ valid: false });
          expect(client.release).toHaveBeenCalled();
          expect(errorSpy).toHaveBeenCalledWith(
            "Failed to validate discount code:",
            expect.any(Error)
          );
        } finally {
          errorSpy.mockRestore();
          process.env.DATABASE_URL = prev;
        }
      });
    });

    test("deleteDiscountCode logs, rethrows query errors, and releases client", async () => {
      await jest.isolateModulesAsync(async () => {
        const prev = process.env.DATABASE_URL;
        process.env.DATABASE_URL = "postgres://test@localhost/testdb";
        const errorSpy = jest
          .spyOn(console, "error")
          .mockImplementation(() => undefined);
        try {
          const deleteError = new Error("delete discount failed");
          const client: MockDbClient = {
            query: jest.fn(async (queryText: string) => {
              if (queryText.includes("DELETE FROM discount_codes")) {
                throw deleteError;
              }

              return { rows: [], rowCount: 1 };
            }),
            release: jest.fn(),
          };

          const pool: MockDbPool = {
            connect: jest.fn(async () => client),
            on: jest.fn(),
            end: jest.fn(async () => undefined),
          };

          jest.doMock("pg", () => ({
            Pool: class {
              constructor() {
                return pool;
              }
            },
          }));

          const mod = await import("../db-service");
          await expect(
            mod.deleteDiscountCode("SAVE10", "merchant-1")
          ).rejects.toThrow(deleteError);
          expect(client.release).toHaveBeenCalled();
          expect(errorSpy).toHaveBeenCalledWith(
            "Failed to delete discount code:",
            deleteError
          );
        } finally {
          errorSpy.mockRestore();
          process.env.DATABASE_URL = prev;
        }
      });
    });

    test("fetchProductByListingSlug returns null on query error and releases client", async () => {
      await jest.isolateModulesAsync(async () => {
        const prev = process.env.DATABASE_URL;
        process.env.DATABASE_URL = "postgres://test@localhost/testdb";
        const errorSpy = jest
          .spyOn(console, "error")
          .mockImplementation(() => undefined);
        try {
          const client: MockDbClient = {
            query: jest.fn(async () => {
              throw new Error("listing slug failed");
            }),
            release: jest.fn(),
          };

          const pool: MockDbPool = {
            connect: jest.fn(async () => client),
            on: jest.fn(),
            end: jest.fn(async () => undefined),
          };

          jest.doMock("pg", () => ({
            Pool: class {
              constructor() {
                return pool;
              }
            },
          }));

          const mod = await import("../db-service");
          await expect(
            mod.fetchProductByListingSlug("listing-a")
          ).resolves.toBeNull();
          expect(client.release).toHaveBeenCalled();
          expect(errorSpy).toHaveBeenCalledWith(
            "Failed to fetch product by listing slug:",
            expect.any(Error)
          );
        } finally {
          errorSpy.mockRestore();
          process.env.DATABASE_URL = prev;
        }
      });
    });

    test("fetchShopProfileByPubkeyFromDb returns null on query error and releases client", async () => {
      await jest.isolateModulesAsync(async () => {
        const prev = process.env.DATABASE_URL;
        process.env.DATABASE_URL = "postgres://test@localhost/testdb";
        const errorSpy = jest
          .spyOn(console, "error")
          .mockImplementation(() => undefined);
        try {
          const client: MockDbClient = {
            query: jest.fn(async () => {
              throw new Error("shop profile failed");
            }),
            release: jest.fn(),
          };

          const pool: MockDbPool = {
            connect: jest.fn(async () => client),
            on: jest.fn(),
            end: jest.fn(async () => undefined),
          };

          jest.doMock("pg", () => ({
            Pool: class {
              constructor() {
                return pool;
              }
            },
          }));

          const mod = await import("../db-service");
          await expect(
            mod.fetchShopProfileByPubkeyFromDb("shop-owner")
          ).resolves.toBeNull();
          expect(client.release).toHaveBeenCalled();
          expect(errorSpy).toHaveBeenCalledWith(
            "Failed to fetch shop profile by pubkey:",
            expect.any(Error)
          );
        } finally {
          errorSpy.mockRestore();
          process.env.DATABASE_URL = prev;
        }
      });
    });

    test("fetchProfilePubkeyByNameSlug skips invalid JSON profile content", async () => {
      await jest.isolateModulesAsync(async () => {
        const prev = process.env.DATABASE_URL;
        process.env.DATABASE_URL = "postgres://test@localhost/testdb";
        try {
          const client: MockDbClient = {
            query: jest.fn(async () => ({
              rows: [
                { pubkey: "bad-json-pubkey", content: "{" },
                {
                  pubkey: "valid-pubkey",
                  content: JSON.stringify({ name: "Valid Shop" }),
                },
              ],
              rowCount: 2,
            })),
            release: jest.fn(),
          };

          const pool: MockDbPool = {
            connect: jest.fn(async () => client),
            on: jest.fn(),
            end: jest.fn(async () => undefined),
          };

          jest.doMock("pg", () => ({
            Pool: class {
              constructor() {
                return pool;
              }
            },
          }));

          const mod = await import("../db-service");
          await expect(
            mod.fetchProfilePubkeyByNameSlug("Valid-Shop")
          ).resolves.toBe("valid-pubkey");
          expect(client.release).toHaveBeenCalled();
        } finally {
          process.env.DATABASE_URL = prev;
        }
      });
    });

    test("fetchProfilePubkeyByNameSlug returns null on query error and releases client", async () => {
      await jest.isolateModulesAsync(async () => {
        const prev = process.env.DATABASE_URL;
        process.env.DATABASE_URL = "postgres://test@localhost/testdb";
        const errorSpy = jest
          .spyOn(console, "error")
          .mockImplementation(() => undefined);
        try {
          const client: MockDbClient = {
            query: jest.fn(async () => {
              throw new Error("profile slug failed");
            }),
            release: jest.fn(),
          };

          const pool: MockDbPool = {
            connect: jest.fn(async () => client),
            on: jest.fn(),
            end: jest.fn(async () => undefined),
          };

          jest.doMock("pg", () => ({
            Pool: class {
              constructor() {
                return pool;
              }
            },
          }));

          const mod = await import("../db-service");
          await expect(
            mod.fetchProfilePubkeyByNameSlug("Shop")
          ).resolves.toBeNull();
          expect(client.release).toHaveBeenCalled();
          expect(errorSpy).toHaveBeenCalledWith(
            "Failed to fetch profile pubkey by name slug:",
            expect.any(Error)
          );
        } finally {
          errorSpy.mockRestore();
          process.env.DATABASE_URL = prev;
        }
      });
    });

    test("fetchShopPubkeyBySlug returns null on query error and releases client", async () => {
      await jest.isolateModulesAsync(async () => {
        const prev = process.env.DATABASE_URL;
        process.env.DATABASE_URL = "postgres://test@localhost/testdb";
        const errorSpy = jest
          .spyOn(console, "error")
          .mockImplementation(() => undefined);
        try {
          const client: MockDbClient = {
            query: jest.fn(async () => {
              throw new Error("shop slug failed");
            }),
            release: jest.fn(),
          };

          const pool: MockDbPool = {
            connect: jest.fn(async () => client),
            on: jest.fn(),
            end: jest.fn(async () => undefined),
          };

          jest.doMock("pg", () => ({
            Pool: class {
              constructor() {
                return pool;
              }
            },
          }));

          const mod = await import("../db-service");
          await expect(mod.fetchShopPubkeyBySlug("shop")).resolves.toBeNull();
          expect(client.release).toHaveBeenCalled();
          expect(errorSpy).toHaveBeenCalledWith(
            "Failed to fetch shop pubkey by slug:",
            expect.any(Error)
          );
        } finally {
          errorSpy.mockRestore();
          process.env.DATABASE_URL = prev;
        }
      });
    });

    test("fetchCommunityByPubkeyAndIdentifier returns null on query error and releases client", async () => {
      await jest.isolateModulesAsync(async () => {
        const prev = process.env.DATABASE_URL;
        process.env.DATABASE_URL = "postgres://test@localhost/testdb";
        const errorSpy = jest
          .spyOn(console, "error")
          .mockImplementation(() => undefined);
        try {
          const client: MockDbClient = {
            query: jest.fn(async () => {
              throw new Error("community lookup failed");
            }),
            release: jest.fn(),
          };

          const pool: MockDbPool = {
            connect: jest.fn(async () => client),
            on: jest.fn(),
            end: jest.fn(async () => undefined),
          };

          jest.doMock("pg", () => ({
            Pool: class {
              constructor() {
                return pool;
              }
            },
          }));

          const mod = await import("../db-service");
          await expect(
            mod.fetchCommunityByPubkeyAndIdentifier(
              "community-owner",
              "community-id"
            )
          ).resolves.toBeNull();
          expect(client.release).toHaveBeenCalled();
          expect(errorSpy).toHaveBeenCalledWith(
            "Failed to fetch community by pubkey and identifier:",
            expect.any(Error)
          );
        } finally {
          errorSpy.mockRestore();
          process.env.DATABASE_URL = prev;
        }
      });
    });

    test("getUnreadMessageCount returns zero on query error and releases client", async () => {
      const errorSpy = jest
        .spyOn(console, "error")
        .mockImplementation(() => undefined);
      try {
        const client: MockDbClient = {
          query: jest.fn(async () => {
            throw new Error("unread count failed");
          }),
          release: jest.fn(),
        };

        await withMockedDbService(client, async (mod) => {
          await expect(mod.getUnreadMessageCount("buyer-1")).resolves.toBe(0);
        });

        expect(client.release).toHaveBeenCalled();
        expect(errorSpy).toHaveBeenCalledWith(
          "Failed to get unread message count:",
          expect.any(Error)
        );
      } finally {
        errorSpy.mockRestore();
      }
    });

    test("getOrderParticipants logs, rethrows query errors, and releases client", async () => {
      const errorSpy = jest
        .spyOn(console, "error")
        .mockImplementation(() => undefined);
      try {
        const orderError = new Error("order participants failed");
        const client: MockDbClient = {
          query: jest.fn(async () => {
            throw orderError;
          }),
          release: jest.fn(),
        };

        await withMockedDbService(client, async (mod) => {
          await expect(mod.getOrderParticipants("order-1")).rejects.toThrow(
            orderError
          );
        });

        expect(client.release).toHaveBeenCalled();
        expect(errorSpy).toHaveBeenCalledWith(
          "Failed to get order participants:",
          orderError
        );
      } finally {
        errorSpy.mockRestore();
      }
    });

    test("getVerifiedReviewers sends the listing as parameters and maps the rows", async () => {
      const merchant = "a".repeat(64);
      const client: MockDbClient = {
        query: jest.fn(async () => ({
          rows: [{ pubkey: "b".repeat(64) }, { pubkey: "c".repeat(64) }],
        })),
        release: jest.fn(),
      };

      await withMockedDbService(client, async (mod) => {
        await expect(
          mod.getVerifiedReviewers(merchant, "mug:blue")
        ).resolves.toEqual(["b".repeat(64), "c".repeat(64)]);
      });

      const [sql, params] = client.query.mock.calls[0];
      // Everything user-controlled is a parameter, never part of the SQL.
      expect(String(sql)).not.toContain("mug:blue");
      expect(String(sql)).not.toContain(merchant);
      expect(String(sql)).toContain("FROM review_events");
      expect(String(sql)).toContain("JOIN order_participants");
      expect(params).toEqual([
        merchant,
        `30402:${merchant}:mug:blue`,
        JSON.stringify([["d", `a:30402:${merchant}:mug:blue`]]),
      ]);
      expect(client.release).toHaveBeenCalled();
    });

    test("fetchReviewRepliesFromDb sends the listing as parameters and maps the rows", async () => {
      const merchant = "a".repeat(64);
      const client: MockDbClient = {
        query: jest.fn(async () => ({
          rows: [
            {
              id: "reply-1",
              pubkey: merchant,
              created_at: "1700000000",
              kind: "1111",
              tags: [["K", "31555"]],
              content: "Thanks!",
              sig: "sig",
            },
          ],
        })),
        release: jest.fn(),
      };

      await withMockedDbService(client, async (mod) => {
        await expect(
          mod.fetchReviewRepliesFromDb(merchant, "mug:blue")
        ).resolves.toEqual([
          {
            id: "reply-1",
            pubkey: merchant,
            created_at: 1700000000,
            kind: 1111,
            tags: [["K", "31555"]],
            content: "Thanks!",
            sig: "sig",
          },
        ]);
      });

      const [sql, params] = client.query.mock.calls[0];
      // Everything user-controlled is a parameter, never part of the SQL.
      expect(String(sql)).not.toContain("mug:blue");
      expect(String(sql)).not.toContain(merchant);
      expect(String(sql)).toContain("FROM community_events c");
      expect(String(sql)).toContain("c.kind = 1111");
      expect(String(sql)).toContain("c.pubkey = $1");
      expect(String(sql)).toContain("FROM review_events r");
      expect(String(sql)).toContain("LIMIT 500");
      expect(params).toEqual([
        merchant,
        `a:30402:${merchant}:mug:blue`,
        JSON.stringify([["d", `a:30402:${merchant}:mug:blue`]]),
      ]);
      expect(client.release).toHaveBeenCalled();
    });

    test("fetchReviewRepliesFromDb rethrows query errors and releases client", async () => {
      const client: MockDbClient = {
        query: jest.fn(async () => {
          throw new Error("review replies failed");
        }),
        release: jest.fn(),
      };

      await withMockedDbService(client, async (mod) => {
        await expect(
          mod.fetchReviewRepliesFromDb("a".repeat(64), "listing")
        ).rejects.toThrow("review replies failed");
      });

      expect(client.release).toHaveBeenCalled();
    });

    test("getVerifiedReviewers rethrows query errors and releases client", async () => {
      const client: MockDbClient = {
        query: jest.fn(async () => {
          throw new Error("verified reviewers failed");
        }),
        release: jest.fn(),
      };

      await withMockedDbService(client, async (mod) => {
        await expect(
          mod.getVerifiedReviewers("a".repeat(64), "listing")
        ).rejects.toThrow("verified reviewers failed");
      });

      expect(client.release).toHaveBeenCalled();
    });

    test("updateOrderStatus logs query errors and releases client", async () => {
      const errorSpy = jest
        .spyOn(console, "error")
        .mockImplementation(() => undefined);
      try {
        const client: MockDbClient = {
          query: jest.fn(async () => {
            throw new Error("update order status failed");
          }),
          release: jest.fn(),
        };

        await withMockedDbService(client, async (mod) => {
          await expect(
            mod.updateOrderStatus("order-1", "paid", "buyer-1", "message-1")
          ).resolves.toBeUndefined();
        });

        expect(client.release).toHaveBeenCalled();
        expect(errorSpy).toHaveBeenCalledWith(
          "Failed to update order status:",
          expect.any(Error)
        );
      } finally {
        errorSpy.mockRestore();
      }
    });

    test("getHighestOrderStatus returns the furthest status on any message of the order", async () => {
      // The buyer canceled on their message; the seller's newer message still
      // says confirmed because each side's write only reaches its own rows.
      const client: MockDbClient = {
        query: jest.fn(async () => ({
          rows: [{ order_status: "confirmed" }, { order_status: "canceled" }],
          rowCount: 2,
        })),
        release: jest.fn(),
      };

      await withMockedDbService(client, async (mod) => {
        await expect(mod.getHighestOrderStatus("order-1")).resolves.toBe(
          "canceled"
        );
      });

      expect(client.query).toHaveBeenCalledWith(
        expect.not.stringContaining("DISTINCT ON"),
        ["order-1"]
      );
      expect(client.release).toHaveBeenCalled();
    });

    test("getHighestOrderStatus returns undefined for an order with no status", async () => {
      const client: MockDbClient = {
        query: jest.fn(async () => ({ rows: [], rowCount: 0 })),
        release: jest.fn(),
      };

      await withMockedDbService(client, async (mod) => {
        await expect(
          mod.getHighestOrderStatus("order-1")
        ).resolves.toBeUndefined();
      });
    });

    test("getHighestOrderStatus rethrows query errors and releases client", async () => {
      const client: MockDbClient = {
        query: jest.fn(async () => {
          throw new Error("highest order status failed");
        }),
        release: jest.fn(),
      };

      await withMockedDbService(client, async (mod) => {
        await expect(mod.getHighestOrderStatus("order-1")).rejects.toThrow(
          "highest order status failed"
        );
      });

      expect(client.release).toHaveBeenCalled();
    });

    test("getOrderStatuses returns empty object on query error and releases client", async () => {
      const errorSpy = jest
        .spyOn(console, "error")
        .mockImplementation(() => undefined);
      try {
        const client: MockDbClient = {
          query: jest.fn(async () => {
            throw new Error("order statuses failed");
          }),
          release: jest.fn(),
        };

        await withMockedDbService(client, async (mod) => {
          await expect(
            mod.getOrderStatuses(["order-1", "order-2"])
          ).resolves.toEqual({});
        });

        expect(client.release).toHaveBeenCalled();
        expect(errorSpy).toHaveBeenCalledWith(
          "Failed to get order statuses:",
          expect.any(Error)
        );
      } finally {
        errorSpy.mockRestore();
      }
    });

    test("fetchAllProfilesFromDb returns empty array on query error and releases client", async () => {
      const errorSpy = jest
        .spyOn(console, "error")
        .mockImplementation(() => undefined);
      try {
        const client: MockDbClient = {
          query: jest.fn(async () => {
            throw new Error("fetch profiles failed");
          }),
          release: jest.fn(),
        };

        await withMockedDbService(client, async (mod) => {
          await expect(mod.fetchAllProfilesFromDb()).resolves.toEqual([]);
        });

        expect(client.release).toHaveBeenCalled();
        expect(errorSpy).toHaveBeenCalledWith(
          "Failed to fetch profiles from database:",
          expect.any(Error)
        );
      } finally {
        errorSpy.mockRestore();
      }
    });

    test("fetchAllWalletEventsFromDb returns empty array on query error and releases client", async () => {
      const errorSpy = jest
        .spyOn(console, "error")
        .mockImplementation(() => undefined);
      try {
        const client: MockDbClient = {
          query: jest.fn(async () => {
            throw new Error("fetch wallet failed");
          }),
          release: jest.fn(),
        };

        await withMockedDbService(client, async (mod) => {
          await expect(
            mod.fetchAllWalletEventsFromDb("wallet-owner")
          ).resolves.toEqual([]);
          await expect(
            mod.fetchAllWalletEventsFromDb("wallet-owner", { rethrow: true })
          ).rejects.toThrow("fetch wallet failed");
        });

        expect(client.release).toHaveBeenCalled();
        expect(errorSpy).toHaveBeenCalledWith(
          "Failed to fetch wallet events from database:",
          expect.any(Error)
        );
      } finally {
        errorSpy.mockRestore();
      }
    });

    test("addDiscountCode logs, rethrows query errors, and releases client", async () => {
      const errorSpy = jest
        .spyOn(console, "error")
        .mockImplementation(() => undefined);
      try {
        const discountError = new Error("add discount failed");
        const client: MockDbClient = {
          query: jest.fn(async () => {
            throw discountError;
          }),
          release: jest.fn(),
        };

        await withMockedDbService(client, async (mod) => {
          await expect(
            mod.addDiscountCode("SAVE10", "merchant-1", 10)
          ).rejects.toThrow(discountError);
        });

        expect(client.release).toHaveBeenCalled();
        expect(errorSpy).toHaveBeenCalledWith(
          "Failed to add discount code:",
          discountError
        );
      } finally {
        errorSpy.mockRestore();
      }
    });

    test("getDiscountCodesByPubkey returns empty array on query error and releases client", async () => {
      const errorSpy = jest
        .spyOn(console, "error")
        .mockImplementation(() => undefined);
      try {
        const client: MockDbClient = {
          query: jest.fn(async () => {
            throw new Error("fetch discounts failed");
          }),
          release: jest.fn(),
        };

        await withMockedDbService(client, async (mod) => {
          await expect(
            mod.getDiscountCodesByPubkey("merchant-1")
          ).resolves.toEqual([]);
        });

        expect(client.release).toHaveBeenCalled();
        expect(errorSpy).toHaveBeenCalledWith(
          "Failed to fetch discount codes:",
          expect.any(Error)
        );
      } finally {
        errorSpy.mockRestore();
      }
    });

    test("getDiscountCodesByPubkey maps numeric fields and null expirations", async () => {
      const client: MockDbClient = {
        query: jest.fn(async (q: QueryInput) => {
          const text = typeof q === "string" ? q : q.text || "";
          if (text.includes("FROM discount_codes WHERE pubkey = $1")) {
            return {
              rows: [
                {
                  code: "SAVE10",
                  discount_percentage: "10.5",
                  expiration: null,
                },
                {
                  code: "SAVE20",
                  discount_percentage: "20",
                  expiration: "12345",
                },
              ],
              rowCount: 2,
            };
          }
          return { rows: [], rowCount: 1 };
        }),
        release: jest.fn(),
      };

      await withMockedDbService(client, async (mod) => {
        await expect(
          mod.getDiscountCodesByPubkey("merchant-1")
        ).resolves.toEqual([
          {
            code: "SAVE10",
            discount_percentage: 10.5,
            expiration: null,
          },
          {
            code: "SAVE20",
            discount_percentage: 20,
            expiration: 12345,
          },
        ]);
      });

      expect(client.release).toHaveBeenCalled();
    });

    test("discount codes are stored, matched and deleted in upper case", async () => {
      const client: MockDbClient = {
        query: jest.fn(async (q: QueryInput) => {
          const text = typeof q === "string" ? q : q.text || "";
          if (text.includes("SELECT discount_percentage, expiration")) {
            return {
              rows: [{ discount_percentage: "20", expiration: null }],
              rowCount: 1,
            };
          }
          return { rows: [], rowCount: 1 };
        }),
        release: jest.fn(),
      };

      await withMockedDbService(client, async (mod) => {
        await mod.addDiscountCode("summer20", "merchant-1", 20);
        await expect(
          mod.validateDiscountCode("Summer20", "merchant-1")
        ).resolves.toEqual({ valid: true, discount_percentage: 20 });
        await mod.deleteDiscountCode("summer20", "merchant-1");
      });

      const calls = client.query.mock.calls.map(
        ([q, params]: [QueryInput, unknown[] | undefined]) => ({
          text: typeof q === "string" ? q : q.text || "",
          code: (typeof q === "object" && "values" in q
            ? (q as { values: unknown[] }).values
            : params)?.[0],
        })
      );
      const codeQueries = calls.filter((c) =>
        c.text.includes("discount_codes")
      );
      expect(codeQueries.map((c) => c.code)).toEqual([
        "SUMMER20",
        "SUMMER20",
        "SUMMER20",
        "SUMMER20",
      ]);
      // Codes saved in lower case before normalization still match, and
      // adding a code replaces an older spelling inside one transaction.
      expect(calls.map((c) => c.text.split(/\s+/)[0])).toEqual([
        "BEGIN",
        "DELETE",
        "INSERT",
        "COMMIT",
        "SELECT",
        "DELETE",
      ]);
      expect(codeQueries[0]!.text).toContain(
        "UPPER(code) = $1 AND pubkey = $2 AND code <> $1"
      );
      expect(codeQueries[2]!.text).toContain("WHERE UPPER(code) = $1");
      expect(codeQueries[3]!.text).toContain("WHERE UPPER(code) = $1");
    });

    test("addDiscountCode rolls back when the insert fails", async () => {
      const client: MockDbClient = {
        query: jest.fn(async (q: QueryInput) => {
          const text = typeof q === "string" ? q : q.text || "";
          if (text.includes("INSERT INTO discount_codes")) {
            throw new Error("insert failed");
          }
          return { rows: [], rowCount: 0 };
        }),
        release: jest.fn(),
      };

      await withMockedDbService(client, async (mod) => {
        await expect(
          mod.addDiscountCode("summer20", "merchant-1", 20)
        ).rejects.toThrow("insert failed");
      });

      expect(client.query).toHaveBeenLastCalledWith("ROLLBACK");
      expect(client.release).toHaveBeenCalled();
    });

    test("validateDiscountCode returns invalid for expired discount code", async () => {
      const client: MockDbClient = {
        query: jest.fn(async () => ({
          rows: [
            {
              discount_percentage: "15",
              expiration: Math.floor(Date.now() / 1000) - 60,
            },
          ],
          rowCount: 1,
        })),
        release: jest.fn(),
      };

      await withMockedDbService(client, async (mod) => {
        await expect(
          mod.validateDiscountCode("SAVE15", "merchant-1")
        ).resolves.toEqual({ valid: false });
      });

      expect(client.release).toHaveBeenCalled();
    });

    test("validateDiscountCode returns invalid for missing codes and valid for active codes", async () => {
      const client: MockDbClient = {
        query: jest.fn(async (_q: QueryInput, params?: unknown[]) => {
          if (params?.[0] === "MISSING") {
            return { rows: [], rowCount: 0 };
          }

          return {
            rows: [
              {
                discount_percentage: "12.5",
                expiration: Math.floor(Date.now() / 1000) + 60,
              },
            ],
            rowCount: 1,
          };
        }),
        release: jest.fn(),
      };

      await withMockedDbService(client, async (mod) => {
        await expect(
          mod.validateDiscountCode("MISSING", "merchant-1")
        ).resolves.toEqual({ valid: false });
        await expect(
          mod.validateDiscountCode("SAVE12", "merchant-1")
        ).resolves.toEqual({
          valid: true,
          discount_percentage: 12.5,
        });
      });

      expect(client.release).toHaveBeenCalled();
    });

    test("validateDiscountCode ignores spaces around a pasted code", async () => {
      const client: MockDbClient = {
        query: jest.fn(async (_q: QueryInput, params?: unknown[]) =>
          params?.[0] === "SAVE12"
            ? {
                rows: [{ discount_percentage: "12.5", expiration: null }],
                rowCount: 1,
              }
            : { rows: [], rowCount: 0 }
        ),
        release: jest.fn(),
      };

      await withMockedDbService(client, async (mod) => {
        await expect(
          mod.validateDiscountCode(" SAVE12 ", "merchant-1")
        ).resolves.toEqual({
          valid: true,
          discount_percentage: 12.5,
        });
      });
    });

    test("fetchCachedEvents returns empty array on query error and releases client", async () => {
      const errorSpy = jest
        .spyOn(console, "error")
        .mockImplementation(() => undefined);
      try {
        const client: MockDbClient = {
          query: jest.fn(async (q: QueryInput) => {
            const text = typeof q === "string" ? q : q.text || "";
            if (text.includes("FROM product_events WHERE kind = $1")) {
              throw new Error("fetch cached failed");
            }
            return { rows: [], rowCount: 1 };
          }),
          release: jest.fn(),
        };

        await withMockedDbService(client, async (mod) => {
          await expect(mod.fetchCachedEvents(30402)).resolves.toEqual([]);
        });

        expect(client.release).toHaveBeenCalled();
        expect(errorSpy).toHaveBeenCalledWith(
          "Failed to fetch cached events:",
          expect.any(Error)
        );
      } finally {
        errorSpy.mockRestore();
      }
    });

    test("deleteCachedEvent logs query errors and releases client", async () => {
      const errorSpy = jest
        .spyOn(console, "error")
        .mockImplementation(() => undefined);
      try {
        const deleteError = new Error("delete cached failed");
        const client: MockDbClient = {
          query: jest.fn(async (q: QueryInput) => {
            const text = typeof q === "string" ? q : q.text || "";
            if (text.includes("DELETE FROM product_events")) {
              throw deleteError;
            }
            return { rows: [], rowCount: 1 };
          }),
          release: jest.fn(),
        };

        await withMockedDbService(client, async (mod) => {
          await expect(
            mod.deleteCachedEvent("cached-event-1", 30402)
          ).resolves.toBeUndefined();
        });

        expect(client.release).toHaveBeenCalled();
        expect(errorSpy).toHaveBeenCalledWith(
          "Failed to delete cached event cached-event-1:",
          deleteError
        );
      } finally {
        errorSpy.mockRestore();
      }
    });

    test("deleteCachedEventsByIds logs rollback failures and releases client", async () => {
      const errorSpy = jest
        .spyOn(console, "error")
        .mockImplementation(() => undefined);
      try {
        const deleteError = new Error("delete cached batch failed");
        const rollbackError = new Error("rollback cached batch failed");
        const client: MockDbClient = {
          query: jest.fn(async (q: QueryInput) => {
            const text = typeof q === "string" ? q : q.text || "";

            if (text === "ROLLBACK") {
              throw rollbackError;
            }

            if (text.includes("WITH refs AS")) {
              throw deleteError;
            }

            return { rows: [], rowCount: 1 };
          }),
          release: jest.fn(),
        };

        await withMockedDbService(client, async (mod) => {
          await expect(
            mod.deleteCachedEventsByIds(["cached-event-1"])
          ).resolves.toBeUndefined();
        });

        expect(client.release).toHaveBeenCalled();
        expect(errorSpy).toHaveBeenCalledWith(
          "Failed to rollback transaction:",
          rollbackError
        );
        expect(errorSpy).toHaveBeenCalledWith(
          "Failed to delete cached events:",
          deleteError
        );
      } finally {
        errorSpy.mockRestore();
      }
    });

    test("cachedEventsBelongToPubkey logs, rethrows query errors, and releases client", async () => {
      const errorSpy = jest
        .spyOn(console, "error")
        .mockImplementation(() => undefined);
      try {
        const ownershipError = new Error("ownership lookup failed");
        const client: MockDbClient = {
          query: jest.fn(async (q: QueryInput) => {
            const text = typeof q === "string" ? q : q.text || "";
            if (text.includes("UNION ALL")) {
              throw ownershipError;
            }
            return { rows: [], rowCount: 1 };
          }),
          release: jest.fn(),
        };

        await withMockedDbService(client, async (mod) => {
          await expect(
            mod.cachedEventsBelongToPubkey(["event-1"], "owner-1")
          ).rejects.toThrow(ownershipError);
        });

        expect(client.release).toHaveBeenCalled();
        expect(errorSpy).toHaveBeenCalledWith(
          "Failed to verify cached event ownership:",
          ownershipError
        );
      } finally {
        errorSpy.mockRestore();
      }
    });

    // An empty page tells the browser the catalogue has ended, so an error
    // must not look like one.
    test("fetchAllProductsFromDb rejects on query error and releases client", async () => {
      const errorSpy = jest
        .spyOn(console, "error")
        .mockImplementation(() => undefined);
      try {
        const client: MockDbClient = {
          query: jest.fn(async (q: QueryInput) => {
            const text = typeof q === "string" ? q : q.text || "";
            if (text.includes("FROM product_events p")) {
              throw new Error("fetch products failed");
            }
            return { rows: [], rowCount: 1 };
          }),
          release: jest.fn(),
        };

        await withMockedDbService(client, async (mod) => {
          await expect(mod.fetchAllProductsFromDb()).rejects.toThrow(
            "fetch products failed"
          );
        });

        expect(client.release).toHaveBeenCalled();
      } finally {
        errorSpy.mockRestore();
      }
    });

    test("fetchAllMessagesFromDb returns empty array on query error and releases client", async () => {
      const errorSpy = jest
        .spyOn(console, "error")
        .mockImplementation(() => undefined);
      try {
        const client: MockDbClient = {
          query: jest.fn(async (q: QueryInput) => {
            const text = typeof q === "string" ? q : q.text || "";
            if (text.includes("FROM message_events WHERE 1=1")) {
              throw new Error("fetch messages failed");
            }
            return { rows: [], rowCount: 1 };
          }),
          release: jest.fn(),
        };

        await withMockedDbService(client, async (mod) => {
          await expect(mod.fetchAllMessagesFromDb("user-1")).resolves.toEqual(
            []
          );
        });

        expect(client.release).toHaveBeenCalled();
        expect(errorSpy).toHaveBeenCalledWith(
          "Failed to fetch messages from database:",
          expect.any(Error)
        );
      } finally {
        errorSpy.mockRestore();
      }
    });

    test("markMessagesAsRead logs query errors and releases client", async () => {
      const errorSpy = jest
        .spyOn(console, "error")
        .mockImplementation(() => undefined);
      try {
        const client: MockDbClient = {
          query: jest.fn(async (q: QueryInput) => {
            const text = typeof q === "string" ? q : q.text || "";
            if (text.includes("UPDATE message_events")) {
              throw new Error("mark read failed");
            }
            return { rows: [], rowCount: 1 };
          }),
          release: jest.fn(),
        };

        await withMockedDbService(client, async (mod) => {
          await expect(
            mod.markMessagesAsRead(["message-1"], "user-1")
          ).resolves.toBeUndefined();
        });

        expect(client.release).toHaveBeenCalled();
        expect(errorSpy).toHaveBeenCalledWith(
          "Failed to mark messages as read:",
          expect.any(Error)
        );
      } finally {
        errorSpy.mockRestore();
      }
    });

    test("fetchRelevantReportsFromDb returns empty array without connecting when no IDs are provided", async () => {
      await jest.isolateModulesAsync(async () => {
        const prev = process.env.DATABASE_URL;
        process.env.DATABASE_URL = "postgres://test@localhost/testdb";
        try {
          const client: MockDbClient = {
            query: jest.fn(async () => ({ rows: [], rowCount: 1 })),
            release: jest.fn(),
          };

          const pool: MockDbPool = {
            connect: jest.fn(async () => client),
            on: jest.fn(),
            end: jest.fn(async () => undefined),
          };

          jest.doMock("pg", () => ({
            Pool: class {
              constructor() {
                return pool;
              }
            },
          }));

          const mod = await import("../db-service");
          await expect(mod.fetchRelevantReportsFromDb([], [])).resolves.toEqual(
            []
          );
          expect(pool.connect).not.toHaveBeenCalled();
        } finally {
          process.env.DATABASE_URL = prev;
        }
      });
    });

    test("fetchRelevantReportsFromDb builds profile-only report filters with bounded limit", async () => {
      let reportQuery = "";
      let reportParams: unknown[] = [];
      const client: MockDbClient = {
        query: jest.fn(async (q: QueryInput, params?: unknown[]) => {
          const text = typeof q === "string" ? q : q.text || "";
          if (text.includes("FROM report_events")) {
            reportQuery = text;
            reportParams = params || [];
            return {
              rows: [
                {
                  id: "report-1",
                  pubkey: "reporter-1",
                  created_at: 10,
                  kind: 1984,
                  tags: [["p", "profile-1"]],
                  content: "profile report",
                  sig: "sig-report-1",
                },
              ],
              rowCount: 1,
            };
          }
          return { rows: [], rowCount: 1 };
        }),
        release: jest.fn(),
      };

      await withMockedDbService(client, async (mod) => {
        await expect(
          mod.fetchRelevantReportsFromDb([], ["profile-1"], 999)
        ).resolves.toHaveLength(1);
      });

      expect(reportQuery).toContain("elem->>0 = 'p'");
      expect(reportQuery).not.toContain("elem->>0 = 'e'");
      expect(reportParams).toEqual([["profile-1"], 500]);
      expect(client.release).toHaveBeenCalled();
    });

    test("fetchRelevantReportsFromDb builds product-only report filters with minimum bounded limit", async () => {
      let reportQuery = "";
      let reportParams: unknown[] = [];
      const client: MockDbClient = {
        query: jest.fn(async (q: QueryInput, params?: unknown[]) => {
          const text = typeof q === "string" ? q : q.text || "";
          if (text.includes("FROM report_events")) {
            reportQuery = text;
            reportParams = params || [];
          }
          return { rows: [], rowCount: 1 };
        }),
        release: jest.fn(),
      };

      await withMockedDbService(client, async (mod) => {
        await expect(
          mod.fetchRelevantReportsFromDb(["product-1"], [], 0)
        ).resolves.toEqual([]);
      });

      expect(reportQuery).toContain("elem->>0 = 'e'");
      expect(reportQuery).not.toContain("elem->>0 = 'p'");
      expect(reportParams).toEqual([["product-1"], 1]);
      expect(client.release).toHaveBeenCalled();
    });

    test("fetchRelevantReportsFromDb combines profile and product filters with OR", async () => {
      let reportQuery = "";
      let reportParams: unknown[] = [];
      const client: MockDbClient = {
        query: jest.fn(async (q: QueryInput, params?: unknown[]) => {
          const text = typeof q === "string" ? q : q.text || "";
          if (text.includes("FROM report_events")) {
            reportQuery = text;
            reportParams = params || [];
          }
          return { rows: [], rowCount: 1 };
        }),
        release: jest.fn(),
      };

      await withMockedDbService(client, async (mod) => {
        await expect(
          mod.fetchRelevantReportsFromDb(["product-1"], ["profile-1"], 50)
        ).resolves.toEqual([]);
      });

      expect(reportQuery).toContain("elem->>0 = 'p'");
      expect(reportQuery).toContain("elem->>0 = 'e'");
      expect(reportQuery).toMatch(/\)\s+OR\s+EXISTS/);
      expect(reportParams).toEqual([["profile-1"], ["product-1"], 50]);
      expect(client.release).toHaveBeenCalled();
    });

    test("fetchRelevantReportsFromDb returns empty array on query error and releases client", async () => {
      const errorSpy = jest
        .spyOn(console, "error")
        .mockImplementation(() => undefined);
      try {
        const client: MockDbClient = {
          query: jest.fn(async (q: QueryInput) => {
            const text = typeof q === "string" ? q : q.text || "";
            if (text.includes("FROM report_events")) {
              throw new Error("fetch reports failed");
            }
            return { rows: [], rowCount: 1 };
          }),
          release: jest.fn(),
        };

        await withMockedDbService(client, async (mod) => {
          await expect(
            mod.fetchRelevantReportsFromDb(["product-1"], ["profile-1"])
          ).resolves.toEqual([]);
        });

        expect(client.release).toHaveBeenCalled();
        expect(errorSpy).toHaveBeenCalledWith(
          "Failed to fetch relevant reports from database:",
          expect.any(Error)
        );
      } finally {
        errorSpy.mockRestore();
      }
    });

    test("cacheEvent replaces latest-only events inside a transaction", async () => {
      const queries: string[] = [];
      const client: MockDbClient = {
        query: jest.fn(async (q: QueryInput) => {
          const text = typeof q === "string" ? q : q.text || "";
          queries.push(text);
          return { rows: [], rowCount: 1 };
        }),
        release: jest.fn(),
      };

      await withMockedDbService(client, async (mod) => {
        await mod.cacheEvent(
          latestOnlyEvent({
            id: "wallet-latest-1",
            pubkey: "wallet-owner",
            kind: 17375,
          })
        );
      });

      expect(queries).toContain("BEGIN");
      expect(
        queries.some((query) => query.includes("DELETE FROM wallet_events"))
      ).toBe(true);
      expect(
        queries.some((query) => query.includes("INSERT INTO wallet_events"))
      ).toBe(true);
      expect(queries).toContain("COMMIT");
      expect(client.release).toHaveBeenCalled();
    });

    test("cacheEvent replaces reviews for the same d tag inside a transaction", async () => {
      const queries: Array<{ text: string; values?: unknown[] }> = [];
      const client: MockDbClient = {
        query: jest.fn(async (q: QueryInput) => {
          if (typeof q === "string") {
            queries.push({ text: q });
          } else {
            queries.push({ text: q.text || "", values: (q as any).values });
          }
          return { rows: [], rowCount: 1 };
        }),
        release: jest.fn(),
      };

      await withMockedDbService(client, async (mod) => {
        await mod.cacheEvent(
          reviewEvent({
            id: "review-latest-1",
            pubkey: "reviewer-1",
            tags: [["d", "product-d-tag"]],
          })
        );
      });

      expect(queries.some((query) => query.text === "BEGIN")).toBe(true);
      expect(
        queries.some(
          (query) =>
            query.text.includes("DELETE FROM review_events") &&
            query.values?.[2] === JSON.stringify([["d", "product-d-tag"]])
        )
      ).toBe(true);
      expect(
        queries.some((query) =>
          query.text.includes("INSERT INTO review_events")
        )
      ).toBe(true);
      expect(queries.some((query) => query.text === "COMMIT")).toBe(true);
      expect(client.release).toHaveBeenCalled();
    });

    test("cacheEvent only stores a replaceable event if no newer one exists", async () => {
      const queries: Array<{ text: string; values?: unknown[] }> = [];
      const client: MockDbClient = {
        query: jest.fn(async (q: QueryInput, params?: unknown[]) => {
          if (typeof q === "string") {
            queries.push({ text: q, values: params });
          } else {
            queries.push({ text: q.text || "", values: (q as any).values });
          }
          return { rows: [], rowCount: 1 };
        }),
        release: jest.fn(),
      };

      await withMockedDbService(client, async (mod) => {
        await mod.cacheEvent(
          latestOnlyEvent({
            id: "profile-1",
            pubkey: "profile-owner",
            kind: 30019,
            created_at: 500,
          })
        );
      });

      const lock = queries.find((query) =>
        query.text.includes("pg_advisory_xact_lock")
      );
      expect(lock?.values).toEqual(["profile_events:profile-owner:30019:"]);

      const del = queries.find((query) =>
        query.text.includes("DELETE FROM profile_events")
      );
      expect(del?.text).toContain("created_at <");
      expect(del?.values).toEqual(["profile-owner", 30019, "profile-1", 500]);

      const insert = queries.find((query) =>
        query.text.includes("INSERT INTO profile_events")
      );
      expect(insert?.text).toContain("WHERE NOT EXISTS");
      expect(insert?.text).toContain("created_at > $3");

      const order = queries.map((query) => query.text);
      expect(order.indexOf("BEGIN")).toBeLessThan(
        order.findIndex((text) => text.includes("pg_advisory_xact_lock"))
      );
      expect(order[order.length - 1]).toBe("COMMIT");
    });

    test("cacheEvent scopes community replacement to the d tag", async () => {
      const queries: Array<{ text: string; values?: unknown[] }> = [];
      const client: MockDbClient = {
        query: jest.fn(async (q: QueryInput) => {
          if (typeof q !== "string") {
            queries.push({ text: q.text || "", values: (q as any).values });
          }
          return { rows: [], rowCount: 1 };
        }),
        release: jest.fn(),
      };

      await withMockedDbService(client, async (mod) => {
        await mod.cacheEvent(
          latestOnlyEvent({
            id: "community-1",
            pubkey: "community-owner",
            kind: 34550,
            tags: [["d", "community-a"]],
          })
        );
      });

      const del = queries.find((query) =>
        query.text.includes("DELETE FROM community_events")
      );
      expect(del?.text).toContain("tags @> $3::jsonb");
      expect(del?.values?.[2]).toBe(JSON.stringify([["d", "community-a"]]));
    });

    test("cacheEvent treats a missing d tag as the empty-string slot", async () => {
      const queries: Array<{ text: string; values?: unknown[] }> = [];
      const client: MockDbClient = {
        query: jest.fn(async (q: QueryInput, params?: unknown[]) => {
          if (typeof q === "string") {
            queries.push({ text: q, values: params });
          } else {
            queries.push({ text: q.text || "", values: (q as any).values });
          }
          return { rows: [], rowCount: 1 };
        }),
        release: jest.fn(),
      };

      await withMockedDbService(client, async (mod) => {
        await mod.cacheEvent(
          latestOnlyEvent({
            id: "community-no-d",
            pubkey: "community-owner",
            kind: 34550,
            tags: [],
          })
        );
      });

      const lock = queries.find((query) =>
        query.text.includes("pg_advisory_xact_lock")
      );
      expect(lock?.values).toEqual(["community_events:community-owner:34550:"]);

      const del = queries.find((query) =>
        query.text.includes("DELETE FROM community_events")
      );
      expect(del?.text).toContain("jsonb_array_elements(tags)");
      expect(del?.text).not.toContain("tags @>");
      expect(del?.values).toHaveLength(4);

      const insert = queries.find((query) =>
        query.text.includes("INSERT INTO community_events")
      );
      expect(insert?.text).toContain("jsonb_array_elements(tags)");
      expect(insert?.values).toHaveLength(7);
    });

    test("cacheEventStrict reports whether the event was stored", async () => {
      const makeClient = (insertedRows: number): MockDbClient => ({
        query: jest.fn(async (q: QueryInput) => {
          const text = typeof q === "string" ? q : q.text || "";
          return {
            rows: [],
            rowCount: text.includes("INSERT INTO") ? insertedRows : 0,
          };
        }),
        release: jest.fn(),
      });

      await withMockedDbService(makeClient(1), async (mod) => {
        await expect(
          mod.cacheEventStrict(latestOnlyEvent({ id: "fresh", kind: 30019 }))
        ).resolves.toBe(true);
      });
      await withMockedDbService(makeClient(0), async (mod) => {
        await expect(
          mod.cacheEventStrict(latestOnlyEvent({ id: "stale", kind: 30019 }))
        ).resolves.toBe(false);
      });
    });

    test("cacheEvents writes one candidate per slot and keeps different d tags apart", async () => {
      const inserts: Array<{ text: string; values?: unknown[] }> = [];
      const client: MockDbClient = {
        query: jest.fn(async (q: QueryInput) => {
          if (typeof q !== "string" && q.text?.includes("INSERT INTO")) {
            inserts.push({ text: q.text, values: (q as any).values });
          }
          return { rows: [], rowCount: 1 };
        }),
        release: jest.fn(),
      };

      await withMockedDbService(client, async (mod) => {
        await mod.cacheEvents([
          latestOnlyEvent({
            id: "p-old",
            pubkey: "u1",
            kind: 0,
            created_at: 1,
          }),
          latestOnlyEvent({
            id: "p-new",
            pubkey: "u1",
            kind: 0,
            created_at: 9,
          }),
          latestOnlyEvent({
            id: "c-a",
            pubkey: "u1",
            kind: 34550,
            created_at: 2,
            tags: [["d", "a"]],
          }),
          latestOnlyEvent({
            id: "c-b",
            pubkey: "u1",
            kind: 34550,
            created_at: 3,
            tags: [["d", "b"]],
          }),
        ]);
      });

      const insertedIds = inserts.map((insert) => insert.values?.[0]).sort();
      expect(insertedIds).toEqual(["c-a", "c-b", "p-new"]);
    });

    test("fetchCachedEvents applies all filters and maps event rows", async () => {
      let cachedQuery = "";
      let cachedParams: unknown[] = [];
      const client: MockDbClient = {
        query: jest.fn(async (q: QueryInput, params?: unknown[]) => {
          const text = typeof q === "string" ? q : q.text || "";
          if (text.includes("FROM product_events WHERE kind = $1")) {
            cachedQuery = text;
            cachedParams = params || [];
            return {
              rows: [
                {
                  id: "cached-1",
                  pubkey: "seller-1",
                  created_at: 20,
                  kind: 30402,
                  tags: [["d", "listing-1"]],
                  content: "cached content",
                  sig: "sig-cached-1",
                },
              ],
              rowCount: 1,
            };
          }
          return { rows: [], rowCount: 1 };
        }),
        release: jest.fn(),
      };

      await withMockedDbService(client, async (mod) => {
        await expect(
          mod.fetchCachedEvents(30402, {
            pubkey: "seller-1",
            since: 10,
            until: 30,
            limit: 5,
            offset: 2,
          })
        ).resolves.toEqual([
          {
            id: "cached-1",
            pubkey: "seller-1",
            created_at: 20,
            kind: 30402,
            tags: [["d", "listing-1"]],
            content: "cached content",
            sig: "sig-cached-1",
          },
        ]);
      });

      expect(cachedQuery).toContain("pubkey = $2");
      expect(cachedQuery).toContain("created_at >= $3");
      expect(cachedQuery).toContain("created_at <= $4");
      expect(cachedQuery).toContain("LIMIT $5");
      expect(cachedQuery).toContain("OFFSET $6");
      expect(cachedParams).toEqual([30402, "seller-1", 10, 30, 5, 2]);
      expect(client.release).toHaveBeenCalled();
    });

    test("deleteCachedEventsByIds deletes product refs, other tables, and commits", async () => {
      const queries: string[] = [];
      const client: MockDbClient = {
        query: jest.fn(async (q: QueryInput) => {
          const text = typeof q === "string" ? q : q.text || "";
          queries.push(text);
          return { rows: [], rowCount: 1 };
        }),
        release: jest.fn(),
      };

      await withMockedDbService(client, async (mod) => {
        await mod.deleteCachedEventsByIds(["event-1", "event-2"]);
      });

      expect(queries).toContain("BEGIN");
      expect(queries.some((query) => query.includes("WITH refs AS"))).toBe(
        true
      );
      expect(
        queries.some((query) => query.includes("DELETE FROM review_events"))
      ).toBe(true);
      expect(
        queries.some((query) =>
          query.includes("DELETE FROM contact_list_events")
        )
      ).toBe(true);
      expect(queries).toContain("COMMIT");
      expect(client.release).toHaveBeenCalled();
    });

    test("cachedEventsBelongToPubkey returns true only when every unique event is owned", async () => {
      const client: MockDbClient = {
        query: jest.fn(async (q: QueryInput) => {
          const text = typeof q === "string" ? q : q.text || "";
          if (text.includes("UNION ALL")) {
            return {
              rows: [
                { id: "event-1", pubkey: "owner-1" },
                { id: "event-2", pubkey: "owner-1" },
              ],
              rowCount: 2,
            };
          }
          return { rows: [], rowCount: 1 };
        }),
        release: jest.fn(),
      };

      await withMockedDbService(client, async (mod) => {
        await expect(
          mod.cachedEventsBelongToPubkey(
            ["event-1", "event-1", "event-2"],
            "owner-1"
          )
        ).resolves.toBe(true);
      });

      const unionQuery = client.query.mock.calls
        .map(([query]) =>
          typeof query === "string" ? query : query.text || ""
        )
        .find((query) => query.includes("UNION ALL"));
      expect(unionQuery).toContain("contact_list_events");
      expect(client.release).toHaveBeenCalled();
    });

    test("cachedEventsBelongToPubkey returns false for foreign or missing rows", async () => {
      const client: MockDbClient = {
        query: jest.fn(async (q: QueryInput) => {
          const text = typeof q === "string" ? q : q.text || "";
          if (text.includes("UNION ALL")) {
            return {
              rows: [{ id: "event-1", pubkey: "other-owner" }],
              rowCount: 1,
            };
          }
          return { rows: [], rowCount: 1 };
        }),
        release: jest.fn(),
      };

      await withMockedDbService(client, async (mod) => {
        await expect(
          mod.cachedEventsBelongToPubkey(["event-1", "event-2"], "owner-1")
        ).resolves.toBe(false);
      });

      expect(client.release).toHaveBeenCalled();
    });

    // pg returns BIGINT columns as strings; Nostr events need a number, or
    // verifyEvent and time comparisons fail for whoever reads them.
    test.each<[string, (db: DbServiceModule) => Promise<unknown>]>([
      ["fetchAllProductsFromDb", (db) => db.fetchAllProductsFromDb()],
      ["fetchProductByIdFromDb", (db) => db.fetchProductByIdFromDb("event-1")],
      [
        "fetchProductByDTagAndPubkey",
        (db) => db.fetchProductByDTagAndPubkey("listing-1", "seller-1"),
      ],
      [
        "fetchProductByListingSlug",
        (db) => db.fetchProductByListingSlug("listing-1"),
      ],
      ["fetchAllProfilesFromDb", (db) => db.fetchAllProfilesFromDb()],
      [
        "fetchShopProfileByPubkeyFromDb",
        (db) => db.fetchShopProfileByPubkeyFromDb("seller-1"),
      ],
      [
        "fetchAllWalletEventsFromDb",
        (db) => db.fetchAllWalletEventsFromDb("seller-1"),
      ],
      [
        "fetchRelevantReportsFromDb",
        (db) => db.fetchRelevantReportsFromDb(["event-1"], []),
      ],
      [
        "fetchCommunityByPubkeyAndIdentifier",
        (db) => db.fetchCommunityByPubkeyAndIdentifier("seller-1", "c-1"),
      ],
    ])("%s returns created_at as a number", async (_, read) => {
      const row = {
        id: "event-1",
        pubkey: "seller-1",
        created_at: "1796880619",
        kind: 30402,
        tags: [
          ["d", "listing-1"],
          ["title", "listing-1"],
        ],
        content: "",
        sig: "sig",
      };
      const client: MockDbClient = {
        query: jest.fn(async (q: QueryInput) => {
          const text = typeof q === "string" ? q : q.text || "";
          return /^\s*SELECT/i.test(text) && text.includes("created_at")
            ? { rows: [row], rowCount: 1 }
            : { rows: [], rowCount: 0 };
        }),
        release: jest.fn(),
      };

      await withMockedDbService(client, async (db) => {
        const result = await read(db);
        const events = (Array.isArray(result) ? result : [result]) as {
          created_at: unknown;
        }[];
        expect(events.length).toBeGreaterThan(0);
        for (const event of events) expect(event.created_at).toBe(1796880619);
      });
    });

    test("fetchAllProductsFromDb maps rows from the latest-product query", async () => {
      const client: MockDbClient = {
        query: jest.fn(async (q: QueryInput) => {
          const text = typeof q === "string" ? q : q.text || "";
          if (text.includes("FROM product_events p")) {
            return {
              rows: [
                {
                  id: "product-1",
                  pubkey: "seller-1",
                  // pg returns BIGINT columns as strings.
                  created_at: "20",
                  kind: 30402,
                  tags: [["d", "listing-1"]],
                  content: "product content",
                  sig: "sig-product-1",
                },
              ],
              rowCount: 1,
            };
          }
          return { rows: [], rowCount: 1 };
        }),
        release: jest.fn(),
      };

      await withMockedDbService(client, async (mod) => {
        await expect(mod.fetchAllProductsFromDb(25, 5)).resolves.toEqual([
          {
            id: "product-1",
            pubkey: "seller-1",
            created_at: 20,
            kind: 30402,
            tags: [["d", "listing-1"]],
            content: "product content",
            sig: "sig-product-1",
          },
        ]);
      });

      expect(client.release).toHaveBeenCalled();
    });

    test("fetchAllMessagesFromDb maps PostgreSQL timestamps and read status", async () => {
      const client: MockDbClient = {
        query: jest.fn(async (q: QueryInput) => {
          const text = typeof q === "string" ? q : q.text || "";
          if (text.includes("FROM message_events WHERE 1=1")) {
            return {
              rows: [
                {
                  id: "message-1",
                  pubkey: "sender-1",
                  created_at: "20",
                  kind: 1059,
                  tags: [["p", "recipient-1"]],
                  content: "message content",
                  sig: "sig-message-1",
                  is_read: false,
                },
              ],
              rowCount: 1,
            };
          }
          return { rows: [], rowCount: 1 };
        }),
        release: jest.fn(),
      };

      await withMockedDbService(client, async (mod) => {
        await expect(mod.fetchAllMessagesFromDb()).resolves.toEqual([
          {
            id: "message-1",
            pubkey: "sender-1",
            created_at: 20,
            kind: 1059,
            tags: [["p", "recipient-1"]],
            content: "message content",
            sig: "sig-message-1",
            is_read: false,
          },
        ]);
      });

      expect(client.release).toHaveBeenCalled();
    });

    test("order helpers map participants, statuses, and status updates", async () => {
      const queries: Array<{ text: string; params?: unknown[] }> = [];
      const client: MockDbClient = {
        query: jest.fn(async (q: QueryInput, params?: unknown[]) => {
          const text = typeof q === "string" ? q : q.text || "";
          queries.push({ text, params });

          if (text.includes("FROM order_participants")) {
            return {
              rows: [
                {
                  order_id: "order-1",
                  source: "order_participants",
                  buyer_pubkey: "buyer-1",
                  seller_pubkey: "seller-1",
                },
              ],
              rowCount: 1,
            };
          }

          if (text.includes("SELECT DISTINCT ON (order_id)")) {
            return {
              rows: [
                { order_id: "order-1", order_status: "paid" },
                { order_id: "order-2", order_status: null },
              ],
              rowCount: 2,
            };
          }

          return { rows: [], rowCount: 1 };
        }),
        release: jest.fn(),
      };

      await withMockedDbService(client, async (mod) => {
        await expect(mod.getOrderParticipants("order-1")).resolves.toEqual({
          buyerPubkey: "buyer-1",
          sellerPubkey: "seller-1",
          source: "order_participants",
        });
        await expect(
          mod.getOrderStatuses(["order-1", "order-2"])
        ).resolves.toEqual({ "order-1": "paid" });
        await expect(
          mod.updateOrderStatus("order-1", "shipped", "seller-1")
        ).resolves.toBeUndefined();
      });

      expect(
        queries.some(
          (query) =>
            query.text.includes("UPDATE message_events") &&
            query.params?.[0] === "shipped"
        )
      ).toBe(true);
      expect(client.release).toHaveBeenCalled();
    });

    test("updateOrderStatus with messageId links message to order and updates status", async () => {
      const queries: { text: string; params?: any[] }[] = [];
      const client: MockDbClient = {
        query: jest.fn(async (q: QueryInput, params?: any[]) => {
          const text = typeof q === "string" ? q : q.text || "";
          queries.push({ text, params });
          return { rows: [], rowCount: 1 };
        }),
        release: jest.fn(),
      };

      await withMockedDbService(client, async (mod) => {
        await expect(
          mod.updateOrderStatus("order-1", "shipped", "seller-1", "message-1")
        ).resolves.toBeUndefined();
      });

      const messageUpdateQuery = queries.find(
        (q) =>
          q.text.includes("SET order_status = $1,") &&
          q.text.includes("order_id = $3")
      );
      expect(messageUpdateQuery).toBeDefined();
      expect(messageUpdateQuery?.params).toEqual([
        "shipped",
        "message-1",
        "order-1",
        "seller-1",
      ]);
      expect(
        messageUpdateQuery?.text.includes("(order_id IS NULL OR order_id = $3)")
      ).toBe(true);

      const orderUpdateQuery = queries.find(
        (q) =>
          q.text.includes("UPDATE message_events") &&
          q.text.includes("WHERE order_id = $2")
      );
      expect(orderUpdateQuery).toBeDefined();
      expect(orderUpdateQuery?.params).toEqual([
        "shipped",
        "order-1",
        "seller-1",
      ]);
      expect(client.release).toHaveBeenCalled();
    });

    test("profile and wallet fetch helpers map event rows", async () => {
      const client: MockDbClient = {
        query: jest.fn(async (q: QueryInput) => {
          const text = typeof q === "string" ? q : q.text || "";

          if (text.includes("FROM profile_events") && !text.includes("WHERE")) {
            return {
              rows: [
                {
                  id: "profile-1",
                  pubkey: "profile-owner",
                  created_at: 20,
                  kind: 0,
                  tags: [],
                  content: '{"name":"Profile"}',
                  sig: "sig-profile-1",
                },
              ],
              rowCount: 1,
            };
          }

          if (text.includes("FROM wallet_events")) {
            return {
              rows: [
                {
                  id: "wallet-1",
                  pubkey: "wallet-owner",
                  created_at: 30,
                  kind: 17375,
                  tags: [],
                  content: "wallet content",
                  sig: "sig-wallet-1",
                },
              ],
              rowCount: 1,
            };
          }

          return { rows: [], rowCount: 1 };
        }),
        release: jest.fn(),
      };

      await withMockedDbService(client, async (mod) => {
        await expect(mod.fetchAllProfilesFromDb()).resolves.toEqual([
          {
            id: "profile-1",
            pubkey: "profile-owner",
            created_at: 20,
            kind: 0,
            tags: [],
            content: '{"name":"Profile"}',
            sig: "sig-profile-1",
          },
        ]);
        await expect(
          mod.fetchAllWalletEventsFromDb("wallet-owner")
        ).resolves.toEqual([
          {
            id: "wallet-1",
            pubkey: "wallet-owner",
            created_at: 30,
            kind: 17375,
            tags: [],
            content: "wallet content",
            sig: "sig-wallet-1",
          },
        ]);
      });

      expect(client.release).toHaveBeenCalled();
    });

    test("thin cached fetch wrappers delegate to fetchCachedEvents", async () => {
      const queriedTables: string[] = [];
      const client: MockDbClient = {
        query: jest.fn(async (q: QueryInput) => {
          const text = typeof q === "string" ? q : q.text || "";
          const tableMatch = text.match(/FROM (\w+_events) WHERE kind = \$1/);
          if (tableMatch?.[1]) {
            queriedTables.push(tableMatch[1]);
          }
          return { rows: [], rowCount: 1 };
        }),
        release: jest.fn(),
      };

      await withMockedDbService(client, async (mod) => {
        await expect(mod.fetchAllReviewsFromDb()).resolves.toEqual([]);
        await expect(mod.fetchAllCommunitiesFromDb()).resolves.toEqual([]);
        await expect(mod.fetchRelayConfigFromDb("owner-1")).resolves.toEqual(
          []
        );
        await expect(mod.fetchBlossomConfigFromDb("owner-1")).resolves.toEqual(
          []
        );
      });

      expect(queriedTables).toEqual([
        "review_events",
        "community_events",
        "config_events",
        "config_events",
      ]);
      expect(client.release).toHaveBeenCalled();
    });

    test("product, shop, slug, and community lookup helpers map rows and null results", async () => {
      const client: MockDbClient = {
        query: jest.fn(async (q: QueryInput, params?: unknown[]) => {
          const text = typeof q === "string" ? q : q.text || "";

          if (text.includes("FROM product_events WHERE id = $1")) {
            if (params?.[0] === "missing-product") {
              return { rows: [], rowCount: 0 };
            }
            return {
              rows: [
                {
                  id: "product-1",
                  pubkey: "seller-1",
                  created_at: 20,
                  kind: 30402,
                  tags: [["d", "listing-1"]],
                  content: "product content",
                  sig: "sig-product-1",
                },
              ],
              rowCount: 1,
            };
          }

          if (
            text.includes("FROM product_events") &&
            text.includes("WHERE pubkey = $1")
          ) {
            if (params?.[1] === "missing-d-tag") {
              return { rows: [], rowCount: 0 };
            }
            return {
              rows: [
                {
                  id: "product-d-tag-1",
                  pubkey: "seller-1",
                  created_at: 30,
                  kind: 30402,
                  tags: [["d", "listing-1"]],
                  content: "d tag content",
                  sig: "sig-product-d-tag-1",
                },
              ],
              rowCount: 1,
            };
          }

          if (
            text.includes("FROM profile_events") &&
            text.includes("kind = 30019")
          ) {
            return {
              rows: [
                {
                  id: "shop-profile-1",
                  pubkey: "shop-owner",
                  created_at: 40,
                  kind: 30019,
                  tags: [],
                  content: '{"name":"Shop"}',
                  sig: "sig-shop-profile-1",
                },
              ],
              rowCount: 1,
            };
          }

          if (text.includes("FROM shop_slugs")) {
            return params?.[0] === "missing-shop"
              ? { rows: [], rowCount: 0 }
              : { rows: [{ pubkey: "shop-owner" }], rowCount: 1 };
          }

          if (text.includes("FROM community_events")) {
            return params?.[1] === "missing-community"
              ? { rows: [], rowCount: 0 }
              : {
                  rows: [
                    {
                      id: "community-1",
                      pubkey: "community-owner",
                      created_at: 50,
                      kind: 34550,
                      tags: [["d", "community-1"]],
                      content: "community content",
                      sig: "sig-community-1",
                    },
                  ],
                  rowCount: 1,
                };
          }

          return { rows: [], rowCount: 1 };
        }),
        release: jest.fn(),
      };

      await withMockedDbService(client, async (mod) => {
        await expect(
          mod.fetchProductByIdFromDb("product-1")
        ).resolves.toMatchObject({
          id: "product-1",
        });
        await expect(
          mod.fetchProductByIdFromDb("missing-product")
        ).resolves.toBeNull();
        await expect(
          mod.fetchProductByDTagAndPubkey("listing-1", "seller-1")
        ).resolves.toMatchObject({ id: "product-d-tag-1" });
        await expect(
          mod.fetchProductByDTagAndPubkey("missing-d-tag", "seller-1")
        ).resolves.toBeNull();
        await expect(
          mod.fetchShopProfileByPubkeyFromDb("shop-owner")
        ).resolves.toMatchObject({ id: "shop-profile-1" });
        await expect(mod.fetchShopPubkeyBySlug(" Shop-One ")).resolves.toBe(
          "shop-owner"
        );
        await expect(
          mod.fetchShopPubkeyBySlug("missing-shop")
        ).resolves.toBeNull();
        await expect(
          mod.fetchCommunityByPubkeyAndIdentifier(
            "community-owner",
            "community-1"
          )
        ).resolves.toMatchObject({ id: "community-1" });
        await expect(
          mod.fetchCommunityByPubkeyAndIdentifier(
            "community-owner",
            "missing-community"
          )
        ).resolves.toBeNull();
      });

      expect(client.release).toHaveBeenCalled();
    });

    test("fetchProfilePubkeyByNameSlug handles duplicate exact and disambiguated matches", async () => {
      const client: MockDbClient = {
        query: jest.fn(async () => ({
          rows: [
            {
              pubkey: "abcdef12-first",
              content: JSON.stringify({ name: "Duplicated Shop" }),
            },
            {
              pubkey: "abcdef12-second",
              content: JSON.stringify({ name: "Duplicated Shop" }),
            },
            {
              pubkey: "12345678-unique",
              content: JSON.stringify({ name: "Unique Shop" }),
            },
          ],
          rowCount: 3,
        })),
        release: jest.fn(),
      };

      await withMockedDbService(client, async (mod) => {
        await expect(
          mod.fetchProfilePubkeyByNameSlug("Duplicated-Shop")
        ).resolves.toBeNull();
        await expect(
          mod.fetchProfilePubkeyByNameSlug("Unique-Shop-12345678")
        ).resolves.toBe("12345678-unique");
      });

      expect(client.release).toHaveBeenCalled();
    });

    test("markMessagesAsRead updates matching rows for author and recipient", async () => {
      await jest.isolateModulesAsync(async () => {
        const prev = process.env.DATABASE_URL;
        process.env.DATABASE_URL = "postgres://test@localhost/testdb";
        try {
          const client: MockDbClient = {
            query: jest.fn(async () => ({ rowCount: 1 })),
            release: jest.fn(),
          };

          const pool: MockDbPool = {
            connect: jest.fn(async () => client),
            on: jest.fn(),
          };

          jest.doMock("pg", () => ({
            Pool: class {
              constructor() {
                return pool;
              }
            },
          }));

          const mod = await import("../db-service");
          await mod.markMessagesAsRead(["msg-1", "msg-2"], "recipient-1");

          expect(client.query).toHaveBeenCalledWith(
            expect.stringContaining("UPDATE message_events"),
            [["msg-1", "msg-2"], "recipient-1"]
          );
        } finally {
          process.env.DATABASE_URL = prev;
        }
      });
    });

    test("getUnreadMessageCount returns the parsed unread count", async () => {
      await jest.isolateModulesAsync(async () => {
        const prev = process.env.DATABASE_URL;
        process.env.DATABASE_URL = "postgres://test@localhost/testdb";
        try {
          const client: MockDbClient = {
            query: jest.fn(async () => ({ rows: [{ count: "4" }] })),
            release: jest.fn(),
          };

          const pool: MockDbPool = {
            connect: jest.fn(async () => client),
            on: jest.fn(),
          };

          jest.doMock("pg", () => ({
            Pool: class {
              constructor() {
                return pool;
              }
            },
          }));

          const mod = await import("../db-service");
          await expect(mod.getUnreadMessageCount("buyer-1")).resolves.toBe(4);
          expect(client.query).toHaveBeenCalledWith(
            expect.stringContaining("jsonb_array_elements(tags)"),
            ["buyer-1"]
          );
        } finally {
          process.env.DATABASE_URL = prev;
        }
      });
    });

    test("getUnreadMessageCount counts unread messages where the user is the recipient", async () => {
      await jest.isolateModulesAsync(async () => {
        const prev = process.env.DATABASE_URL;
        process.env.DATABASE_URL = "postgres://test@localhost/testdb";
        try {
          const client: MockDbClient = {
            query: jest.fn(async (queryText: string) => {
              if (queryText.includes("jsonb_array_elements(tags)")) {
                return { rows: [{ count: "2" }] };
              }

              return { rows: [{ count: "0" }] };
            }),
            release: jest.fn(),
          };

          const pool: MockDbPool = {
            connect: jest.fn(async () => client),
            on: jest.fn(),
          };

          jest.doMock("pg", () => ({
            Pool: class {
              constructor() {
                return pool;
              }
            },
          }));

          const mod = await import("../db-service");
          await expect(mod.getUnreadMessageCount("recipient-1")).resolves.toBe(
            2
          );
          expect(client.query).toHaveBeenCalledWith(
            expect.stringContaining("OR EXISTS"),
            ["recipient-1"]
          );
        } finally {
          process.env.DATABASE_URL = prev;
        }
      });
    });

    test("deleteCachedEvent issues DELETE for known kind and is no-op for unknown kind", async () => {
      const prev = process.env.DATABASE_URL;
      try {
        // First: known kind, ensure DELETE is issued
        await jest.isolateModulesAsync(async () => {
          process.env.DATABASE_URL = "postgres://test@localhost/testdb";

          const client: MockDbClient = {
            query: jest.fn(async () => ({ rowCount: 1 })),
            release: jest.fn(),
          };

          const pool: MockDbPool = {
            connect: jest.fn(async () => client),
            on: jest.fn(),
          };

          jest.doMock("pg", () => ({
            Pool: class {
              constructor() {
                return pool;
              }
            },
          }));

          const mod = await import("../db-service");
          await mod.deleteCachedEvent("evt-123", 30402);
          expect(pool.connect).toHaveBeenCalled();
          expect(client.query).toHaveBeenCalledWith(
            expect.stringContaining("DELETE FROM product_events"),
            ["evt-123"]
          );
        });

        // Second: unknown kind should not call DB (fresh module to avoid init side-effects)
        await jest.isolateModulesAsync(async () => {
          process.env.DATABASE_URL = "postgres://test@localhost/testdb";

          const client2: MockDbClient = {
            query: jest.fn(async () => ({ rowCount: 1 })),
            release: jest.fn(),
          };

          const pool2: MockDbPool = {
            connect: jest.fn(async () => client2),
            on: jest.fn(),
          };

          jest.doMock("pg", () => ({
            Pool: class {
              constructor() {
                return pool2;
              }
            },
          }));

          const mod2 = await import("../db-service");
          await mod2.deleteCachedEvent("evt-999", 999999);
          expect(pool2.connect).not.toHaveBeenCalled();
          expect(client2.query).not.toHaveBeenCalled();
        });
      } finally {
        process.env.DATABASE_URL = prev;
      }
    });
  });

  describe("db-service with Testcontainers (discounts, stats, cached events)", () => {
    maybeItTc(
      "keeps order participants first-write-wins and immutable",
      async () => {
        await withPostgresDbService(async (db) => {
          await waitForTables(db, ["order_participants", "mcp_orders"]);

          const registration = {
            orderId: "7f0c1a52-3d4e-4b6f-8a9b-0c1d2e3f4a5b",
            buyerPubkey: "1".repeat(64),
            sellerPubkey: "2".repeat(64),
            productAddress: `30402:${"2".repeat(64)}:listing-1`,
          };

          await expect(
            db.registerOrderParticipants(registration)
          ).resolves.toBe("created");
          await expect(
            db.registerOrderParticipants(registration)
          ).resolves.toBe("existing");
          await expect(
            db.registerOrderParticipants({
              ...registration,
              buyerPubkey: "3".repeat(64),
            })
          ).resolves.toBe("conflict");

          const client = await db.getDbPool().connect();
          try {
            await expect(
              client.query(
                `UPDATE order_participants SET buyer_pubkey = $1 WHERE order_id = $2`,
                ["3".repeat(64), registration.orderId]
              )
            ).rejects.toThrow("order_participants rows are immutable");
            await expect(
              client.query(
                `DELETE FROM order_participants WHERE order_id = $1`,
                [registration.orderId]
              )
            ).rejects.toThrow("order_participants rows are immutable");
          } finally {
            client.release();
          }

          await expect(
            db.getOrderParticipants(registration.orderId)
          ).resolves.toEqual({
            buyerPubkey: registration.buyerPubkey,
            sellerPubkey: registration.sellerPubkey,
            source: "order_participants",
          });
          await expect(
            db.getOrderParticipants("unknown-order")
          ).resolves.toBeNull();
        });
      }
    );

    maybeItTc(
      "verifies a reviewer only with a registered order the seller shipped",
      async () => {
        await withPostgresDbService(async (db) => {
          await waitForTables(db, [
            "order_participants",
            "mcp_orders",
            "message_events",
            "review_events",
          ]);

          const merchant = "m".repeat(64);
          const otherSeller = "x".repeat(64);
          const listing = "mug:blue";
          const address = `30402:${merchant}:${listing}`;
          let sequence = 0;
          const nextId = () => `id-${++sequence}`;

          const review = async (pubkey: string, productAddress = address) => {
            await db.cacheEvent(
              reviewEvent({
                id: nextId(),
                pubkey,
                created_at: 1000 + sequence,
                tags: [
                  ["d", `a:${productAddress}`],
                  ["rating", "1", "thumb"],
                ],
              })
            );
          };
          const register = async (
            buyer: string,
            productAddress = address,
            seller = merchant
          ) => {
            const orderId = nextId();
            await expect(
              db.registerOrderParticipants({
                orderId,
                buyerPubkey: buyer,
                sellerPubkey: seller,
                productAddress,
              })
            ).resolves.toBe("created");
            return orderId;
          };
          // A cached gift wrap addressed to `recipient` (random signer key).
          const giftWrap = async (recipient: string) => {
            const id = nextId();
            const client = await db.getDbPool().connect();
            try {
              await client.query(
                `INSERT INTO message_events (id, pubkey, created_at, kind, tags, content, sig)
                 VALUES ($1, $2, $3, 1059, $4::jsonb, '', 'sig')`,
                [
                  id,
                  `random-${id}`,
                  sequence,
                  JSON.stringify([["p", recipient, "wss://relay.example"]]),
                ]
              );
            } finally {
              client.release();
            }
            return id;
          };
          // Status written the way update-order-status writes it.
          const setStatus = async (
            orderId: string,
            status: string,
            actor: string
          ) => {
            await db.updateOrderStatus(
              orderId,
              status,
              actor,
              await giftWrap(actor)
            );
          };
          const mcpOrder = async (
            buyer: string,
            status: string,
            mcpBuyer = buyer
          ) => {
            const orderId = `mcp_${++sequence}_ab`;
            await db.registerOrderParticipants({
              orderId,
              buyerPubkey: buyer,
              sellerPubkey: merchant,
              productAddress: address,
            });
            const client = await db.getDbPool().connect();
            try {
              await client.query(
                `INSERT INTO mcp_orders (order_id, buyer_pubkey, seller_pubkey, product_id, amount_total, order_status)
                 VALUES ($1, $2, $3, 'product', 10, $4)`,
                [orderId, mcpBuyer, merchant, status]
              );
            } finally {
              client.release();
            }
          };
          const buyer = (name: string) => name.padEnd(64, "0");

          // Verified.
          const shipped = buyer("a1");
          await review(shipped);
          await setStatus(await register(shipped), "shipped", merchant);

          const completed = buyer("a2");
          await review(completed);
          await setStatus(await register(completed), "completed", merchant);

          const mcpShipped = buyer("a3");
          await review(mcpShipped);
          await mcpOrder(mcpShipped, "shipped");

          const mcpDelivered = buyer("a4");
          await review(mcpDelivered);
          await mcpOrder(mcpDelivered, "delivered");

          const canceledAndShipped = buyer("a5");
          await review(canceledAndShipped);
          const canceledOrder = await register(canceledAndShipped);
          await setStatus(canceledOrder, "shipped", merchant);
          await setStatus(canceledOrder, "canceled", canceledAndShipped);
          await setStatus(
            await register(canceledAndShipped),
            "shipped",
            merchant
          );

          // Not verified.
          const rowOnly = buyer("b1");
          await review(rowOnly);
          await register(rowOnly);

          const confirmed = buyer("b2");
          await review(confirmed);
          await setStatus(await register(confirmed), "confirmed", merchant);

          const revoked = buyer("b3");
          await review(revoked);
          const revokedOrder = await register(revoked);
          await setStatus(revokedOrder, "shipped", merchant);
          await setStatus(revokedOrder, "pending", merchant);

          const buyerSetShipped = buyer("b4");
          await review(buyerSetShipped);
          await setStatus(
            await register(buyerSetShipped),
            "shipped",
            buyerSetShipped
          );

          const otherSellerShipped = buyer("b5");
          await review(otherSellerShipped);
          await setStatus(
            await register(otherSellerShipped),
            "shipped",
            otherSeller
          );

          const canceled = buyer("b6");
          await review(canceled);
          const onlyCanceled = await register(canceled);
          await setStatus(onlyCanceled, "shipped", merchant);
          await setStatus(onlyCanceled, "canceled", canceled);

          const otherProduct = buyer("b7");
          await review(otherProduct);
          await setStatus(
            await register(otherProduct, `30402:${merchant}:other`),
            "shipped",
            merchant
          );

          const notTheBuyer = buyer("b8");
          await review(notTheBuyer);
          await setStatus(await register(buyer("c1")), "shipped", merchant);

          const noReview = buyer("b9");
          await review(noReview, `30402:${merchant}:other`);
          await setStatus(await register(noReview), "shipped", merchant);

          await review(merchant);
          await setStatus(await register(merchant), "shipped", merchant);

          const mcpPending = buyer("ba");
          await review(mcpPending);
          await mcpOrder(mcpPending, "confirmed");

          const mcpMismatch = buyer("bb");
          await review(mcpMismatch);
          await mcpOrder(mcpMismatch, "shipped", buyer("c2"));

          await expect(
            db.getVerifiedReviewers(merchant, listing)
          ).resolves.toEqual([
            shipped,
            completed,
            mcpShipped,
            mcpDelivered,
            canceledAndShipped,
          ]);
          await expect(
            db.getVerifiedReviewers(merchant, "unknown")
          ).resolves.toEqual([]);
        });
      }
    );

    maybeItTc(
      "returns only the seller's replies to cached reviews of the listing",
      async () => {
        await withPostgresDbService(async (db) => {
          await waitForTables(db, ["community_events", "review_events"]);

          const merchant = "m".repeat(64);
          const otherSeller = "x".repeat(64);
          const listing = "mug:blue";
          const alice = "a".repeat(64);
          const bob = "b".repeat(64);
          const carol = "c".repeat(64);
          const reviewD = (seller: string, d: string) =>
            `a:30402:${seller}:${d}`;
          const reviewAddress = (
            reviewer: string,
            seller = merchant,
            d = listing
          ) => `31555:${reviewer}:${reviewD(seller, d)}`;

          await db.cacheEvent(
            reviewEvent({
              id: "review-alice",
              pubkey: alice,
              tags: [
                ["d", reviewD(merchant, listing)],
                ["rating", "1", "thumb"],
              ],
            })
          );
          await db.cacheEvent(
            reviewEvent({
              id: "review-bob-other",
              pubkey: bob,
              tags: [
                ["d", reviewD(merchant, "other")],
                ["rating", "1", "thumb"],
              ],
            })
          );

          const comment = (
            id: string,
            pubkey: string,
            address: string,
            rootKind = "31555",
            created_at = 100
          ): NostrEvent => ({
            id,
            pubkey,
            created_at,
            kind: 1111,
            tags: [
              ["A", address],
              ["K", rootKind],
              ["a", address],
              ["k", rootKind],
            ],
            content: id,
            sig: "sig",
          });

          for (const event of [
            comment("valid-old", merchant, reviewAddress(alice), "31555", 100),
            comment("valid-new", merchant, reviewAddress(alice), "31555", 200),
            // By the reviewer, not the seller.
            comment("by-reviewer", alice, reviewAddress(alice)),
            // Another seller's listing with the same d.
            comment(
              "other-seller",
              otherSeller,
              reviewAddress(alice, otherSeller)
            ),
            // A review of another listing.
            comment(
              "other-listing",
              merchant,
              reviewAddress(bob, merchant, "other")
            ),
            // A reviewer with no cached review of this listing.
            comment("no-review", merchant, reviewAddress(carol)),
            // Not a comment on a review.
            comment("not-k-31555", merchant, reviewAddress(alice), "30402"),
          ]) {
            await db.cacheEvent(event);
          }

          const replies = await db.fetchReviewRepliesFromDb(merchant, listing);
          expect(replies.map((reply) => reply.id)).toEqual([
            "valid-new",
            "valid-old",
          ]);
          expect(replies[0]).toMatchObject({
            pubkey: merchant,
            kind: 1111,
            created_at: 200,
          });
          await expect(
            db.fetchReviewRepliesFromDb(merchant, "unknown")
          ).resolves.toEqual([]);
        });
      }
    );

    maybeItTc(
      "refuses to register an order id that already has order messages",
      async () => {
        await withPostgresDbService(async (db) => {
          await waitForTables(db, ["order_participants", "message_events"]);

          const registration = {
            orderId: "9a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
            buyerPubkey: "1".repeat(64),
            sellerPubkey: "2".repeat(64),
            productAddress: `30402:${"2".repeat(64)}:listing-1`,
          };
          const client = await db.getDbPool().connect();
          try {
            // An order placed before order_participants existed: the seller
            // marked it shipped, so its message rows carry the order id.
            await client.query(
              `INSERT INTO message_events (id, pubkey, created_at, kind, tags, content, sig, order_id, order_status)
               VALUES ('old-wrap', 'random', 1, 1059, $1::jsonb, '', 'sig', $2, 'shipped')`,
              [
                JSON.stringify([["p", registration.sellerPubkey]]),
                "5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b",
              ]
            );

            await expect(
              db.registerOrderParticipants({
                ...registration,
                orderId: "5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b",
              })
            ).resolves.toBe("conflict");
            const stored = await client.query(
              `SELECT count(*) FROM order_participants WHERE order_id = $1`,
              ["5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b"]
            );
            expect(stored.rows[0].count).toBe("0");

            // A fresh checkout id registers, and a retry after the order got
            // status rows is still "existing".
            await expect(
              db.registerOrderParticipants(registration)
            ).resolves.toBe("created");
            await client.query(
              `INSERT INTO message_events (id, pubkey, created_at, kind, tags, content, sig, order_id, order_status)
               VALUES ('new-wrap', 'random', 2, 1059, '[]'::jsonb, '', 'sig', $1, 'shipped')`,
              [registration.orderId]
            );
            await expect(
              db.registerOrderParticipants(registration)
            ).resolves.toBe("existing");
          } finally {
            client.release();
          }
        });
      }
    );

    maybeItTc(
      "creates the message_events status indexes on fresh and migrated databases",
      async () => {
        const indexNames = async (db: DbServiceModule) => {
          const result = await db.getDbPool().query<{ indexname: string }>(
            `SELECT indexname FROM pg_indexes
               WHERE tablename = 'message_events'
                 AND indexname = ANY($1::text[])
               ORDER BY indexname`,
            [["idx_message_events_is_read", "idx_message_events_order_id"]]
          );
          return result.rows.map((row) => row.indexname);
        };
        const expected = [
          "idx_message_events_is_read",
          "idx_message_events_order_id",
        ];

        await withPostgresDbService(async (db) => {
          await db.getInitializedDbPool();
          await expect(indexNames(db)).resolves.toEqual(expected);
        });

        await withPostgresDbService(
          async (db) => {
            await db.getInitializedDbPool();
            await expect(indexNames(db)).resolves.toEqual(expected);
          },
          {
            // message_events as it was before is_read/order_status/order_id.
            beforeInit: async (databaseUrl) => {
              const { Pool } = await import("pg");
              const legacyPool = new Pool({ connectionString: databaseUrl });
              try {
                await legacyPool.query(`
                  CREATE TABLE message_events (
                      id TEXT PRIMARY KEY,
                      pubkey TEXT NOT NULL,
                      created_at BIGINT NOT NULL,
                      kind INTEGER NOT NULL,
                      tags JSONB NOT NULL,
                      content TEXT NOT NULL,
                      sig TEXT NOT NULL,
                      cached_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                      CONSTRAINT message_events_kind_check CHECK (kind = 1059)
                  );
                `);
              } finally {
                await legacyPool.end();
              }
            },
          }
        );
      }
    );

    maybeItTc(
      "persists immutable P2PK escrow commitments and one final ruling",
      async () => {
        await withPostgresDbService(async (db) => {
          await waitForTables(db, ["p2pk_escrow_orders"]);

          const registration = {
            orderId: "order-integration-1",
            invoiceOrderId: "invoice-order-integration-1",
            buyerNostrPubkey: "1".repeat(64),
            sellerNostrPubkey: "2".repeat(64),
            sellerCashuPubkey: "3".repeat(64),
            buyerCashuPubkey: "4".repeat(64),
            arbiterCashuPubkey: "5".repeat(64),
            amountSats: 42,
            locktime: 2_000_000_000,
            tokenHash: "6".repeat(64),
          };

          await expect(db.registerP2pkEscrowOrder(registration)).resolves.toBe(
            "created"
          );
          await expect(db.registerP2pkEscrowOrder(registration)).resolves.toBe(
            "existing"
          );
          await expect(
            db.registerP2pkEscrowOrder({
              ...registration,
              tokenHash: "7".repeat(64),
            })
          ).resolves.toBe("conflict");
          await expect(
            db.getP2pkEscrowOrder(registration.orderId)
          ).resolves.toEqual({ ...registration, rulingFor: null });

          await expect(
            db.recordP2pkEscrowRuling(registration.orderId, "buyer")
          ).resolves.toBe("recorded");
          await expect(
            db.recordP2pkEscrowRuling(registration.orderId, "buyer")
          ).resolves.toBe("already-recorded");
          await expect(
            db.recordP2pkEscrowRuling(registration.orderId, "seller")
          ).resolves.toBe("conflict");
        });
      }
    );

    /**
     * hodl_escrow_orders.accepted_at is the input to
     * evaluateHodlDisputeActionability's SELLER_DISPUTE_TIMEOUT_SECONDS
     * arithmetic, so it has to survive the trip to Postgres and back as one
     * absolute instant. It shipped as a plain TIMESTAMP first, which does not:
     * bare wall-clock digits get resolved against the reading process's local
     * zone, shifting every read by that zone's UTC offset.
     *
     * This runs the whole real path against a real server: CURRENT_TIMESTAMP
     * write through updateHodlEscrowOrderStatusIfAdvancing, read back through
     * getHodlEscrowOrderDisputeContext.
     *
     * The decisive half is the second one, which writes from a session pinned
     * to a non-UTC zone and asserts an exact instant — that fails under a plain
     * TIMESTAMP column in any runner zone, UTC included. The bracket check
     * before it only bites when the runner itself is off UTC; the process zone
     * cannot be varied from inside Jest, since its sandboxed process.env never
     * reaches the hook that invalidates V8's timezone cache.
     */
    maybeItTc(
      "round-trips hodl accepted_at as an absolute instant across session zones",
      async () => {
        const prevArbiter = process.env.ARBITER_NOSTR_PUBKEY;
        const prevPublicArbiter = process.env.NEXT_PUBLIC_ARBITER_NOSTR_PUBKEY;

        process.env.ARBITER_NOSTR_PUBKEY = "a".repeat(64);
        delete process.env.NEXT_PUBLIC_ARBITER_NOSTR_PUBKEY;

        try {
          await withPostgresDbService(async (db) => {
            await waitForTables(db, ["hodl_escrow_orders"]);
            await waitForColumns(db, "hodl_escrow_orders", ["accepted_at"]);

            // registerHodlEscrowOrder routes through getInitializedDbPool, so
            // awaiting it is what guarantees initialization has finished — the
            // waits above only prove the table and column exist, which says
            // nothing about the later migration statements. Schema inspection
            // therefore comes after this call, not before it.
            const paymentHash = "b".repeat(64);
            await expect(
              db.registerHodlEscrowOrder({
                paymentHash,
                preimage: "c".repeat(64),
                buyerNostrPubkey: "1".repeat(64),
                sellerNostrPubkey: "2".repeat(64),
                invoice: "lnbc420n1pjexample",
                amountSats: 42,
                expiresAt: new Date(Date.now() + 3_600_000),
              })
            ).resolves.toBe("created");

            const pool = db.getDbPool();
            const typeClient = await pool.connect();
            try {
              const declared = await typeClient.query<{ data_type: string }>(
                `SELECT data_type
                 FROM information_schema.columns
                 WHERE table_schema = 'public'
                   AND table_name = 'hodl_escrow_orders'
                   AND column_name = 'accepted_at'`
              );
              expect(declared.rows[0]?.data_type).toBe(
                "timestamp with time zone"
              );
            } finally {
              typeClient.release();
            }

            const unaccepted =
              await db.getHodlEscrowOrderDisputeContext(paymentHash);
            expect(unaccepted?.acceptedAt).toBeNull();

            // Bracket the CURRENT_TIMESTAMP write with the process clock.
            // Both bounds are absolute instants, so a value that came back
            // reinterpreted in some local zone falls outside them.
            const before = Date.now();
            await expect(
              db.updateHodlEscrowOrderStatusIfAdvancing(paymentHash, "accepted")
            ).resolves.toBe("accepted");
            const after = Date.now();

            const accepted =
              await db.getHodlEscrowOrderDisputeContext(paymentHash);
            expect(accepted?.acceptedAt).toBeInstanceOf(Date);
            const acceptedAtMs = accepted!.acceptedAt!.getTime();

            // Generous slack: the container clock can drift from the host's by
            // a little, while the failure this guards against is a whole UTC
            // offset — at minimum 15 minutes, and hours for most zones.
            expect(acceptedAtMs).toBeGreaterThanOrEqual(before - 60_000);
            expect(acceptedAtMs).toBeLessThanOrEqual(after + 60_000);

            // Stamp a known instant from a session pinned to a non-UTC zone,
            // then read it back through the public helper on a connection that
            // never saw that setting. Under TIMESTAMPTZ the instant survives
            // whichever pooled connection serves the read and whatever zone it
            // is on. Under TIMESTAMP the write would truncate to this session's
            // wall clock (08:00 rather than 12:00) and the read-back would miss
            // by four hours — in any runner zone, so this assertion is the one
            // that pins the column type unconditionally.
            const knownInstant = new Date("2026-08-05T12:00:00.000Z");
            const writeClient = await pool.connect();
            try {
              await writeClient.query("SET TIME ZONE 'America/New_York'");
              await writeClient.query(
                `UPDATE hodl_escrow_orders
                 SET accepted_at = $2
                 WHERE payment_hash = $1`,
                [paymentHash, knownInstant]
              );
            } finally {
              await writeClient.query("RESET TIME ZONE");
              writeClient.release();
            }

            const reread =
              await db.getHodlEscrowOrderDisputeContext(paymentHash);
            expect(reread?.acceptedAt?.toISOString()).toBe(
              knownInstant.toISOString()
            );

            // No later transition may disturb it.
            await expect(
              db.updateHodlEscrowOrderStatusIfAdvancing(paymentHash, "settled")
            ).resolves.toBe("settled");
            const afterSettle =
              await db.getHodlEscrowOrderDisputeContext(paymentHash);
            expect(afterSettle?.acceptedAt?.toISOString()).toBe(
              knownInstant.toISOString()
            );
          });
        } finally {
          restoreEnv("ARBITER_NOSTR_PUBKEY", prevArbiter);
          restoreEnv("NEXT_PUBLIC_ARBITER_NOSTR_PUBKEY", prevPublicArbiter);
        }
      }
    );

    /**
     * Operators already running the first cut of this schema have accepted_at
     * as a plain TIMESTAMP, and rows already stamped through it. Table
     * initialization has to convert the column in place rather than leave the
     * old type sitting there, and has to carry the existing values over
     * without moving them.
     */
    maybeItTc(
      "migrates a pre-existing TIMESTAMP accepted_at column to TIMESTAMPTZ",
      async () => {
        // Wall-clock digits as the legacy column holds them, with no zone
        // attached — which is the whole problem with the old type.
        const LEGACY_WALL_CLOCK = "2026-08-05 12:00:00";
        const paymentHash = "d".repeat(64);

        // Filled in by beforeInit. The in-place ALTER COLUMN deliberately
        // carries no USING clause, so it reinterprets those digits through the
        // server's session zone — correct precisely because that is the same
        // zone CURRENT_TIMESTAMP was coerced through on the way in. Rather than
        // hardcode an instant and assume the container runs on UTC, ask the
        // server what those digits mean in its own zone and expect exactly that.
        let expectedInstantIso = "";

        await withPostgresDbService(
          async (db) => {
            // Deliberately not waitForTables/waitForColumns: both the table and
            // the column already exist here, beforeInit having created them, so
            // both would return before initializeTables — fired and forgotten
            // from getDbPool — had run the migration. Any db-service call that
            // routes through getInitializedDbPool awaits initialization in full,
            // migrations included, so read the row first and use that as the
            // barrier before inspecting the schema.
            expect(expectedInstantIso).not.toBe("");
            const context =
              await db.getHodlEscrowOrderDisputeContext(paymentHash);

            // The legacy row's stamp still denotes the instant it always did,
            // now readable without depending on the reader's zone.
            expect(context?.acceptedAt?.toISOString()).toBe(expectedInstantIso);
            const encrypted = await (
              await db.getInitializedDbPool()
            ).query(
              "SELECT preimage FROM hodl_escrow_orders WHERE payment_hash=$1",
              [paymentHash]
            );
            expect(encrypted.rows[0]?.preimage).toMatch(/^v1:/);
            expect(await db.getHodlEscrowSettlementSecret(paymentHash)).toBe(
              "c".repeat(64)
            );

            const pool = db.getDbPool();
            const client = await pool.connect();
            try {
              const migrated = await client.query<{ data_type: string }>(
                `SELECT data_type
                   FROM information_schema.columns
                   WHERE table_schema = 'public'
                     AND table_name = 'hodl_escrow_orders'
                     AND column_name = 'accepted_at'`
              );
              expect(migrated.rows[0]?.data_type).toBe(
                "timestamp with time zone"
              );
            } finally {
              client.release();
            }
          },
          {
            beforeInit: async (databaseUrl) => {
              const { Pool } = await import("pg");
              const legacyPool = new Pool({ connectionString: databaseUrl });
              const legacyClient = await legacyPool.connect();
              try {
                // The session zone is left exactly as the server defaults it,
                // so this connection and the migration's agree on it without
                // either being pinned. Nothing here presumes that default is
                // UTC.
                const interpreted = await legacyClient.query<{
                  instant: Date;
                }>(
                  `SELECT ($1::timestamp AT TIME ZONE current_setting('TimeZone')) AS instant`,
                  [LEGACY_WALL_CLOCK]
                );
                expectedInstantIso = interpreted.rows[0]!.instant.toISOString();

                // The first cut of the table, accepted_at included.
                await legacyClient.query(`
                    CREATE TABLE hodl_escrow_orders (
                        payment_hash TEXT PRIMARY KEY,
                        preimage TEXT NOT NULL,
                        buyer_nostr_pubkey TEXT NOT NULL,
                        seller_nostr_pubkey TEXT NOT NULL,
                        arbiter_nostr_pubkey TEXT NOT NULL,
                        invoice TEXT NOT NULL,
                        amount_sats BIGINT NOT NULL CHECK (amount_sats > 0),
                        status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'accepted', 'settled', 'cancelled')),
                        accepted_at TIMESTAMP,
                        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                        expires_at TIMESTAMP NOT NULL
                    )
                  `);
                await legacyClient.query(
                  `INSERT INTO hodl_escrow_orders (
                       payment_hash, preimage, buyer_nostr_pubkey,
                       seller_nostr_pubkey, arbiter_nostr_pubkey, invoice,
                       amount_sats, status, accepted_at, expires_at
                     )
                     VALUES ($1, $2, $3, $4, $5, $6, $7, 'accepted', $8::timestamp, CURRENT_TIMESTAMP + interval '1 hour')`,
                  [
                    paymentHash,
                    "c".repeat(64),
                    "1".repeat(64),
                    "2".repeat(64),
                    "a".repeat(64),
                    "lnbc420n1pjexample",
                    42,
                    LEGACY_WALL_CLOCK,
                  ]
                );
              } finally {
                legacyClient.release();
                await legacyPool.end();
              }
            },
          }
        );
      }
    );

    maybeItTc(
      "read helpers fetch reviews/messages/profiles/wallet/communities/relay/blossom",
      async () => {
        await withPostgresDbService(async (db) => {
          await waitForTables(db, [
            "review_events",
            "message_events",
            "profile_events",
            "wallet_events",
            "community_events",
            "config_events",
          ]);

          await db.cacheEvents([
            {
              id: "review-old",
              pubkey: "reviewer-1",
              created_at: 100,
              kind: 31555,
              tags: [["d", "listing-a"]],
              content: "old review",
              sig: "sig-review-old",
            },
            {
              id: "review-new",
              pubkey: "reviewer-1",
              created_at: 200,
              kind: 31555,
              tags: [["d", "listing-a"]],
              content: "new review",
              sig: "sig-review-new",
            },
            {
              id: "message-1",
              pubkey: "buyer-1",
              created_at: 110,
              kind: 1059,
              tags: [["p", "recipient-1"]],
              content: "message one",
              sig: "sig-message-1",
            },
            {
              id: "message-2",
              pubkey: "buyer-2",
              created_at: 210,
              kind: 1059,
              tags: [["p", "recipient-2"]],
              content: "message two",
              sig: "sig-message-2",
            },
            {
              id: "profile-1",
              pubkey: "profile-1",
              created_at: 120,
              kind: 0,
              tags: [],
              content: '{"name":"Alice"}',
              sig: "sig-profile-1",
            },
            {
              id: "profile-2",
              pubkey: "profile-2",
              created_at: 220,
              kind: 30019,
              tags: [],
              content: '{"name":"Alice Shop"}',
              sig: "sig-profile-2",
            },
            {
              id: "wallet-1",
              pubkey: "wallet-owner",
              created_at: 130,
              kind: 7375,
              tags: [],
              content: "wallet one",
              sig: "sig-wallet-1",
            },
            {
              id: "wallet-2",
              pubkey: "wallet-owner",
              created_at: 230,
              kind: 7376,
              tags: [],
              content: "wallet two",
              sig: "sig-wallet-2",
            },
            {
              id: "community-1",
              pubkey: "community-owner-1",
              created_at: 140,
              kind: 34550,
              tags: [["d", "community-a"]],
              content: "community one",
              sig: "sig-community-1",
            },
            {
              id: "community-2",
              pubkey: "community-owner-2",
              created_at: 240,
              kind: 34550,
              tags: [["d", "community-b"]],
              content: "community two",
              sig: "sig-community-2",
            },
            {
              id: "relay-1",
              pubkey: "config-owner",
              created_at: 150,
              kind: 10002,
              tags: [],
              content: "relay old",
              sig: "sig-relay-1",
            },
            {
              id: "relay-2",
              pubkey: "config-owner",
              created_at: 250,
              kind: 10002,
              tags: [],
              content: "relay new",
              sig: "sig-relay-2",
            },
            {
              id: "blossom-1",
              pubkey: "config-owner",
              created_at: 160,
              kind: 10063,
              tags: [],
              content: "blossom old",
              sig: "sig-blossom-1",
            },
            {
              id: "blossom-2",
              pubkey: "config-owner",
              created_at: 260,
              kind: 10063,
              tags: [],
              content: "blossom new",
              sig: "sig-blossom-2",
            },
          ]);

          const reviews = await db.fetchAllReviewsFromDb();
          expect(reviews.map((event) => event.id)).toEqual(["review-new"]);

          const messages = await db.fetchAllMessagesFromDb();
          expect(messages.map((event) => event.id)).toEqual([
            "message-2",
            "message-1",
          ]);

          const filteredMessages =
            await db.fetchAllMessagesFromDb("recipient-2");
          expect(filteredMessages.map((event) => event.id)).toEqual([
            "message-2",
          ]);

          const profiles = await db.fetchAllProfilesFromDb();
          expect(profiles.map((event) => event.id)).toEqual([
            "profile-2",
            "profile-1",
          ]);

          const wallet = await db.fetchAllWalletEventsFromDb("wallet-owner");
          expect(wallet.map((event) => event.id)).toEqual([
            "wallet-2",
            "wallet-1",
          ]);

          const communities = await db.fetchAllCommunitiesFromDb();
          expect(communities.map((event) => event.id)).toEqual([
            "community-2",
            "community-1",
          ]);

          const relayConfig = await db.fetchRelayConfigFromDb("config-owner");
          expect(relayConfig.map((event) => event.id)).toEqual(["relay-2"]);

          const blossomConfig =
            await db.fetchBlossomConfigFromDb("config-owner");
          expect(blossomConfig.map((event) => event.id)).toEqual(["blossom-2"]);
        });
      }
    );

    maybeItTc(
      "fetchProductStatsFromDb counts listings past the list query limit",
      async () => {
        await withPostgresDbService(async (db) => {
          await waitForTables(db, ["product_events"]);

          await expect(db.fetchProductStatsFromDb()).resolves.toEqual({
            count: 0,
            latestCreatedAt: 0,
          });

          // Inserted in bulk. One listing gets a second revision below.
          const insert = `INSERT INTO product_events
              (id, pubkey, created_at, kind, tags, content, sig)`;
          await db.getDbPool().query(
            `${insert}
             SELECT 'listing-' || n, 'seller-1', n, 30402,
                    jsonb_build_array(jsonb_build_array('d', 'd-' || n)),
                    '', 'sig'
             FROM generate_series(1, 501) n`
          );
          await db.getDbPool().query(
            `${insert} VALUES
             ('revision', 'seller-1', 900, 30402, '[["d","d-1"]]', '', 'sig'),
             ('other-seller', 'seller-2', 800, 30402, '[["d","d-1"]]', '', 'sig'),
             ('no-d-1', 'seller-3', 10, 30402, '[]', '', 'sig'),
             ('no-d-2', 'seller-3', 11, 30402, '[]', '', 'sig')`
          );

          // 501 listings, plus another seller's and two without a d tag.
          await expect(db.fetchProductStatsFromDb()).resolves.toEqual({
            count: 504,
            latestCreatedAt: 900,
          });
          await expect(db.fetchAllProductsFromDb(1000)).resolves.toHaveLength(
            504
          );
          await expect(db.fetchAllProductsFromDb()).resolves.toHaveLength(500);
        });
      }
    );

    maybeItTc(
      "fetchMcpStatusCountsFromDb counts shops and reviews in the database",
      async () => {
        await withPostgresDbService(async (db) => {
          await waitForTables(db, ["profile_events", "review_events"]);

          await expect(db.fetchMcpStatusCountsFromDb()).resolves.toEqual({
            shopProfiles: 0,
            latestProfileCreatedAt: 0,
            reviews: 0,
            latestReviewCreatedAt: 0,
          });

          await db.getDbPool().query(
            `INSERT INTO profile_events
               (id, pubkey, created_at, kind, tags, content, sig) VALUES
             ('shop-1', 'seller-1', 100, 30019, '[]', '{}', 'sig'),
             ('shop-2', 'seller-2', 200, 30019, '[]', '{}', 'sig'),
             ('user-1', 'buyer-1', 300, 0, '[]', '{}', 'sig')`
          );
          await db.getDbPool().query(
            `INSERT INTO review_events
               (id, pubkey, created_at, kind, tags, content, sig)
             SELECT 'review-' || n, 'buyer-' || n, n, 31555,
                    jsonb_build_array(jsonb_build_array('d', 'd-' || n)),
                    '', 'sig'
             FROM generate_series(1, 3) n`
          );

          // Only shop profiles are counted; the newest time covers every
          // profile, as the status route reported before.
          await expect(db.fetchMcpStatusCountsFromDb()).resolves.toEqual({
            shopProfiles: 2,
            latestProfileCreatedAt: 300,
            reviews: 3,
            latestReviewCreatedAt: 3,
          });
        });
      }
    );

    maybeItTc(
      "fetchAllProductsFromDb pages equal-time listings in id order with numeric times",
      async () => {
        await withPostgresDbService(async (db) => {
          await waitForTables(db, ["product_events"]);

          // Inserted out of id order, all at the same time.
          await db.getDbPool().query(
            `INSERT INTO product_events
               (id, pubkey, created_at, kind, tags, content, sig)
             VALUES
               ('p-c', 'seller-1', 100, 30402, '[["d","c"]]', '', 'sig'),
               ('p-a', 'seller-2', 100, 30402, '[["d","a"]]', '', 'sig'),
               ('p-b', 'seller-3', 100, 30402, '[["d","b"]]', '', 'sig')`
          );

          const pages = [];
          for (const offset of [0, 1, 2]) {
            pages.push(...(await db.fetchAllProductsFromDb(1, offset)));
          }
          expect(pages.map((event) => event.id)).toEqual(["p-a", "p-b", "p-c"]);
          expect(pages.map((event) => event.created_at)).toEqual([
            100, 100, 100,
          ]);
        });
      }
    );

    maybeItTc(
      "fetchProductPageFromDb pages through listings without skips or repeats",
      async () => {
        await withPostgresDbService(async (db) => {
          await waitForTables(db, ["product_events"]);

          // b, c and d share a timestamp. "a" has an older revision.
          await db.getDbPool().query(
            `INSERT INTO product_events
               (id, pubkey, created_at, kind, tags, content, sig)
             VALUES
               ('a', 'seller-1', 300, 30402, '[["d","1"]]', '', 'sig'),
               ('d', 'seller-1', 200, 30402, '[["d","2"]]', '', 'sig'),
               ('b', 'seller-2', 200, 30402, '[["d","2"]]', '', 'sig'),
               ('c', 'seller-3', 200, 30402, '[]', '', 'sig'),
               ('old-a', 'seller-1', 100, 30402, '[["d","1"]]', '', 'sig'),
               ('e', 'seller-1', 50, 30402, '[["d","3"]]', '', 'sig')`
          );

          const ids: string[][] = [];
          let after: { createdAt: number; id: string } | undefined;
          for (let page = 0; page < 4; page++) {
            const events = await db.fetchProductPageFromDb(2, after);
            ids.push(events.map((event) => event.id));
            const last = events[events.length - 1];
            if (!last) break;
            after = { createdAt: last.created_at, id: last.id };
          }

          expect(ids).toEqual([["a", "b"], ["c", "d"], ["e"], []]);
        });
      }
    );

    maybeItTc(
      "picks the lowest id between two revisions with the same timestamp",
      async () => {
        await withPostgresDbService(async (db) => {
          await waitForTables(db, ["product_events"]);

          await db.getDbPool().query(
            `INSERT INTO product_events
               (id, pubkey, created_at, kind, tags, content, sig)
             VALUES
               ('z', 'seller-1', 100, 30402, '[["d","1"]]', '', 'sig'),
               ('m', 'seller-1', 100, 30402, '[["d","1"]]', '', 'sig')`
          );

          const page = await db.fetchProductPageFromDb(10);
          expect(page.map((event) => event.id)).toEqual(["m"]);
          await expect(
            db.fetchProductByDTagAndPubkey("1", "seller-1")
          ).resolves.toMatchObject({ id: "m" });
        });
      }
    );

    maybeItTc(
      "fetchAllProductsFromDb returns only the latest row per pubkey and d tag",
      async () => {
        await withPostgresDbService(async (db) => {
          await waitForTables(db, ["product_events"]);

          await db.cacheEvents([
            productEvent({
              id: "product-old-a",
              pubkey: "seller-1",
              created_at: 100,
              tags: [
                ["title", "Listing A"],
                ["price", "10"],
                ["d", "listing-a"],
              ],
              content: "old listing a",
              sig: "sig-old-a",
            }),
            productEvent({
              id: "product-new-a",
              pubkey: "seller-1",
              created_at: 200,
              tags: [
                ["price", "15"],
                ["title", "Listing A"],
                ["d", "listing-a"],
              ],
              content: "new listing a",
              sig: "sig-new-a",
            }),
            productEvent({
              id: "product-b",
              pubkey: "seller-1",
              created_at: 150,
              tags: [
                ["title", "Listing B"],
                ["d", "listing-b"],
              ],
              content: "listing b",
              sig: "sig-b",
            }),
            productEvent({
              id: "product-no-d",
              pubkey: "seller-2",
              created_at: 50,
              tags: [
                ["title", "Listing No D"],
                ["price", "30"],
              ],
              content: "no d listing",
              sig: "sig-no-d",
            }),
          ]);

          const products = await db.fetchAllProductsFromDb();

          expect(products.map((event) => event.id)).toEqual([
            "product-new-a",
            "product-b",
            "product-no-d",
          ]);
          expect(products[0]).toMatchObject({
            id: "product-new-a",
            pubkey: "seller-1",
            content: "new listing a",
          });
          expect(products[1]).toMatchObject({
            id: "product-b",
            pubkey: "seller-1",
            content: "listing b",
          });
          expect(products[2]).toMatchObject({
            id: "product-no-d",
            pubkey: "seller-2",
            content: "no d listing",
          });
        });
      }
    );

    maybeItTc(
      "fetchProductByListingSlug returns the latest titled product and ignores rows without a title tag",
      async () => {
        await withPostgresDbService(async (db) => {
          await waitForTables(db, ["product_events"]);

          await db.cacheEvents([
            productEvent({
              id: "product-no-title",
              pubkey: "seller-1",
              created_at: 300,
              tags: [["price", "999"]],
              content: "untitled",
              sig: "sig-untitled",
            }),
            productEvent({
              id: "product-old",
              pubkey: "seller-1",
              created_at: 100,
              tags: [
                ["title", "Listing A"],
                ["d", "listing-a"],
              ],
              content: "old listing",
              sig: "sig-old",
            }),
            productEvent({
              id: "product-new",
              pubkey: "seller-2",
              created_at: 200,
              tags: [
                ["d", "listing-a"],
                ["title", "Listing A"],
              ],
              content: "new listing",
              sig: "sig-new",
            }),
          ]);

          await expect(
            db.fetchProductByListingSlug("Listing-A")
          ).resolves.toMatchObject({
            id: "product-new",
            pubkey: "seller-2",
            content: "new listing",
          });

          await expect(
            db.fetchProductByListingSlug("Listing-A-seller12")
          ).resolves.toBeNull();
        });
      }
    );

    maybeItTc(
      "message flows resolve order participants and latest order statuses",
      async () => {
        await withPostgresDbService(async (db) => {
          await waitForTables(db, ["message_events", "order_participants"]);

          const pool = db.getDbPool();
          const client = await pool.connect();

          try {
            await client.query(
              `INSERT INTO message_events (
                 id,
                 pubkey,
                 created_at,
                 kind,
                 tags,
                 content,
                 sig,
                 order_id,
                 order_status,
                 is_read
               ) VALUES
               ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10),
               ($11, $12, $13, $14, $15::jsonb, $16, $17, $18, $19, $20),
               ($21, $22, $23, $24, $25::jsonb, $26, $27, $28, $29, $30),
               ($31, $32, $33, $34, $35::jsonb, $36, $37, $38, $39, $40),
               ($41, $42, $43, $44, $45::jsonb, $46, $47, $48, $49, $50)`,
              [
                "order-1-old",
                "buyer-old",
                100,
                1059,
                JSON.stringify([
                  ["b", "buyer-old"],
                  ["a", "nostr:seller-new:listing-1"],
                  ["p", "seller-new"],
                ]),
                "old order message",
                "sig-order-1-old",
                "order-1",
                null,
                false,
                "order-1-new",
                "buyer-new",
                200,
                1059,
                JSON.stringify([
                  ["b", "buyer-new"],
                  ["item", "nostr:seller-new:listing-2"],
                  ["p", "seller-new"],
                ]),
                "new order message",
                "sig-order-1-new",
                "order-1",
                null,
                false,
                "order-2-old",
                "buyer-2",
                150,
                1059,
                JSON.stringify([
                  ["p", "seller-2"],
                  ["a", "nostr:seller-2:listing-2"],
                ]),
                "order two old",
                "sig-order-2-old",
                "order-2",
                "pending",
                false,
                "order-2-new",
                "buyer-2",
                250,
                1059,
                JSON.stringify([
                  ["p", "seller-2"],
                  ["a", "nostr:seller-2:listing-2"],
                ]),
                "order two new",
                "sig-order-2-new",
                "order-2",
                "paid",
                false,
                "order-3",
                "buyer-3",
                300,
                1059,
                JSON.stringify([["p", "seller-3"]]),
                "order three",
                "sig-order-3",
                "order-3",
                null,
                false,
              ]
            );
          } finally {
            client.release();
          }

          // These messages were cached after order_participants existed, so
          // their sender-controlled tags must not resolve roles.
          await expect(db.getOrderParticipants("order-1")).resolves.toBeNull();

          // Messages cached before the cutoff keep the legacy lookup.
          const legacyClient = await db.getDbPool().connect();
          try {
            await legacyClient.query(
              `INSERT INTO message_events (
                 id, pubkey, created_at, kind, tags, content, sig, order_id, cached_at
               ) VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9)`,
              [
                "legacy-order-message",
                "legacy-wrap-pubkey",
                100,
                1059,
                JSON.stringify([
                  ["b", "buyer-legacy"],
                  ["item", "30402:seller-legacy:listing-legacy"],
                ]),
                "legacy order",
                "sig-legacy",
                "legacy-order",
                "2000-01-01T00:00:00Z",
              ]
            );
          } finally {
            legacyClient.release();
          }
          await expect(
            db.getOrderParticipants("legacy-order")
          ).resolves.toEqual({
            buyerPubkey: "buyer-legacy",
            sellerPubkey: "seller-legacy",
            source: "legacy_message_tags",
          });

          // order-1 already has order messages, so registering it now is
          // refused: it could pair an old status with a chosen product.
          await expect(
            db.registerOrderParticipants({
              orderId: "order-1",
              buyerPubkey: "buyer-new",
              sellerPubkey: "seller-new",
              productAddress: "30402:seller-new:listing-new",
            })
          ).resolves.toBe("conflict");
          // A real checkout registers before any message exists.
          const registerClient = await db.getDbPool().connect();
          try {
            await registerClient.query(
              `INSERT INTO order_participants (order_id, buyer_pubkey, seller_pubkey, product_address)
               VALUES ('order-1', 'buyer-new', 'seller-new', '30402:seller-new:listing-new')`
            );
          } finally {
            registerClient.release();
          }
          await expect(db.getOrderParticipants("order-1")).resolves.toEqual({
            buyerPubkey: "buyer-new",
            sellerPubkey: "seller-new",
            source: "order_participants",
          });

          await db.updateOrderStatus(
            "order-1",
            "shipped",
            "seller-new",
            "order-1-old"
          );

          const verifyClient = await db.getDbPool().connect();
          try {
            const updatedRows = await verifyClient.query<{
              id: string;
              order_status: string | null;
            }>(
              `SELECT id, order_status
               FROM message_events
               WHERE order_id = 'order-1'
               ORDER BY created_at DESC`
            );

            expect(updatedRows.rows.map((row) => row.id)).toEqual([
              "order-1-new",
              "order-1-old",
            ]);
            expect(updatedRows.rows.map((row) => row.order_status)).toEqual([
              "shipped",
              "shipped",
            ]);
          } finally {
            verifyClient.release();
          }

          await expect(
            db.getOrderStatuses(["order-1", "order-2", "order-3"])
          ).resolves.toEqual({
            "order-1": "shipped",
            "order-2": "paid",
          });

          await expect(
            db.markMessagesAsRead(["order-1-new"], "buyer-new")
          ).resolves.toBeUndefined();
          await expect(db.getUnreadMessageCount("buyer-new")).resolves.toBe(0);
        });
      }
    );

    maybeItTc(
      "cachedEventsBelongToPubkey verifies ownership across all cached tables",
      async () => {
        await withPostgresDbService(async (db) => {
          await waitForTables(db, [
            "product_events",
            "review_events",
            "message_events",
            "profile_events",
            "wallet_events",
            "community_events",
            "config_events",
          ]);

          const ownerPubkey = "owner-pubkey-1";

          await db.cacheEvents([
            productEvent({
              id: "own-product",
              pubkey: ownerPubkey,
              created_at: 100,
              tags: [["title", "Owned Product"]],
              content: "owned product",
              sig: "sig-owned-product",
            }),
            {
              id: "own-review",
              pubkey: ownerPubkey,
              created_at: 110,
              kind: 31555,
              tags: [["d", "listing-1"]],
              content: "owned review",
              sig: "sig-owned-review",
            } as NostrEvent,
            {
              id: "own-message",
              pubkey: ownerPubkey,
              created_at: 120,
              kind: 1059,
              tags: [["p", "recipient-1"]],
              content: "owned message",
              sig: "sig-owned-message",
            } as NostrEvent,
            {
              id: "own-profile",
              pubkey: ownerPubkey,
              created_at: 130,
              kind: 30019,
              tags: [],
              content: '{"name":"Owned Shop"}',
              sig: "sig-owned-profile",
            } as NostrEvent,
            latestOnlyEvent({
              id: "own-wallet",
              pubkey: ownerPubkey,
              created_at: 140,
              content: "owned wallet",
              sig: "sig-owned-wallet",
            }),
            {
              id: "own-community",
              pubkey: ownerPubkey,
              created_at: 150,
              kind: 34550,
              tags: [["d", "community-1"]],
              content: "owned community",
              sig: "sig-owned-community",
            } as NostrEvent,
            {
              id: "own-config",
              pubkey: ownerPubkey,
              created_at: 160,
              kind: 10002,
              tags: [],
              content: "owned config",
              sig: "sig-owned-config",
            } as NostrEvent,
            productEvent({
              id: "foreign-product",
              pubkey: "foreign-pubkey",
              created_at: 200,
              tags: [["title", "Foreign Product"]],
              content: "foreign product",
              sig: "sig-foreign-product",
            }),
          ]);

          await expect(
            db.cachedEventsBelongToPubkey(
              [
                "own-product",
                "own-review",
                "own-message",
                "own-profile",
                "own-wallet",
                "own-community",
                "own-config",
              ],
              ownerPubkey
            )
          ).resolves.toBe(true);

          await expect(
            db.cachedEventsBelongToPubkey(
              [
                "own-product",
                "own-review",
                "own-message",
                "own-profile",
                "own-wallet",
                "own-community",
                "own-config",
                "foreign-product",
              ],
              ownerPubkey
            )
          ).resolves.toBe(false);

          await expect(
            db.cachedEventsBelongToPubkey(
              ["own-product", "missing-id"],
              ownerPubkey
            )
          ).resolves.toBe(false);

          await expect(
            db.cachedEventsBelongToPubkey(
              ["own-product", "own-product"],
              ownerPubkey
            )
          ).resolves.toBe(true);
        });
      }
    );

    maybeItTc("discount code CRUD using Postgres", async () => {
      await withPostgresDbService(async (db) => {
        await waitForTables(db, ["discount_codes"]);

        const expiration = Math.floor(Date.now() / 1000) + 3600;
        await db.addDiscountCode("CODE1", "pk1", 25, expiration);

        const inserted = await db.getDiscountCodesByPubkey("pk1");
        expect(inserted).toHaveLength(1);
        const insertedCode = inserted[0]!;
        expect(insertedCode.code).toBe("CODE1");
        expect(insertedCode.discount_percentage).toBeCloseTo(25);
        expect(insertedCode.expiration).toBe(expiration);

        const valid = await db.validateDiscountCode("CODE1", "pk1");
        expect(valid.valid).toBe(true);
        expect(valid.discount_percentage).toBeCloseTo(25);

        await db.addDiscountCode("CODE1", "pk1", 30, expiration);
        const updated = await db.validateDiscountCode("CODE1", "pk1");
        expect(updated.valid).toBe(true);
        expect(updated.discount_percentage).toBeCloseTo(30);

        await db.deleteDiscountCode("CODE1", "pk1");
        await expect(db.getDiscountCodesByPubkey("pk1")).resolves.toHaveLength(
          0
        );
        await expect(db.validateDiscountCode("CODE1", "pk1")).resolves.toEqual({
          valid: false,
        });
      });
    });

    maybeItTc(
      "fetchMarketplaceStats returns correct listing and seller counts",
      async () => {
        await withPostgresDbService(async (db) => {
          await waitForTables(db, ["product_events"]);

          await db.cacheEvent(productEvent({ id: "p1", pubkey: "seller1" }));
          await db.cacheEvent(productEvent({ id: "p2", pubkey: "seller2" }));
          await db.cacheEvent(productEvent({ id: "p3", pubkey: "seller1" }));

          await expect(db.fetchMarketplaceStats()).resolves.toEqual({
            listingCount: 3,
            sellerCount: 2,
          });
        });
      }
    );

    maybeItTc(
      "fetchProductByIdFromDb and fetchProductByDTagAndPubkey return real product rows",
      async () => {
        await withPostgresDbService(async (db) => {
          await waitForTables(db, ["product_events"]);

          await db.cacheEvents([
            productEvent({
              id: "product-old",
              pubkey: "seller-1",
              created_at: 100,
              tags: [
                ["title", "Listing A"],
                ["d", "listing-a"],
              ],
              content: "old listing",
              sig: "sig-old",
            }),
            productEvent({
              id: "product-new",
              pubkey: "seller-1",
              created_at: 200,
              tags: [
                ["d", "listing-a"],
                ["title", "Listing A"],
              ],
              content: "new listing",
              sig: "sig-new",
            }),
          ]);

          await expect(
            db.fetchProductByIdFromDb("product-new")
          ).resolves.toMatchObject({
            id: "product-new",
            pubkey: "seller-1",
            content: "new listing",
          });

          await expect(
            db.fetchProductByDTagAndPubkey("listing-a", "seller-1")
          ).resolves.toMatchObject({
            id: "product-new",
            pubkey: "seller-1",
            content: "new listing",
          });

          await expect(
            db.fetchProductByDTagAndPubkey("missing", "seller-1")
          ).resolves.toBeNull();
        });
      }
    );

    maybeItTc(
      "fetchShopProfileByPubkeyFromDb and fetchProfilePubkeyByNameSlug resolve profile rows",
      async () => {
        await withPostgresDbService(async (db) => {
          await waitForTables(db, ["profile_events"]);

          await db.cacheEvents([
            {
              id: "profile-unique",
              pubkey: "user-unique-1",
              created_at: 100,
              kind: 0,
              tags: [],
              content: '{"name":"Unique Profile"}',
              sig: "sig-unique",
            } as NostrEvent,
            {
              id: "profile-shop",
              pubkey: "shop-owner-2",
              created_at: 150,
              kind: 30019,
              tags: [],
              content: '{"name":"Alice Shop"}',
              sig: "sig-shop",
            } as NostrEvent,
            {
              id: "profile-shop-old",
              pubkey: "abcd1234deadbeef0001",
              created_at: 200,
              kind: 0,
              tags: [],
              content: '{"name":"Alice Shop"}',
              sig: "sig-shop-old",
            } as NostrEvent,
            {
              id: "profile-shop-new",
              pubkey: "abcd1234cafebabe0002",
              created_at: 300,
              kind: 0,
              tags: [],
              content: '{"name":"Alice Shop"}',
              sig: "sig-shop-new",
            } as NostrEvent,
          ]);

          await expect(
            db.fetchShopProfileByPubkeyFromDb("shop-owner-2")
          ).resolves.toMatchObject({
            id: "profile-shop",
            pubkey: "shop-owner-2",
            content: '{"name":"Alice Shop"}',
          });

          await expect(
            db.fetchProfilePubkeyByNameSlug("Unique-Profile")
          ).resolves.toBe("user-unique-1");

          await expect(
            db.fetchProfilePubkeyByNameSlug("Alice-Shop")
          ).resolves.toBeNull();

          await expect(
            db.fetchProfilePubkeyByNameSlug("Alice-Shop-abcd1234")
          ).resolves.toBe("abcd1234cafebabe0002");
        });
      }
    );

    maybeItTc("fetchShopPubkeyBySlug resolves normalized slugs", async () => {
      await withPostgresDbService(async (db) => {
        await waitForTables(db, ["shop_slugs"]);

        const pool = db.getDbPool();
        const client = await pool.connect();

        try {
          await client.query(
            `INSERT INTO shop_slugs (pubkey, slug)
               VALUES ($1, $2), ($3, $4)`,
            ["shop-owner-1", "my-shop", "shop-owner-2", "another-shop"]
          );
        } finally {
          client.release();
        }

        await expect(db.fetchShopPubkeyBySlug("  My-Shop  ")).resolves.toBe(
          "shop-owner-1"
        );
        await expect(
          db.fetchShopPubkeyBySlug("missing-shop")
        ).resolves.toBeNull();
      });
    });

    maybeItTc(
      "fetchCommunityByPubkeyAndIdentifier returns the latest matching community",
      async () => {
        await withPostgresDbService(async (db) => {
          await waitForTables(db, ["community_events"]);

          await db.cacheEvents([
            {
              id: "community-old",
              pubkey: "community-owner-1",
              created_at: 100,
              kind: 34550,
              tags: [["d", "community-a"]],
              content: "old community",
              sig: "sig-community-old",
            } as NostrEvent,
            {
              id: "community-new",
              pubkey: "community-owner-1",
              created_at: 200,
              kind: 34550,
              tags: [["d", "community-a"]],
              content: "new community",
              sig: "sig-community-new",
            } as NostrEvent,
          ]);

          await expect(
            db.fetchCommunityByPubkeyAndIdentifier(
              "community-owner-1",
              "community-a"
            )
          ).resolves.toMatchObject({
            id: "community-new",
            pubkey: "community-owner-1",
            content: "new community",
          });

          await expect(
            db.fetchCommunityByPubkeyAndIdentifier(
              "community-owner-1",
              "missing-community"
            )
          ).resolves.toBeNull();
        });
      }
    );

    maybeItTc(
      "fetchCachedEvents supports pubkey/limit/offset/since/until filters",
      async () => {
        await withPostgresDbService(async (db) => {
          await waitForTables(db, ["product_events"]);

          await db.cacheEvent(
            productEvent({
              id: "e1",
              pubkey: "alice",
              created_at: 10,
              content: "c1",
              sig: "s1",
            })
          );
          await db.cacheEvent(
            productEvent({
              id: "e2",
              pubkey: "bob",
              created_at: 20,
              content: "c2",
              sig: "s2",
            })
          );
          await db.cacheEvent(
            productEvent({
              id: "e3",
              pubkey: "alice",
              created_at: 30,
              content: "c3",
              sig: "s3",
            })
          );

          const all = await db.fetchCachedEvents(30402);
          expect(all.map((event) => event.id)).toEqual(["e3", "e2", "e1"]);

          const alice = await db.fetchCachedEvents(30402, { pubkey: "alice" });
          expect(alice.map((event) => event.id)).toEqual(["e3", "e1"]);

          const between = await db.fetchCachedEvents(30402, {
            since: 15,
            until: 30,
          });
          expect(between.map((event) => event.id)).toEqual(["e3", "e2"]);

          const limited = await db.fetchCachedEvents(30402, {
            limit: 1,
            offset: 1,
          });
          expect(limited.map((event) => event.id)).toEqual(["e2"]);
        });
      }
    );

    maybeItTc(
      "cacheEvent keeps only the latest-only event per pubkey",
      async () => {
        await withPostgresDbService(async (db) => {
          await waitForTables(db, ["wallet_events"]);

          const first = {
            id: "wallet-1",
            pubkey: "wallet-owner",
            created_at: 100,
            kind: 17375,
            tags: [],
            content: "first",
            sig: "sig-1",
          } as NostrEvent;

          const second = {
            ...first,
            id: "wallet-2",
            created_at: 200,
            content: "second",
            sig: "sig-2",
          } as NostrEvent;

          await db.cacheEvent(first);
          await db.cacheEvent(second);

          const walletEvents =
            await db.fetchAllWalletEventsFromDb("wallet-owner");
          expect(walletEvents).toHaveLength(1);
          expect(walletEvents[0]?.id).toBe("wallet-2");
          expect(walletEvents[0]?.content).toBe("second");
        });
      }
    );

    maybeItTc(
      "cacheEvent keeps only the latest review per pubkey and d tag",
      async () => {
        await withPostgresDbService(async (db) => {
          await waitForTables(db, ["review_events"]);

          const first = {
            id: "review-1",
            pubkey: "reviewer-1",
            created_at: 100,
            kind: 31555,
            tags: [["d", "listing-1"]],
            content: "first review",
            sig: "sig-1",
          } as NostrEvent;

          const second = {
            ...first,
            id: "review-2",
            created_at: 200,
            content: "second review",
            sig: "sig-2",
          } as NostrEvent;

          await db.cacheEvent(first);
          await db.cacheEvent(second);

          const reviews = await db.fetchAllReviewsFromDb();
          expect(reviews).toHaveLength(1);
          expect(reviews[0]?.id).toBe("review-2");
          expect(reviews[0]?.content).toBe("second review");
        });
      }
    );

    maybeItTc(
      "cacheEventsTransaction keeps latest-only and review rows deduped within one batch",
      async () => {
        await withPostgresDbService(async (db) => {
          await waitForTables(db, ["wallet_events", "review_events"]);

          await db.cacheEvents([
            latestOnlyEvent({
              id: "wallet-old",
              pubkey: "wallet-owner",
              created_at: 100,
              content: "old wallet",
              sig: "wallet-sig-1",
            }),
            latestOnlyEvent({
              id: "wallet-new",
              pubkey: "wallet-owner",
              created_at: 200,
              content: "new wallet",
              sig: "wallet-sig-2",
            }),
            latestOnlyEvent({
              id: "wallet-other",
              pubkey: "wallet-other-owner",
              created_at: 150,
              content: "other wallet",
              sig: "wallet-sig-3",
            }),
            reviewEvent({
              id: "review-old",
              pubkey: "reviewer-1",
              created_at: 100,
              tags: [["d", "listing-a"]],
              content: "old review",
              sig: "review-sig-1",
            }),
            reviewEvent({
              id: "review-new",
              pubkey: "reviewer-1",
              created_at: 200,
              tags: [["d", "listing-a"]],
              content: "new review",
              sig: "review-sig-2",
            }),
            reviewEvent({
              id: "review-other",
              pubkey: "reviewer-1",
              created_at: 150,
              tags: [["d", "listing-b"]],
              content: "other review",
              sig: "review-sig-3",
            }),
          ]);

          const walletEvents =
            await db.fetchAllWalletEventsFromDb("wallet-owner");
          expect(walletEvents).toHaveLength(1);
          expect(walletEvents[0]?.id).toBe("wallet-new");

          const otherWalletEvents =
            await db.fetchAllWalletEventsFromDb("wallet-other-owner");
          expect(otherWalletEvents).toHaveLength(1);
          expect(otherWalletEvents[0]?.id).toBe("wallet-other");

          const reviews = await db.fetchAllReviewsFromDb();
          expect(reviews.map((event) => event.id)).toEqual([
            "review-new",
            "review-other",
          ]);
        });
      }
    );

    maybeItTc(
      "deleteCachedEventsByIds removes a product event and older same-d-tag versions only",
      async () => {
        await withPostgresDbService(async (db) => {
          await waitForTables(db, ["product_events"]);

          await db.cacheEvents([
            productEvent({
              id: "product-a1",
              pubkey: "seller-1",
              created_at: 100,
              tags: [["d", "listing-a"]],
              content: "old listing a",
              sig: "sig-a1",
            }),
            productEvent({
              id: "product-a2",
              pubkey: "seller-1",
              created_at: 200,
              tags: [["d", "listing-a"]],
              content: "middle listing a",
              sig: "sig-a2",
            }),
            productEvent({
              id: "product-a3",
              pubkey: "seller-1",
              created_at: 300,
              tags: [["d", "listing-a"]],
              content: "new listing a",
              sig: "sig-a3",
            }),
            productEvent({
              id: "product-b1",
              pubkey: "seller-1",
              created_at: 150,
              tags: [["d", "listing-b"]],
              content: "listing b",
              sig: "sig-b1",
            }),
          ]);

          await db.deleteCachedEventsByIds(["product-a2"]);

          await expect(
            db.fetchProductByIdFromDb("product-a1")
          ).resolves.toBeNull();
          await expect(
            db.fetchProductByIdFromDb("product-a2")
          ).resolves.toBeNull();
          await expect(
            db.fetchProductByIdFromDb("product-a3")
          ).resolves.toMatchObject({
            id: "product-a3",
            content: "new listing a",
          });
          await expect(
            db.fetchProductByIdFromDb("product-b1")
          ).resolves.toMatchObject({
            id: "product-b1",
            content: "listing b",
          });
        });
      }
    );

    maybeItTc(
      "kind-5 deletions remove listings and block re-caching from relays",
      async () => {
        await withPostgresDbService(async (db) => {
          await waitForTables(db, ["product_events", "deleted_product_events"]);

          const author = "a".repeat(64);
          const other = "b".repeat(64);
          const listing = (
            id: string,
            pubkey: string,
            createdAt: number,
            dTag: string
          ): NostrEvent => ({
            id,
            pubkey,
            created_at: createdAt,
            kind: 30402,
            tags: [["d", dTag]],
            content: id,
            sig: `sig-${id}`,
          });
          const deletion = (
            id: string,
            pubkey: string,
            createdAt: number,
            tags: string[][]
          ): NostrEvent => ({
            id,
            pubkey,
            created_at: createdAt,
            kind: 5,
            tags,
            content: "",
            sig: `sig-${id}`,
          });

          await db.cacheEvents([
            listing("mine-old", author, 10, "mine"),
            listing("mine-new", author, 20, "mine"),
            listing("theirs", other, 10, "theirs"),
            listing("by-addr", author, 10, "by-addr"),
          ]);

          // e-tag delete by the author removes the listing and older versions.
          await db.cacheEvent(
            deletion("del-1", author, 30, [
              ["e", "mine-new"],
              ["k", "30402"],
            ])
          );
          await expect(
            db.fetchProductByIdFromDb("mine-new")
          ).resolves.toBeNull();
          await expect(
            db.fetchProductByIdFromDb("mine-old")
          ).resolves.toBeNull();

          // Another author's deletion cannot touch the listing, and
          // deletions for listings that are not cached add no tombstones.
          const tombstoneCount = async () =>
            (
              await db
                .getDbPool()
                .query("SELECT COUNT(*)::int AS n FROM deleted_product_events")
            ).rows[0].n;
          const countBefore = await tombstoneCount();
          await db.cacheEvent(deletion("del-2", author, 30, [["e", "theirs"]]));
          await db.cacheEvent(
            deletion("del-2b", author, 30, [
              ["e", "never-cached"],
              ["a", `30402:${author}:never-cached`],
            ])
          );
          expect(await tombstoneCount()).toBe(countBefore);
          await expect(
            db.fetchProductByIdFromDb("theirs")
          ).resolves.toMatchObject({
            id: "theirs",
          });

          // Relays re-delivering the deleted versions are rejected.
          await db.cacheEvent(listing("mine-new", author, 20, "mine"));
          await db.cacheEvents([listing("mine-old", author, 10, "mine")]);
          await expect(
            db.fetchProductByIdFromDb("mine-new")
          ).resolves.toBeNull();
          await expect(
            db.fetchProductByIdFromDb("mine-old")
          ).resolves.toBeNull();

          // A newer re-listing of the same address is allowed.
          await db.cacheEvent(listing("mine-relisted", author, 40, "mine"));
          await expect(
            db.fetchProductByIdFromDb("mine-relisted")
          ).resolves.toMatchObject({ id: "mine-relisted" });

          // a-tag deletion covers versions up to the deletion time.
          await db.cacheEvents([
            deletion("del-3", author, 50, [
              ["a", `30402:${author}:by-addr`],
              ["k", "30402"],
            ]),
          ]);
          await expect(
            db.fetchProductByIdFromDb("by-addr")
          ).resolves.toBeNull();
          await db.cacheEvent(listing("by-addr-late", author, 45, "by-addr"));
          await expect(
            db.fetchProductByIdFromDb("by-addr-late")
          ).resolves.toBeNull();

          // A deletion batched with the listing it targets still applies.
          await db.cacheEvents([
            listing("batched", author, 70, "batched"),
            deletion("del-5", author, 71, [["e", "batched"]]),
          ]);
          await expect(
            db.fetchProductByIdFromDb("batched")
          ).resolves.toBeNull();

          // Wallet deletions are left alone.
          await db.cacheEvent(
            deletion("del-4", author, 60, [
              ["e", "mine-relisted"],
              ["k", "7375"],
            ])
          );
          await expect(
            db.fetchProductByIdFromDb("mine-relisted")
          ).resolves.toMatchObject({ id: "mine-relisted" });
        });
      }
    );

    maybeItTc(
      "older replaceable events never overwrite newer ones (single and batch)",
      async () => {
        await withPostgresDbService(async (db) => {
          await waitForTables(db, [
            "profile_events",
            "wallet_events",
            "config_events",
            "contact_list_events",
          ]);

          const make = (
            kind: number,
            id: string,
            created_at: number,
            tags: string[][] = []
          ): NostrEvent => ({
            id,
            pubkey: `owner-${kind}`,
            created_at,
            kind,
            tags,
            content: id,
            sig: `sig-${id}`,
          });
          const stored = async (kind: number) =>
            (await db.fetchCachedEvents(kind, { pubkey: `owner-${kind}` })).map(
              (event) => event.id
            );

          for (const kind of [0, 3, 10002, 10063, 17375, 30019]) {
            const newer = make(kind, `newer-${kind}`, 200);
            const older = make(kind, `older-${kind}`, 100);

            await db.cacheEvent(newer);
            await db.cacheEvent(older);
            expect(await stored(kind)).toEqual([`newer-${kind}`]);

            await db.cacheEvents([older]);
            expect(await stored(kind)).toEqual([`newer-${kind}`]);

            const newest = make(kind, `newest-${kind}`, 300);
            await db.cacheEvents([older, newest, newer]);
            expect(await stored(kind)).toEqual([`newest-${kind}`]);
          }
        });
      }
    );

    maybeItTc(
      "equal timestamps resolve to the lowest event id in either order",
      async () => {
        await withPostgresDbService(async (db) => {
          await waitForTables(db, ["profile_events"]);

          const low = latestOnlyEvent({ id: "aaa", pubkey: "tie-1", kind: 0 });
          const high = latestOnlyEvent({ id: "bbb", pubkey: "tie-1", kind: 0 });
          await db.cacheEvent(high);
          await db.cacheEvent(low);
          await expect(
            db.fetchCachedEvents(0, { pubkey: "tie-1" })
          ).resolves.toMatchObject([{ id: "aaa" }]);

          const low2 = latestOnlyEvent({ id: "aaa", pubkey: "tie-2", kind: 0 });
          const high2 = latestOnlyEvent({
            id: "bbb",
            pubkey: "tie-2",
            kind: 0,
          });
          await db.cacheEvent(low2);
          await db.cacheEvent(high2);
          await expect(
            db.fetchCachedEvents(0, { pubkey: "tie-2" })
          ).resolves.toMatchObject([{ id: "aaa" }]);
        });
      }
    );

    maybeItTc(
      "one pubkey keeps several communities and each updates independently",
      async () => {
        await withPostgresDbService(async (db) => {
          await waitForTables(db, ["community_events"]);

          const community = (id: string, d: string, created_at: number) =>
            latestOnlyEvent({
              id,
              pubkey: "multi-community-owner",
              kind: 34550,
              created_at,
              tags: [["d", d]],
            });
          const ids = async () =>
            (
              await db.fetchCachedEvents(34550, {
                pubkey: "multi-community-owner",
              })
            )
              .map((event) => event.id)
              .sort();

          await db.cacheEvent(community("a-v1", "a", 100));
          await db.cacheEvent(community("b-v1", "b", 110));
          expect(await ids()).toEqual(["a-v1", "b-v1"]);

          await db.cacheEvent(community("a-v2", "a", 200));
          expect(await ids()).toEqual(["a-v2", "b-v1"]);

          await db.cacheEvent(community("a-stale", "a", 150));
          expect(await ids()).toEqual(["a-v2", "b-v1"]);

          await db.cacheEvents([
            community("c-v1", "c", 120),
            community("b-v2", "b", 210),
            community("a-stale-2", "a", 50),
          ]);
          expect(await ids()).toEqual(["a-v2", "b-v2", "c-v1"]);
        });
      }
    );

    maybeItTc(
      "older reviews are ignored and different products do not collide",
      async () => {
        await withPostgresDbService(async (db) => {
          await waitForTables(db, ["review_events"]);

          const review = (id: string, d: string, created_at: number) =>
            reviewEvent({
              id,
              pubkey: "reviewer-x",
              created_at,
              tags: [["d", d]],
            });
          const ids = async () =>
            (await db.fetchCachedEvents(31555, { pubkey: "reviewer-x" }))
              .map((event) => event.id)
              .sort();

          await db.cacheEvent(review("rev-a-new", "listing-a", 200));
          await db.cacheEvent(review("rev-a-old", "listing-a", 100));
          await db.cacheEvent(review("rev-b", "listing-b", 150));
          expect(await ids()).toEqual(["rev-a-new", "rev-b"]);

          await db.cacheEvents([review("rev-a-older", "listing-a", 50)]);
          expect(await ids()).toEqual(["rev-a-new", "rev-b"]);

          await db.cacheEvent(
            reviewEvent({
              id: "rev-no-d",
              pubkey: "reviewer-x",
              created_at: 10,
              tags: [],
            })
          );
          await db.cacheEvent(
            reviewEvent({
              id: "rev-no-d",
              pubkey: "reviewer-x",
              created_at: 10,
              tags: [],
            })
          );
          expect(await ids()).toEqual(["rev-a-new", "rev-b", "rev-no-d"]);
        });
      }
    );

    maybeItTc(
      "concurrent writes to one slot always end on the newest event",
      async () => {
        await withPostgresDbService(async (db) => {
          await waitForTables(db, ["profile_events"]);

          const versions = Array.from({ length: 12 }, (_, index) =>
            latestOnlyEvent({
              id: `race-${String(index).padStart(2, "0")}`,
              pubkey: "race-owner",
              kind: 30019,
              created_at: 1000 + index,
            })
          );
          const shuffled = [...versions].sort(
            (a, b) =>
              ((a.created_at * 7919) % 13) - ((b.created_at * 7919) % 13)
          );

          await Promise.all(
            shuffled.map((event, index) =>
              index % 2 === 0 ? db.cacheEvent(event) : db.cacheEvents([event])
            )
          );

          await expect(
            db.fetchCachedEvents(30019, { pubkey: "race-owner" })
          ).resolves.toMatchObject([{ id: "race-11" }]);
        });
      }
    );

    maybeItTc(
      "events without a d tag share the empty-string slot and stale writes are reported",
      async () => {
        await withPostgresDbService(async (db) => {
          await waitForTables(db, ["community_events", "review_events"]);

          const community = (
            id: string,
            created_at: number,
            tags: string[][]
          ) =>
            latestOnlyEvent({
              id,
              pubkey: "no-d-owner",
              kind: 34550,
              created_at,
              tags,
            });
          const ids = async (kind: number, pubkey: string) =>
            (await db.fetchCachedEvents(kind, { pubkey }))
              .map((event) => event.id)
              .sort();

          // Two events with no d tag: only the newest survives.
          await expect(
            db.cacheEventStrict(community("no-d-new", 200, []))
          ).resolves.toBe(true);
          await expect(
            db.cacheEventStrict(community("no-d-old", 100, []))
          ).resolves.toBe(false);
          expect(await ids(34550, "no-d-owner")).toEqual(["no-d-new"]);

          // An explicit empty d tag is the same slot, so it replaces the above.
          await db.cacheEvent(community("empty-d", 300, [["d", ""]]));
          expect(await ids(34550, "no-d-owner")).toEqual(["empty-d"]);

          // A named d tag is a different slot and is left alone.
          await db.cacheEvent(community("named-d", 50, [["d", "named"]]));
          await db.cacheEvents([community("no-d-older", 10, [])]);
          expect(await ids(34550, "no-d-owner")).toEqual([
            "empty-d",
            "named-d",
          ]);

          // The same holds in a batch, and for reviews.
          await db.cacheEvents([
            community("batch-no-d-a", 400, []),
            community("batch-no-d-b", 500, []),
          ]);
          expect(await ids(34550, "no-d-owner")).toEqual([
            "batch-no-d-b",
            "named-d",
          ]);

          const review = (id: string, created_at: number) =>
            reviewEvent({
              id,
              pubkey: "no-d-reviewer",
              created_at,
              tags: [],
            });
          await db.cacheEvent(review("review-no-d-1", 100));
          await db.cacheEvent(review("review-no-d-2", 200));
          await db.cacheEvent(review("review-no-d-0", 50));
          expect(await ids(31555, "no-d-reviewer")).toEqual(["review-no-d-2"]);

          // Re-sending the stored event is not "skipped".
          await expect(
            db.cacheEventStrict(review("review-no-d-2", 200))
          ).resolves.toBe(true);
        });
      }
    );

    maybeItTc(
      "MCP read tools return only the newest revision of a listing",
      async () => {
        await withPostgresDbService(async (db) => {
          const seller = "5".repeat(64);
          const revision = (
            id: string,
            created_at: number,
            price: string
          ): NostrEvent => ({
            id,
            pubkey: seller,
            created_at,
            kind: 30402,
            tags: [
              ["d", "listing-1"],
              ["title", "Coffee"],
              ["price", price, "sats"],
            ],
            content: "",
            sig: "sig",
          });
          await db.cacheEventStrict(revision("revision-old", 100, "10"));
          await db.cacheEventStrict(revision("revision-new", 200, "99"));

          const { registerReadTools } =
            await import("../../../mcp/tools/read-tools");
          const tools = new Map<string, (args: unknown) => Promise<any>>();
          registerReadTools({
            registerTool: (
              name: string,
              _options: unknown,
              callback: (args: unknown) => Promise<any>
            ) => tools.set(name, callback),
          } as any);
          const call = async (name: string, args: unknown) =>
            JSON.parse((await tools.get(name)!(args)).content[0].text);

          const search = await call("search_products", {});
          expect(search.products.map((p: { id: string }) => p.id)).toEqual([
            "revision-new",
          ]);

          await expect(
            call("get_product_details", { productId: "revision-old" })
          ).resolves.toMatchObject({ error: "Product not found" });
          await expect(
            call("get_product_details", { productId: "revision-new" })
          ).resolves.toMatchObject({ id: "revision-new", price: 99 });
        });
      }
    );
  });
});
