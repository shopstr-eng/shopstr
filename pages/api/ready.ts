import type { NextApiRequest, NextApiResponse } from "next";
import { getDbPool } from "@/utils/db/db-service";

type ReadinessResponse = { status: "ready" | "not_ready" };
type MethodErrorResponse = { error: "Method not allowed" };

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<ReadinessResponse | MethodErrorResponse>
) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }

  try {
    await getDbPool().query("SELECT 1");
    return res.status(200).json({ status: "ready" });
  } catch (error) {
    console.error("Readiness check failed:", error);
    return res.status(503).json({ status: "not_ready" });
  }
}
