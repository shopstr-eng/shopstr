import type { NextApiRequest, NextApiResponse } from "next";
import { randomUUID } from "crypto";
import { Mint as CashuMint, Wallet as CashuWallet } from "@cashu/cashu-ts";
import { withMintRetry } from "@/utils/cashu/mint-retry-service";
import type { ListingOrderFormType } from "@/utils/payments/listing-pricing";
import { resolveListingOrderAmount } from "@/utils/payments/listing-order-amount";
import { respondWithQuoteRouteError } from "@/utils/payments/listing-resolution";
import { applyRateLimit } from "@/utils/rate-limit";
import { getTrustedMintUrl } from "@/utils/cashu/trusted-mints";
import {
  assertInventoryAvailable,
  buildInventoryItemFromProduct,
  rebindInventoryReservationSource,
  releaseInventoryReservation,
  reserveInventory,
} from "@/utils/db/inventory-service";

const RATE_LIMIT = { limit: 30, windowMs: 60 * 1000 };
const MINT_QUOTE_RESERVATION_TTL_SECONDS = 15 * 60;

type MintQuoteRequest = {
  productId?: string;
  formType?: ListingOrderFormType;
  selectedSize?: string;
  selectedVolume?: string;
  selectedWeight?: string;
  selectedBulkOption?: number | string;
  discountCode?: string;
  priceOnly?: boolean;
};

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  if (!applyRateLimit(req, res, "listing-mint-quote", RATE_LIMIT)) {
    return;
  }

  const {
    productId,
    formType = null,
    selectedSize,
    selectedVolume,
    selectedWeight,
    selectedBulkOption,
    discountCode,
    priceOnly = false,
  } = req.body as MintQuoteRequest;

  if (!productId) {
    return res.status(400).json({ error: "productId is required" });
  }

  try {
    const {
      product,
      pricing,
      amountSats: amount,
    } = await resolveListingOrderAmount(productId, {
      formType: formType ?? undefined,
      selectedSize,
      selectedVolume,
      selectedWeight,
      selectedBulkOption,
      discountCode,
    });
    const mint = getTrustedMintUrl();
    const inventoryItem = buildInventoryItemFromProduct(
      product,
      1,
      pricing.selectedSize,
      pricing.selectedBulkOption
    );

    if (priceOnly) {
      await assertInventoryAvailable([inventoryItem]);
      return res.status(200).json({
        amount,
        mintUrl: mint,
        pricing,
      });
    }

    const tempReservationId = `pending_${randomUUID()}`;
    const { reserved } = await reserveInventory({
      sourceType: "mint_quote",
      sourceId: tempReservationId,
      items: [inventoryItem],
      ttlSeconds: MINT_QUOTE_RESERVATION_TTL_SECONDS,
    });

    const wallet = new CashuWallet(new CashuMint(mint));
    let mintQuote;
    try {
      await wallet.loadMint();

      mintQuote = await withMintRetry(
        () => wallet.createMintQuoteBolt11(amount),
        { maxAttempts: 4, perAttemptTimeoutMs: 15000, totalTimeoutMs: 60000 }
      );
    } catch (mintError) {
      if (reserved) {
        await releaseInventoryReservation(
          "mint_quote",
          tempReservationId
        ).catch((err) =>
          console.error("Failed to release listing quote reservation:", err)
        );
      }
      throw mintError;
    }

    if (reserved) {
      await rebindInventoryReservationSource(
        "mint_quote",
        tempReservationId,
        mintQuote.quote
      );
    }

    return res.status(200).json({
      request: mintQuote.request,
      quote: mintQuote.quote,
      amount,
      mintUrl: mint,
      pricing,
    });
  } catch (error) {
    return respondWithQuoteRouteError(res, error);
  }
}
