/** @jest-environment node */
import { EventEmitter } from "events";
const client = Object.assign(new EventEmitter(), {
  query: jest.fn(),
  release: jest.fn(),
});
const pool = { connect: jest.fn(async () => client), query: jest.fn() };
jest.mock("../db-service", () => ({ getInitializedDbPool: async () => pool }));
import { withHodlPayout, listOwedHodlPayouts } from "../hodl-payout-store";
beforeEach(() => {
  jest.clearAllMocks();
  client.query.mockImplementation(async (sql: string) => {
    if (sql.includes("SELECT status, seller"))
      return {
        rows: [
          {
            status: "settled",
            seller_nostr_pubkey: "seller",
            amount_sats: "42",
          },
        ],
      };
    if (sql.includes("FOR UPDATE"))
      return {
        rows: [
          {
            status: "pending",
            payout_invoice: null,
            attempt_count: 0,
            lease_active: false,
          },
        ],
      };
    if (sql.includes("RETURNING claimed_at::text"))
      return {
        rows: [{ lease_token: "2026-12-16 00:00:00.123456+00" }],
        rowCount: 1,
      };
    return { rows: [], rowCount: 1 };
  });
  pool.query.mockImplementation(async (sql: string) => {
    if (sql.includes("RETURNING claimed_at::text"))
      return {
        rows: [{ lease_token: "2026-12-16 00:00:05.123456+00" }],
        rowCount: 1,
      };
    return { rows: [], rowCount: 1 };
  });
});

it("releases the database client before running work and clears the lease when work throws", async () => {
  let releaseCountInsideWork = 0;

  await expect(
    withHodlPayout("hash", async () => {
      releaseCountInsideWork = client.release.mock.calls.length;
      throw new Error("crash");
    })
  ).rejects.toThrow("crash");

  expect(releaseCountInsideWork).toBe(1);
  expect(client.release).toHaveBeenCalledWith(false);
  expect(pool.query).toHaveBeenCalledWith(
    expect.stringContaining("SET claimed_at = NULL"),
    ["hash", "2026-12-16 00:00:00.123456+00"]
  );
  expect(client.query).not.toHaveBeenCalledWith(
    expect.stringContaining("pg_try_advisory_lock"),
    expect.anything()
  );
});

it("does not run a competing worker while an active lease is held", async () => {
  client.query.mockImplementation(async (sql: string) => {
    if (sql.includes("SELECT status, seller"))
      return {
        rows: [
          {
            status: "settled",
            seller_nostr_pubkey: "seller",
            amount_sats: "42",
          },
        ],
      };
    if (sql.includes("FOR UPDATE"))
      return {
        rows: [
          {
            status: "pending",
            payout_invoice: null,
            attempt_count: 0,
            lease_active: true,
          },
        ],
      };
    return { rows: [], rowCount: 1 };
  });
  const work = jest.fn();

  expect(await withHodlPayout("hash", work)).toBeNull();
  expect(work).not.toHaveBeenCalled();
  expect(client.release).toHaveBeenCalledWith(false);
});

it("still passes paid status to work instead of treating it as in_progress", async () => {
  client.query.mockImplementation(async (sql: string) => {
    if (sql.includes("SELECT status, seller"))
      return {
        rows: [
          {
            status: "settled",
            seller_nostr_pubkey: "seller",
            amount_sats: "42",
          },
        ],
      };
    if (sql.includes("FOR UPDATE"))
      return {
        rows: [
          {
            status: "paid",
            payout_invoice: "lnbc1paid",
            attempt_count: 1,
            lease_active: true,
          },
        ],
      };
    return { rows: [], rowCount: 1 };
  });

  const result = await withHodlPayout("hash", async (row) => row?.status);
  expect(result).toBe("paid");
});

it("marks the claim client broken and skips work when the claim connection fails", async () => {
  client.query.mockImplementation(async (sql: string) => {
    if (sql === "BEGIN") return { rows: [], rowCount: 0 };
    client.emit("error", new Error("lost connection"));
    throw new Error("lost connection");
  });
  const work = jest.fn();

  await expect(withHodlPayout("hash", work)).rejects.toThrow("lost connection");
  expect(work).not.toHaveBeenCalled();
  expect(client.release).toHaveBeenCalledWith(true);
});

it("refuses to overwrite an invoice already committed by another worker", async () => {
  await expect(
    withHodlPayout("hash", async (row) => {
      pool.query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
      await row!.saveInvoice("new invoice");
    })
  ).rejects.toThrow("already recorded");
});

it("rejects recordAttempt if another worker took over an expired lease", async () => {
  await expect(
    withHodlPayout("hash", async (row) => {
      pool.query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
      await row!.recordAttempt();
    })
  ).rejects.toThrow("lease lost");

  expect(pool.query).toHaveBeenCalledTimes(1);
});

it("throws lease lost when finish loses lease ownership and skips extra cleanup", async () => {
  await expect(
    withHodlPayout("hash", async (row) => {
      pool.query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
      await row!.finish("paid", null);
    })
  ).rejects.toThrow("lease lost");

  expect(pool.query).toHaveBeenCalledTimes(1);
});

it("rejects subsequent writes after lease ownership is lost", async () => {
  await withHodlPayout("hash", async (row) => {
    pool.query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
    await expect(row!.finish("paid", null)).rejects.toThrow("lease lost");
    await expect(row!.saveInvoice("invoice")).rejects.toThrow("lease lost");
    await expect(row!.recordAttempt()).rejects.toThrow("lease lost");
    await expect(row!.finish("pending", "retry")).rejects.toThrow("lease lost");
  });

  expect(pool.query).toHaveBeenCalledTimes(1);
});

it("clears claimed_at when finish completes normally without an extra cleanup query", async () => {
  await withHodlPayout("hash", async (row) => {
    await row!.finish("paid", null);
  });

  expect(pool.query).toHaveBeenCalledTimes(1);
  expect(pool.query).toHaveBeenCalledWith(
    expect.stringContaining("claimed_at = NULL"),
    ["hash", "paid", null, "2026-12-16 00:00:00.123456+00"]
  );
});

it("scans settled obligations including missing payout records and excludes active leases", async () => {
  pool.query.mockResolvedValue({ rows: [{ payment_hash: "owed" }] });
  expect(await listOwedHodlPayouts()).toEqual(["owed"]);
  expect(pool.query).toHaveBeenCalledWith(
    expect.stringContaining("LEFT JOIN hodl_escrow_payouts")
  );
  expect(pool.query).toHaveBeenCalledWith(
    expect.stringContaining("p.claimed_at IS NULL")
  );
});
