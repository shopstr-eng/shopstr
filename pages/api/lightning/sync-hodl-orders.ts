import { reconcileHodlDecisions } from "@/utils/lightning/hodl-recovery";
import { reconcileHodlPayouts } from "@/utils/lightning/hodl-seller-payout";
import type { NextApiRequest, NextApiResponse } from "next";
import { applyRateLimit } from "@/utils/rate-limit";
import { syncAllPendingHodlOrders } from "@/utils/lightning/hodl-status-sync";
import {
  getHodlInvoiceProvider,
  HodlInvoiceProviderUnavailableError,
} from "@/utils/lightning/hodl-invoice-provider-registry";
import { isAuthorizedCron } from "@/utils/cron-auth";
import { releaseCronLock, tryAcquireCronLock } from "@/utils/cron-lock";

const RATE_LIMIT = { limit: 10, windowMs: 60 * 1000 };
const HODL_RECOVERY_JOB = "hodl-recovery";

/** Authenticated scheduled recovery for hosts that cannot keep a worker running. */
export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  // Vercel Cron sends GET. Manual and Replit schedulers can keep using POST.
  if (req.method !== "POST" && req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed" });
  }
  if (!applyRateLimit(req, res, "sync-hodl-orders", RATE_LIMIT)) return;

  if (!isAuthorizedCron(req)) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  try {
    getHodlInvoiceProvider();
  } catch (error) {
    if (error instanceof HodlInvoiceProviderUnavailableError) {
      console.error("No hodl invoice provider available:", error);
      return res
        .status(503)
        .json({ error: "Lightning escrow is not available" });
    }
    throw error;
  }

  let locked = false;
  try {
    locked = await tryAcquireCronLock(HODL_RECOVERY_JOB);
  } catch (error) {
    console.error(
      "Failed to claim the hodl recovery lock:",
      error instanceof Error ? error.message : String(error)
    );
    return res.status(503).json({
      error: "Service temporarily unavailable. Please try again.",
      reason: "database_unavailable",
    });
  }

  if (!locked) {
    return res.status(200).json({
      skipped: true,
      reason: "already_running",
    });
  }

  let outcomes;
  try {
    outcomes = await syncAllPendingHodlOrders();
    await Promise.all([
      reconcileHodlPayouts(),
      reconcileHodlDecisions(outcomes),
    ]);
  } catch (error) {
    // Per-order failures are already caught and logged inside the sweep, so
    // reaching here means the batch itself could not be started — listing the
    // pending payment hashes failed.
    console.error(
      "Failed to sweep pending hodl escrow orders:",
      error instanceof Error ? error.message : String(error)
    );
    return res.status(503).json({
      error: "Service temporarily unavailable. Please try again.",
      reason: "database_unavailable",
    });
  } finally {
    try {
      await releaseCronLock(HODL_RECOVERY_JOB);
    } catch (error) {
      console.error(
        "Failed to release the hodl recovery lock:",
        error instanceof Error ? error.message : String(error)
      );
    }
  }

  // Counts only. Payment hashes are unguessable identifiers that authorize a
  // status lookup, so the sweep reports how much work it did and not which
  // orders it did it to.
  const synced = outcomes.filter((outcome) => outcome.ok).length;
  return res.status(200).json({
    total: outcomes.length,
    synced,
    failed: outcomes.length - synced,
  });
}
