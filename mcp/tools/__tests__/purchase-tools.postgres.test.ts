/** @jest-environment node */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Pool } from "pg";
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { getDbPool } from "@/utils/db/db-service";
import {
  completeMcpIdempotencyKey,
  releaseMcpIdempotencyKey,
  reserveMcpIdempotencyKey,
  setMcpIdempotencyOrderId,
} from "../purchase-tools";

// Only replace the application pool factory. All queries use real connections.
jest.mock("@/utils/db/db-service", () => ({ getDbPool: jest.fn() }));
const postgres =
  process.env.RUN_TESTCONTAINERS === "1" ? describe : describe.skip;

postgres("MCP idempotency lease ownership", () => {
  let container: StartedPostgreSqlContainer;
  let pool: Pool;
  const args = [1, "key", "hash"] as const;

  beforeAll(async () => {
    const { PostgreSqlContainer } = await import("@testcontainers/postgresql");
    container = await new PostgreSqlContainer("postgres:15-alpine").start();
    pool = new Pool({ connectionString: container.getConnectionUri() });
    jest.mocked(getDbPool).mockReturnValue(pool);
    const schema = readFileSync(join(process.cwd(), "db/schema.sql"), "utf8");
    for (const name of ["mcp_api_keys", "mcp_idempotency_requests"]) {
      const start = schema.indexOf(`CREATE TABLE IF NOT EXISTS ${name} (`);
      if (start < 0) throw new Error(`Missing table ${name}`);
      await pool.query(schema.slice(start, schema.indexOf(";", start) + 1));
    }
    await pool.query(
      "INSERT INTO mcp_api_keys (key_prefix, key_hash, name, pubkey) VALUES ('test', 'hash', 'test', 'test')"
    );
  }, 180000);

  afterAll(async () => {
    await pool?.end();
    await container?.stop();
  }, 30000);

  beforeEach(async () => {
    await pool.query("TRUNCATE mcp_idempotency_requests");
  });

  it("allows one retry and fences the previous handler after takeover", async () => {
    const old = await reserveMcpIdempotencyKey(...args);
    if (old.state !== "reserved") throw new Error("Expected first reservation");
    await pool.query(
      "UPDATE mcp_idempotency_requests SET lease_until = now() - interval '1 second'"
    );
    await expect(
      reserveMcpIdempotencyKey(1, "key", "different")
    ).resolves.toEqual({
      state: "payload_mismatch",
    });
    const retries = await Promise.all([
      reserveMcpIdempotencyKey(...args),
      reserveMcpIdempotencyKey(...args),
    ]);
    expect(retries.map((r) => r.state).sort()).toEqual([
      "in_progress",
      "reserved",
    ]);
    const winner = retries.find((r) => r.state === "reserved");
    if (!winner) throw new Error("Missing winning retry");
    expect(winner.leaseUntil).not.toBe(old.leaseUntil);

    await expect(
      setMcpIdempotencyOrderId(...args, "old", old.leaseUntil)
    ).rejects.toThrow("not reserved");
    await expect(
      completeMcpIdempotencyKey(...args, 400, {}, old.leaseUntil)
    ).rejects.toThrow("not reserved");
    await releaseMcpIdempotencyKey(...args, old.leaseUntil);
    await setMcpIdempotencyOrderId(...args, "winner", winner.leaseUntil);
    await completeMcpIdempotencyKey(
      ...args,
      201,
      { id: "winner" },
      winner.leaseUntil
    );
    await expect(reserveMcpIdempotencyKey(...args)).resolves.toEqual({
      state: "replay",
      status: 201,
      body: { id: "winner" },
    });
  });

  it("keeps an expired order for reconciliation even after the TTL", async () => {
    const first = await reserveMcpIdempotencyKey(...args);
    if (first.state !== "reserved")
      throw new Error("Expected first reservation");
    await setMcpIdempotencyOrderId(...args, "started", first.leaseUntil);
    await pool.query(
      "UPDATE mcp_idempotency_requests SET lease_until = now(), expires_at = now()"
    );
    await expect(reserveMcpIdempotencyKey(...args)).resolves.toEqual({
      state: "reconciliation_required",
      orderId: "started",
    });
  });
});
