import type { NextApiRequest, NextApiResponse } from "next";
import {
  Mint as CashuMint,
  MintQuoteState,
  Wallet as CashuWallet,
} from "@cashu/cashu-ts";
import { applyRateLimit } from "@/utils/rate-limit";
import { getTrustedMintUrl } from "@/utils/cashu/trusted-mints";
import { withMintRetry } from "@/utils/cashu/mint-retry-service";
import {
  consumeInventoryReservation,
  releaseInventoryReservation,
} from "@/utils/db/inventory-service";

const RATE_LIMIT = { limit: 60, windowMs: 60 * 1000 };

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  if (!applyRateLimit(req, res, "release-mint-quote", RATE_LIMIT)) {
    return;
  }

  const { quoteId } = (req.body ?? {}) as { quoteId?: unknown };
  if (typeof quoteId !== "string" || !quoteId.trim()) {
    return res.status(400).json({ error: "quoteId is required" });
  }

  const trimmedQuoteId = quoteId.trim();

  try {
    const mintUrl = getTrustedMintUrl();
    const wallet = new CashuWallet(new CashuMint(mintUrl));
    await wallet.loadMint();

    const quoteState = await withMintRetry(
      () => wallet.checkMintQuoteBolt11(trimmedQuoteId),
      { maxAttempts: 2, perAttemptTimeoutMs: 5000, totalTimeoutMs: 12000 }
    );

    if (
      quoteState.state === MintQuoteState.PAID ||
      quoteState.state === MintQuoteState.ISSUED
    ) {
      await consumeInventoryReservation("mint_quote", trimmedQuoteId);
      return res.status(409).json({
        released: false,
        error: "Quote is already paid and cannot be released",
      });
    }

    await releaseInventoryReservation("mint_quote", trimmedQuoteId);

    return res.status(200).json({
      released: true,
    });
  } catch (error) {
    console.error("Failed to release mint quote:", error);
    return res.status(502).json({
      error: "Failed to verify mint quote status before release",
    });
  }
}
