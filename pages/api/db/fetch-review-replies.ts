import type { NextApiRequest, NextApiResponse } from "next";
import { fetchReviewRepliesFromDb } from "@/utils/db/db-service";
import { MAX_PRODUCT_ADDRESS_LENGTH } from "@/utils/orders/order-id-list";
import { applyRateLimit } from "@/utils/rate-limit";

const RATE_LIMIT = { limit: 300, windowMs: 60 * 1000 };
const HEX_32_BYTE = /^[0-9a-f]{64}$/;

// Public: replies are public events, and the request names only a listing.
// The answer is limited to the listing seller's replies to the cached reviews
// of that listing. No Cache-Control, so a reload right after an edit or a
// delete never gets the old reply from a CDN.
export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  if (!applyRateLimit(req, res, "fetch-review-replies", RATE_LIMIT)) return;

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
    const replies = await fetchReviewRepliesFromDb(merchantPubkey, d);
    return res.status(200).json({ replies });
  } catch (error) {
    console.error("Failed to fetch review replies:", error);
    return res.status(500).json({ error: "Failed to fetch review replies" });
  }
}
