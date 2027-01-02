import type { NextApiRequest, NextApiResponse } from "next";
import { isAuthorizedCron } from "@/utils/cron-auth";
import { releaseCronLock, tryAcquireCronLock } from "@/utils/cron-lock";
import { refreshPendingCustomDomains } from "@/utils/custom-domain-service";

const JOB = "custom-domain-verify";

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

  const locked = await tryAcquireCronLock(JOB);
  if (!locked) {
    return res.status(200).json({ skipped: true, reason: "already_running" });
  }

  try {
    const result = await refreshPendingCustomDomains();
    return res.status(200).json(result);
  } catch (error) {
    console.error(
      "Custom domain verification sweep failed:",
      error instanceof Error ? error.message : String(error)
    );
    return res.status(503).json({ error: "Verification sweep failed" });
  } finally {
    await releaseCronLock(JOB).catch(() => undefined);
  }
}
