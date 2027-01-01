import type { NextApiRequest, NextApiResponse } from "next";
import { randomUUID } from "crypto";
import { Mint as CashuMint, Wallet as CashuWallet } from "@cashu/cashu-ts";
import { withMintRetry } from "@/utils/cashu/mint-retry-service";
import {
  CartListingsChangedError,
  computeCartPricingWithInventory,
  CartPricingRequest,
} from "@/utils/payments/cart-pricing";
import { CART_LISTINGS_CHANGED } from "@/utils/payments/cart-listing-updates";
import { respondWithQuoteRouteError } from "@/utils/payments/listing-resolution";
import { applyRateLimit } from "@/utils/rate-limit";
import { getTrustedMintUrl } from "@/utils/cashu/trusted-mints";
import {
  assertInventoryAvailable,
  rebindInventoryReservationSource,
  releaseInventoryReservation,
  reserveInventory,
} from "@/utils/db/inventory-service";

const RATE_LIMIT = { limit: 30, windowMs: 60 * 1000 };
const MINT_QUOTE_RESERVATION_TTL_SECONDS = 15 * 60;

type CartMintQuoteRequest = CartPricingRequest & {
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

  if (!applyRateLimit(req, res, "cart-mint-quote", RATE_LIMIT)) {
    return;
  }

  const {
    items,
    formType,
    shippingPickupPreference,
    discountCodes,
    priceOnly = false,
  } = req.body as CartMintQuoteRequest;

  try {
    const { pricing, inventoryItems } = await computeCartPricingWithInventory(
      { items, formType, shippingPickupPreference, discountCodes },
      { requireCurrentListings: true }
    );
    const mint = getTrustedMintUrl();

    if (priceOnly) {
      await assertInventoryAvailable(inventoryItems);
      return res.status(200).json({
        amount: pricing.amount,
        mintUrl: mint,
        breakdown: pricing.breakdown,
        appliedDiscounts: pricing.appliedDiscounts,
      });
    }

    const tempReservationId = `pending_${randomUUID()}`;
    const { reserved } = await reserveInventory({
      sourceType: "mint_quote",
      sourceId: tempReservationId,
      items: inventoryItems,
      ttlSeconds: MINT_QUOTE_RESERVATION_TTL_SECONDS,
    });

    const wallet = new CashuWallet(new CashuMint(mint));
    let mintQuote;
    try {
      await wallet.loadMint();

      mintQuote = await withMintRetry(
        () => wallet.createMintQuoteBolt11(pricing.amount),
        { maxAttempts: 4, perAttemptTimeoutMs: 15000, totalTimeoutMs: 60000 }
      );
    } catch (mintError) {
      if (reserved) {
        await releaseInventoryReservation(
          "mint_quote",
          tempReservationId
        ).catch((err) =>
          console.error("Failed to release cart quote reservation:", err)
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
      amount: pricing.amount,
      mintUrl: mint,
      breakdown: pricing.breakdown,
      appliedDiscounts: pricing.appliedDiscounts,
    });
  } catch (error) {
    if (error instanceof CartListingsChangedError) {
      return res.status(409).json({
        code: CART_LISTINGS_CHANGED,
        error: error.message,
        updates: error.updates,
      });
    }
    return respondWithQuoteRouteError(res, error);
  }
}
