import type { NextApiRequest, NextApiResponse } from "next";
import {
  addDiscountCode,
  DatabaseUnavailableError,
  getDiscountCodesByPubkey,
  validateDiscountCode,
  deleteDiscountCode,
} from "@/utils/db/db-service";
import {
  buildDiscountCodeCreateProof,
  buildDiscountCodeDeleteProof,
  buildDiscountCodesListProof,
  extractSignedEventFromRequest,
  verifySignedHttpRequestProof,
} from "@/utils/nostr/request-auth";
import { applyRateLimit } from "@/utils/rate-limit";

// Low-volume CRUD for sellers; validation reads (GET with code+pubkey) sit
// on the buyer checkout path, so the limit is generous enough to cover a
// burst of cart adjustments.
const RATE_LIMIT = { limit: 120, windowMs: 60 * 1000 };

function getNonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  if (!applyRateLimit(req, res, "discount-codes", RATE_LIMIT)) return;

  if (req.method === "POST") {
    try {
      const body =
        req.body && typeof req.body === "object" && !Array.isArray(req.body)
          ? req.body
          : {};
      const { code, pubkey, discountPercentage, expiration } = body;

      const normalizedCode = getNonEmptyString(code);
      const normalizedPubkey = getNonEmptyString(pubkey);

      if (
        !normalizedCode ||
        !normalizedPubkey ||
        discountPercentage === undefined ||
        discountPercentage === null
      ) {
        return res.status(400).json({ error: "Missing required fields" });
      }

      // Same range as the seller form and the discount_codes CHECK constraint,
      // so a bad value is a 400 here instead of a database error and a 500.
      if (
        typeof discountPercentage !== "number" ||
        !Number.isFinite(discountPercentage) ||
        discountPercentage <= 0 ||
        discountPercentage > 100
      ) {
        return res.status(400).json({
          error: "discountPercentage must be greater than 0 and at most 100",
        });
      }

      if (
        expiration !== undefined &&
        expiration !== null &&
        (typeof expiration !== "number" ||
          !Number.isSafeInteger(expiration) ||
          expiration <= 0)
      ) {
        return res.status(400).json({
          error: "expiration must be a positive integer Unix timestamp",
        });
      }

      const normalizedExpiration = expiration ?? undefined;

      const signedEvent = extractSignedEventFromRequest(req);
      const verification = verifySignedHttpRequestProof(
        signedEvent,
        buildDiscountCodeCreateProof({
          code: normalizedCode,
          pubkey: normalizedPubkey,
          discountPercentage,
          expiration: normalizedExpiration,
        })
      );

      if (!verification.ok) {
        return res
          .status(verification.status)
          .json({ error: verification.error });
      }

      await addDiscountCode(
        normalizedCode,
        normalizedPubkey,
        discountPercentage,
        normalizedExpiration
      );
      res.status(200).json({ success: true });
    } catch (error) {
      console.error("Failed to add discount code:", error);
      res.status(500).json({ error: "Failed to add discount code" });
    }
  } else if (req.method === "GET") {
    try {
      const { pubkey, code, validate } = req.query;

      if (validate !== undefined) {
        if (typeof validate !== "string") {
          return res.status(400).json({ error: "Invalid validate parameter" });
        }

        if (validate) {
          const normalizedCode = getNonEmptyString(code);
          const normalizedPubkey = getNonEmptyString(pubkey);

          if (!normalizedCode || !normalizedPubkey) {
            return res.status(400).json({
              error: "Valid code and pubkey query parameters are required",
            });
          }

          const result = await validateDiscountCode(
            normalizedCode,
            normalizedPubkey,
            { rethrow: true }
          );
          return res.status(200).json(result);
        }
      }

      const normalizedPubkey = getNonEmptyString(pubkey);
      if (!normalizedPubkey) {
        return res.status(400).json({ error: "Pubkey required" });
      }

      const signedEvent = extractSignedEventFromRequest(req);
      const verification = verifySignedHttpRequestProof(
        signedEvent,
        buildDiscountCodesListProof(normalizedPubkey)
      );

      if (!verification.ok) {
        return res
          .status(verification.status)
          .json({ error: verification.error });
      }

      const codes = await getDiscountCodesByPubkey(normalizedPubkey);
      res.status(200).json(codes);
    } catch (error) {
      if (error instanceof DatabaseUnavailableError) {
        return res.status(503).json({
          error: "Service temporarily unavailable. Please try again.",
          reason: "database_unavailable",
        });
      }
      console.error("Failed to fetch discount codes:", error);
      res.status(500).json({ error: "Failed to fetch discount codes" });
    }
  } else if (req.method === "DELETE") {
    try {
      const body =
        req.body && typeof req.body === "object" && !Array.isArray(req.body)
          ? req.body
          : {};
      const { code, pubkey } = body;

      const normalizedCode = getNonEmptyString(code);
      const normalizedPubkey = getNonEmptyString(pubkey);

      if (!normalizedCode || !normalizedPubkey) {
        return res.status(400).json({ error: "Missing required fields" });
      }

      const signedEvent = extractSignedEventFromRequest(req);
      const verification = verifySignedHttpRequestProof(
        signedEvent,
        buildDiscountCodeDeleteProof({
          code: normalizedCode,
          pubkey: normalizedPubkey,
        })
      );

      if (!verification.ok) {
        return res
          .status(verification.status)
          .json({ error: verification.error });
      }

      await deleteDiscountCode(normalizedCode, normalizedPubkey);
      res.status(200).json({ success: true });
    } catch (error) {
      console.error("Failed to delete discount code:", error);
      res.status(500).json({ error: "Failed to delete discount code" });
    }
  } else {
    res.status(405).json({ error: "Method not allowed" });
  }
}
