import type { NextApiRequest, NextApiResponse } from "next";
import { fetchAllWalletEventsFromDb } from "@/utils/db/db-service";
import { applyRateLimit } from "@/utils/rate-limit";

const RATE_LIMIT = { limit: 600, windowMs: 60 * 1000 };
const HEX_PUBKEY_REGEX = /^[0-9a-f]{64}$/;

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  if (!applyRateLimit(req, res, "fetch-wallet", RATE_LIMIT)) return;

  try {
    const { pubkey } = req.query;
    if (typeof pubkey !== "string") {
      return res.status(400).json({ error: "Invalid pubkey parameter" });
    }

    const normalizedPubkey = pubkey.trim().toLowerCase();
    if (!HEX_PUBKEY_REGEX.test(normalizedPubkey)) {
      return res.status(400).json({ error: "Invalid pubkey parameter" });
    }

    const walletEvents = await fetchAllWalletEventsFromDb(normalizedPubkey, {
      rethrow: true,
    });
    res.status(200).json(walletEvents);
  } catch (error) {
    console.error("Failed to fetch wallet events from database:", error);
    res.status(500).json({ error: "Failed to fetch wallet events" });
  }
}
