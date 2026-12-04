import type { NextApiRequest, NextApiResponse } from "next";
import { getDbPool } from "@/utils/db/db-service";

// Much shorter than the pool's connection timeout, so a probe gets an answer.
const TIMEOUT_MS = 2000;
const PING = { text: "SELECT 1", query_timeout: TIMEOUT_MS };

// Overlapping requests share one check, so probes never pile up on the pool.
let pendingCheck: Promise<unknown> | null = null;

function queryDatabase(): Promise<unknown> {
  pendingCheck ??= getDbPool()
    .query(PING)
    .finally(() => {
      pendingCheck = null;
    });
  return pendingCheck;
}

/** Readiness: can the app reach its database? Liveness is /api/health. */
export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.setHeader("Allow", "GET, HEAD");
    return res.status(405).json({ error: "Method not allowed" });
  }
  res.setHeader("Cache-Control", "no-store");

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // The race also covers the wait for a connection, which query_timeout
    // does not.
    await Promise.race([
      queryDatabase(),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`No reply within ${TIMEOUT_MS}ms`)),
          TIMEOUT_MS
        );
      }),
    ]);
    return res.status(200).json({ status: "ok" });
  } catch (error) {
    console.error("Readiness check failed:", error);
    return res.status(503).json({ status: "unavailable" });
  } finally {
    clearTimeout(timer);
  }
}
