import type { Pool, PoolClient } from "pg";
import { getInitializedDbPool } from "./db-service";

const PAYOUT_LEASE_SECONDS = 180;

export type PayoutStatus = "pending" | "paid" | "failed" | "abandoned";
export interface PayoutRecord {
  orderStatus: string;
  sellerNostrPubkey: string;
  amountSats: number;
  status: PayoutStatus;
  invoice: string | null;
  attemptCount: number;
  saveInvoice(invoice: string): Promise<void>;
  recordAttempt(): Promise<void>;
  finish(status: PayoutStatus, reason: string | null): Promise<void>;
}

type ClaimResult =
  | { kind: "no_order" }
  | { kind: "busy" }
  | {
      kind: "claimed";
      order: {
        status: string;
        seller_nostr_pubkey: string;
        amount_sats: string | number;
      };
      payout: {
        status: PayoutStatus;
        payout_invoice: string | null;
        attempt_count: string | number;
      };
      leaseToken: string | null;
    };

async function claimHodlPayoutLease(
  pool: Pool,
  hash: string
): Promise<ClaimResult> {
  const client = await pool.connect();
  let broken = false;
  let inTx = false;
  const onError = () => {
    broken = true;
  };
  client.on("error", onError);
  const query: PoolClient["query"] = ((...args: any[]) => {
    if (broken) throw new Error("Payout database connection lost");
    return (client.query as any)(...args);
  }) as PoolClient["query"];

  try {
    await query("BEGIN");
    inTx = true;

    const order = await query(
      "SELECT status, seller_nostr_pubkey, amount_sats FROM hodl_escrow_orders WHERE payment_hash = $1",
      [hash]
    );
    if (!order.rows[0]) {
      await query("COMMIT");
      inTx = false;
      return { kind: "no_order" };
    }

    await query(
      "INSERT INTO hodl_escrow_payouts (payment_hash) VALUES ($1) ON CONFLICT (payment_hash) DO NOTHING",
      [hash]
    );
    const payout = (
      await query(
        `SELECT status, payout_invoice, attempt_count,
                (claimed_at IS NOT NULL AND claimed_at >= clock_timestamp() - INTERVAL '${PAYOUT_LEASE_SECONDS} seconds') AS lease_active
         FROM hodl_escrow_payouts WHERE payment_hash = $1 FOR UPDATE`,
        [hash]
      )
    ).rows[0];

    if (payout.status !== "paid" && payout.lease_active) {
      await query("COMMIT");
      inTx = false;
      return { kind: "busy" };
    }

    let leaseToken: string | null = null;
    if (payout.status !== "paid") {
      const claimed = await query(
        "UPDATE hodl_escrow_payouts SET claimed_at = clock_timestamp(), updated_at = CURRENT_TIMESTAMP WHERE payment_hash = $1 RETURNING claimed_at::text AS lease_token",
        [hash]
      );
      leaseToken = claimed.rows[0]?.lease_token ?? null;
      if (!leaseToken) throw new Error("Failed to claim payout lease");
    }

    await query("COMMIT");
    inTx = false;
    return {
      kind: "claimed",
      order: order.rows[0],
      payout,
      leaseToken,
    };
  } catch (error) {
    if (inTx && !broken) {
      try {
        await client.query("ROLLBACK");
      } catch {
        broken = true;
      }
    }
    throw error;
  } finally {
    client.removeListener("error", onError);
    client.release(broken);
  }
}

/** Short-transaction row lease serializes workers without pinning pool connections across LND I/O. */
export async function withHodlPayout<T>(
  hash: string,
  work: (record: PayoutRecord | undefined) => Promise<T>
): Promise<T | null> {
  const pool = await getInitializedDbPool();
  const claim = await claimHodlPayoutLease(pool, hash);
  if (claim.kind === "no_order") return await work(undefined);
  if (claim.kind === "busy") return null;

  let leaseToken = claim.leaseToken;
  let finished = false;
  let leaseLost = false;
  try {
    return await work({
      orderStatus: claim.order.status,
      sellerNostrPubkey: claim.order.seller_nostr_pubkey,
      amountSats: Number(claim.order.amount_sats),
      status: claim.payout.status,
      invoice: claim.payout.payout_invoice,
      attemptCount: Number(claim.payout.attempt_count),
      async saveInvoice(invoice) {
        if (leaseLost) throw new Error("Payout lease lost");
        if (!leaseToken) throw new Error("Payout is already paid");
        const result = await pool.query(
          "UPDATE hodl_escrow_payouts SET payout_invoice = $2, invoice_stored_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE payment_hash = $1 AND payout_invoice IS NULL AND status <> 'paid' AND claimed_at = $3::timestamptz",
          [hash, invoice, leaseToken]
        );
        if (result.rowCount !== 1)
          throw new Error("Payout invoice is already recorded");
      },
      async recordAttempt() {
        if (leaseLost) throw new Error("Payout lease lost");
        if (!leaseToken) throw new Error("Payout is already paid");
        const result = await pool.query(
          "UPDATE hodl_escrow_payouts SET attempt_count = attempt_count + 1, claimed_at = clock_timestamp(), updated_at = CURRENT_TIMESTAMP WHERE payment_hash = $1 AND status <> 'paid' AND claimed_at = $2::timestamptz RETURNING claimed_at::text AS lease_token",
          [hash, leaseToken]
        );
        if (result.rowCount !== 1 || !result.rows[0]?.lease_token) {
          leaseToken = null;
          leaseLost = true;
          throw new Error("Payout lease lost");
        }
        leaseToken = result.rows[0].lease_token;
      },
      async finish(status, reason) {
        if (leaseLost) throw new Error("Payout lease lost");
        if (!leaseToken || finished) return;
        const result = await pool.query(
          "UPDATE hodl_escrow_payouts SET status = $2, last_error = $3, claimed_at = NULL, updated_at = CURRENT_TIMESTAMP, paid_at = CASE WHEN $2 = 'paid' THEN CURRENT_TIMESTAMP ELSE paid_at END WHERE payment_hash = $1 AND status <> 'paid' AND claimed_at = $4::timestamptz",
          [hash, status, reason?.slice(0, 500) ?? null, leaseToken]
        );
        if (result.rowCount !== 1) {
          leaseToken = null;
          leaseLost = true;
          throw new Error("Payout lease lost");
        }
        finished = true;
        leaseToken = null;
      },
    });
  } finally {
    if (leaseToken !== null && !finished) {
      try {
        await pool.query(
          "UPDATE hodl_escrow_payouts SET claimed_at = NULL WHERE payment_hash = $1 AND claimed_at = $2::timestamptz",
          [hash, leaseToken]
        );
      } catch {
        // Best-effort lease release; stale leases expire after PAYOUT_LEASE_SECONDS.
      }
    }
  }
}

/** A settled order is itself a durable obligation, including after a crash before payout-row creation. */
export async function listOwedHodlPayouts(): Promise<string[]> {
  const result = await (
    await getInitializedDbPool()
  ).query(`
    SELECT o.payment_hash FROM hodl_escrow_orders o
    LEFT JOIN hodl_escrow_payouts p USING (payment_hash)
    WHERE o.status = 'settled' AND (p.status IS NULL OR p.status <> 'paid')
      AND (p.claimed_at IS NULL OR p.claimed_at < clock_timestamp() - INTERVAL '${PAYOUT_LEASE_SECONDS} seconds')
      AND (p.updated_at IS NULL OR p.updated_at < CURRENT_TIMESTAMP - INTERVAL '30 seconds')
    ORDER BY p.updated_at ASC NULLS FIRST, o.payment_hash LIMIT 100
  `);
  return result.rows.map((row) => row.payment_hash);
}

export async function getHodlPayoutStatus(
  hash: string
): Promise<PayoutStatus | null> {
  const result = await (
    await getInitializedDbPool()
  ).query("SELECT status FROM hodl_escrow_payouts WHERE payment_hash = $1", [
    hash,
  ]);
  return result.rows[0]?.status ?? null;
}
