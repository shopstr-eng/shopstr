import { timingSafeEqual } from "crypto";
import type { NextApiRequest } from "next";

/** Shared bearer check for scheduled jobs. Unset CRON_SECRET fails closed. */
export function isAuthorizedCron(req: NextApiRequest): boolean {
  const configured = process.env.CRON_SECRET;
  if (!configured) return false;

  const header = req.headers.authorization;
  if (!header || !header.startsWith("Bearer ")) return false;

  const presented = Buffer.from(header.substring(7).trim());
  const expected = Buffer.from(configured);
  if (presented.length !== expected.length) return false;
  return timingSafeEqual(presented, expected);
}
