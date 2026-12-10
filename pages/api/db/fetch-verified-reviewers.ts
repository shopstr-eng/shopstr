import type { NextApiRequest, NextApiResponse } from "next";
import { getVerifiedReviewers } from "@/utils/db/db-service";
import { MAX_PRODUCT_ADDRESS_LENGTH } from "@/utils/orders/order-id-list";
import { applyRateLimit } from "@/utils/rate-limit";

const RATE_LIMIT = { limit: 300, windowMs: 60 * 1000 };
const HEX_32_BYTE = /^[0-9a-f]{64}$/;

// Public on purpose: the request names only a listing, and the answer lists
// only pubkeys that published a review of it. The server picks the reviewers
// from its cached reviews, so nobody can ask about an arbitrary pubkey.
export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  if (!applyRateLimit(req, res, "fetch-verified-reviewers", RATE_LIMIT)) return;

  const { merchantPubkey, d } = req.query;
  if (
    typeof merchantPubkey !== "string" ||
    !HEX_32_BYTE.test(merchantPubkey) ||
    typeof d !== "string" ||
    d === "" ||
    `30402:${merchantPubkey}:${d}`.length > MAX_PRODUCT_ADDRESS_LENGTH
  ) {
    return res.status(400).json({ error: "Invalid listing" });
  }

  try {
    const verifiedReviewers = await getVerifiedReviewers(merchantPubkey, d);
    res.setHeader("Cache-Control", "s-maxage=60, stale-while-revalidate=300");
    return res.status(200).json({ verifiedReviewers });
  } catch (error) {
    console.error("Failed to fetch verified reviewers:", error);
    return res
      .status(500)
      .json({ error: "Failed to fetch verified reviewers" });
  }
}
