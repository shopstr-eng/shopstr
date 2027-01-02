import type { NextApiRequest, NextApiResponse } from "next";
import { isAuthorizedCron } from "@/utils/cron-auth";
import {
  getInitializedDbPool,
  SCHEMA_SETUP_VERSION,
} from "@/utils/db/db-service";

/** Run schema setup once against the configured DATABASE_URL. */
export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  if (req.method !== "GET" && req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }
  if (!isAuthorizedCron(req)) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  try {
    const pool = await getInitializedDbPool();
    const result = await pool.query<{ version: string }>(
      "SELECT version FROM schema_setup WHERE id = 1"
    );
    return res.status(200).json({
      ok: true,
      version: result.rows[0]?.version ?? SCHEMA_SETUP_VERSION,
    });
  } catch (error) {
    console.error(
      "Schema setup failed:",
      error instanceof Error ? error.message : String(error)
    );
    return res.status(503).json({ error: "Schema setup failed" });
  }
}
