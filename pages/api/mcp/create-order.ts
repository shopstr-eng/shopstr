import type { NextApiRequest, NextApiResponse } from "next";
import { createHash, randomBytes } from "crypto";
import { Mint as CashuMint, Wallet as CashuWallet } from "@cashu/cashu-ts";
import { getSatoshiValue } from "@getalby/lightning-tools";
import { withMintRetry } from "@/utils/cashu/mint-retry-service";
import { toCashuMintAmountSats } from "@/utils/cashu/payment-amount";
import { sumProofAmounts } from "@/utils/cashu/proof-amount";
import { authenticateRequest, initializeApiKeysTable } from "@/utils/mcp/auth";
import {
  fetchAllProductsFromDb,
  fetchAllProfilesFromDb,
  validateDiscountCode,
} from "@/utils/db/db-service";
import { recordRequest } from "@/utils/mcp/metrics";
import {
  createMcpOrder,
  getMcpOrder,
  listMcpOrders,
  listMcpOrdersAsSeller,
  formatOrderForResponse,
  CreateOrderInput,
  completeMcpIdempotencyKey,
  reserveMcpIdempotencyKey,
} from "@/mcp/tools/purchase-tools";
import { parseTags } from "@/utils/parsers/product-parser-functions";
import { applyRateLimit } from "@/utils/rate-limit";
import { getTrustedMintUrl } from "@/utils/cashu/trusted-mints";

// MCP create-order is on the payment critical path; the per-IP cap is
// generous so a buyer cannot accidentally lock themselves out across
// retries, but bounded enough to stop a runaway client from owning the
// mint quote pipeline.
const RATE_LIMIT = { limit: 60, windowMs: 60 * 1000 };
const PER_KEY_LIMIT = { limit: 30, windowMs: 60 * 1000 };
const MAX_IDEMPOTENCY_KEY_LENGTH = 255;

const pendingLightningPayments = new Map<
  string,
  { quote: string; mintUrl: string; amount: number; orderId: string }
>();

let tablesReady = false;

async function ensureTables() {
  if (!tablesReady) {
    await initializeApiKeysTable();
    tablesReady = true;
  }
}

function generateOrderId(): string {
  return `mcp_${Date.now()}_${randomBytes(4).toString("hex")}`;
}

type PaymentMethod = "lightning" | "cashu";

async function getSellerProfile(sellerPubkey: string) {
  const profiles = await fetchAllProfilesFromDb();
  const profile = profiles.find(
    (p) => p.pubkey === sellerPubkey && (p.kind === 0 || p.kind === 30019)
  );
  if (!profile) return null;
  try {
    return JSON.parse(profile.content);
  } catch {
    return null;
  }
}

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  const requestStart = Date.now();

  if (!applyRateLimit(req, res, "mcp-create-order:ip", RATE_LIMIT)) {
    recordRequest(Date.now() - requestStart, false, "create-order");
    return;
  }

  await ensureTables();

  const apiKey = await authenticateRequest(req, res, "read_write");
  if (!apiKey) {
    recordRequest(Date.now() - requestStart, false, "create-order");
    return;
  }

  if (
    !applyRateLimit(
      req,
      res,
      "mcp-create-order:key",
      PER_KEY_LIMIT,
      String(apiKey.id)
    )
  ) {
    recordRequest(Date.now() - requestStart, false, "create-order");
    return;
  }

  const originalEnd = res.end.bind(res);
  (res as any).end = function (...args: any[]) {
    const durationMs = Date.now() - requestStart;
    res.setHeader("X-Response-Time", `${durationMs}ms`);
    recordRequest(durationMs, res.statusCode < 500, "create-order");
    return originalEnd(...args);
  };

  if (req.method === "POST") {
    const rawIdempotencyKey = req.headers["idempotency-key"];
    if (rawIdempotencyKey !== undefined) {
      if (
        typeof rawIdempotencyKey !== "string" ||
        rawIdempotencyKey.trim().length === 0 ||
        rawIdempotencyKey.length > MAX_IDEMPOTENCY_KEY_LENGTH ||
        /[\u0000-\u001f\u007f]/.test(rawIdempotencyKey)
      ) {
        return res.status(400).json({
          error: `Idempotency-Key must be a non-empty string of at most ${MAX_IDEMPOTENCY_KEY_LENGTH} characters.`,
        });
      }

      const idempotencyKey = rawIdempotencyKey.trim();
      const requestHash = hashIdempotencyRequest(req.body);
      try {
        const reservation = await reserveMcpIdempotencyKey(
          apiKey.id,
          idempotencyKey,
          requestHash
        );

        if (reservation.state === "payload_mismatch") {
          return res.status(409).json({
            error:
              "This Idempotency-Key was already used with a different request body. Use a new key for a new order.",
          });
        }
        if (reservation.state === "in_progress") {
          res.setHeader("Retry-After", "5");
          return res.status(409).json({
            error:
              "A request with this Idempotency-Key is still processing. Retry the same request shortly.",
          });
        }
        if (reservation.state === "replay") {
          res.setHeader("Idempotency-Replayed", "true");
          return res.status(reservation.status).json(reservation.body);
        }

        const originalJson = res.json.bind(res);
        res.json = (async (body: unknown) => {
          await completeMcpIdempotencyKey(
            apiKey.id,
            idempotencyKey,
            requestHash,
            res.statusCode,
            body
          );
          return originalJson(body);
        }) as typeof res.json;
      } catch (error) {
        console.error("Failed to reserve MCP idempotency key:", error);
        return res.status(500).json({
          error: "Failed to process idempotent order request",
        });
      }
    }

    return await handleCreateOrder(req, res, apiKey.id, apiKey.pubkey);
  }

  if (req.method === "GET") {
    const { orderId } = req.query;
    if (orderId && typeof orderId === "string") {
      return handleGetOrder(res, orderId, apiKey.pubkey);
    }
    return handleListOrders(req, res, apiKey.pubkey);
  }

  return res.status(405).json({ error: "Method not allowed" });
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableJson).join(",")}]`;
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(
        ([key, entryValue]) =>
          `${JSON.stringify(key)}:${stableJson(entryValue)}`
      );
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function hashIdempotencyRequest(body: unknown): string {
  return createHash("sha256")
    .update(stableJson(body ?? {}))
    .digest("hex");
}

async function handleCreateOrder(
  req: NextApiRequest,
  res: NextApiResponse,
  apiKeyId: number,
  buyerPubkey: string
) {
  const {
    productId,
    quantity = 1,
    shippingAddress,
    selectedSize,
    selectedVolume,
    selectedWeight,
    selectedBulkUnits,
    discountCode,
    paymentMethod = "lightning",
    cashuToken,
  } = req.body as CreateOrderInput & {
    selectedSize?: string;
    selectedVolume?: string;
    selectedWeight?: string;
    selectedBulkUnits?: number;
    discountCode?: string;
    paymentMethod?: PaymentMethod;
    cashuToken?: string;
  };

  if (!productId) {
    return res.status(400).json({ error: "productId is required" });
  }

  if (quantity < 1 || !Number.isInteger(quantity)) {
    return res
      .status(400)
      .json({ error: "quantity must be a positive integer" });
  }

  const validMethods: PaymentMethod[] = ["lightning", "cashu"];
  if (!validMethods.includes(paymentMethod)) {
    return res.status(400).json({
      error: `Invalid paymentMethod. Must be one of: ${validMethods.join(
        ", "
      )}`,
    });
  }

  try {
    const allProducts = await fetchAllProductsFromDb();
    const productEvent = allProducts.find((p) => p.id === productId);

    if (!productEvent) {
      return res.status(404).json({ error: "Product not found" });
    }

    const product = parseTags(productEvent);
    if (!product) {
      return res.status(500).json({ error: "Failed to parse product data" });
    }

    const selectedSpecs: Record<string, any> = {};

    if (selectedSize) {
      if (!product.sizes || !product.sizes.includes(selectedSize)) {
        return res.status(400).json({
          error: `Invalid size selection: "${selectedSize}"`,
          availableSizes: product.sizes || [],
        });
      }
      const sizeStock = product.sizeQuantities?.get(selectedSize);
      if (sizeStock !== undefined && sizeStock < quantity) {
        return res.status(400).json({
          error: `Insufficient stock for size "${selectedSize}"`,
          available: sizeStock,
          requested: quantity,
        });
      }
      selectedSpecs.size = selectedSize;
    } else if (product.quantity !== undefined && product.quantity < quantity) {
      return res.status(400).json({
        error: "Insufficient stock",
        available: product.quantity,
        requested: quantity,
      });
    }

    let unitPrice = product.price;
    const currency = product.currency || "sats";

    if (selectedVolume) {
      if (!product.volumes || !product.volumes.includes(selectedVolume)) {
        return res.status(400).json({
          error: `Invalid volume selection: "${selectedVolume}"`,
          availableVolumes: product.volumes || [],
        });
      }
      const volumePrice = product.volumePrices?.get(selectedVolume);
      if (volumePrice !== undefined) {
        unitPrice = volumePrice;
      }
      selectedSpecs.volume = selectedVolume;
      selectedSpecs.volumePrice = unitPrice;
    }

    if (selectedWeight) {
      if (!product.weights || !product.weights.includes(selectedWeight)) {
        return res.status(400).json({
          error: `Invalid weight selection: "${selectedWeight}"`,
          availableWeights: product.weights || [],
        });
      }
      const weightPrice = product.weightPrices?.get(selectedWeight);
      // Match shared listing pricing: volume takes precedence when both
      // dimensions are selected, while retaining the weight selection.
      if (!selectedVolume && weightPrice !== undefined) {
        unitPrice = weightPrice;
      }
      selectedSpecs.weight = selectedWeight;
      selectedSpecs.weightPrice = weightPrice ?? unitPrice;
    }

    let effectiveQuantity = quantity;
    let subtotal: number;

    if (selectedBulkUnits) {
      if (!product.bulkPrices || !product.bulkPrices.has(selectedBulkUnits)) {
        return res.status(400).json({
          error: `Invalid bulk tier: ${selectedBulkUnits} units`,
          availableBulkTiers: product.bulkPrices
            ? Array.from(product.bulkPrices.entries()).map(
                ([units, price]) => ({
                  units,
                  totalPrice: price,
                })
              )
            : [],
        });
      }
      const bulkTotalPrice = product.bulkPrices.get(selectedBulkUnits)!;
      subtotal = bulkTotalPrice * quantity;
      effectiveQuantity = selectedBulkUnits * quantity;
      selectedSpecs.bulk = {
        units: selectedBulkUnits,
        totalPrice: bulkTotalPrice,
        bundles: quantity,
      };
    } else {
      if (unitPrice === undefined) {
        return res.status(400).json({ error: "Listing price is missing" });
      }
      subtotal = unitPrice * quantity;
    }

    let shippingCost = product.shippingCost || 0;

    if (
      product.shippingType === "Free" ||
      product.shippingType === "Free/Pickup" ||
      product.shippingType === "Pickup" ||
      product.shippingType === "N/A"
    ) {
      shippingCost = 0;
    }

    let discountPercentage = 0;

    if (discountCode) {
      const discountResult = await validateDiscountCode(
        discountCode,
        product.pubkey
      );
      if (discountResult.valid && discountResult.discount_percentage) {
        discountPercentage = discountResult.discount_percentage;
        subtotal = subtotal * (1 - discountPercentage / 100);
      }
    }

    const sellerProfile = await getSellerProfile(product.pubkey);
    if (
      sellerProfile?.paymentMethodDiscounts &&
      typeof sellerProfile.paymentMethodDiscounts === "object"
    ) {
      const methodDiscount = sellerProfile.paymentMethodDiscounts["bitcoin"];
      if (typeof methodDiscount === "number" && methodDiscount > 0) {
        subtotal = subtotal * (1 - methodDiscount / 100);
      }
    }

    const totalAmount = subtotal + shippingCost;
    const orderId = generateOrderId();

    const pricingBlock: Record<string, any> = {
      unitPrice: unitPrice ?? 0,
      quantity: effectiveQuantity,
      subtotal: selectedBulkUnits
        ? product.bulkPrices!.get(selectedBulkUnits)! * quantity
        : (unitPrice ?? 0) * quantity,
      discountPercentage: discountPercentage || undefined,
      discountedSubtotal: discountPercentage ? subtotal : undefined,
      shippingCost,
      total: totalAmount,
      currency,
    };

    if (Object.keys(selectedSpecs).length > 0) {
      pricingBlock.selectedSpecs = selectedSpecs;
    }

    if (paymentMethod === "cashu") {
      return await handleCashuPayment(
        res,
        orderId,
        apiKeyId,
        buyerPubkey,
        product,
        productId,
        effectiveQuantity,
        totalAmount,
        currency,
        shippingAddress || null,
        pricingBlock,
        cashuToken
      );
    }

    return await handleLightningPayment(
      res,
      orderId,
      apiKeyId,
      buyerPubkey,
      product,
      productId,
      effectiveQuantity,
      totalAmount,
      currency,
      shippingAddress || null,
      pricingBlock
    );
  } catch (error) {
    console.error("Failed to create MCP order:", error);
    return res.status(500).json({
      error: "Failed to create order",
    });
  }
}

/**
 * Thrown only when the external fiat→sats price lookup fails or stalls, so
 * callers can answer 502 while local validation errors keep their existing
 * handling.
 */
class PriceConversionError extends Error {}

async function convertOrderTotalToSats(
  total: number,
  currency: string
): Promise<number> {
  const normalizedCurrency = currency.toLowerCase();
  if (normalizedCurrency === "sats" || normalizedCurrency === "sat") {
    return toCashuMintAmountSats(Math.round(total));
  }

  // The fiat conversion depends on an external price API; bound it so a
  // stalled API cannot hang the order request.
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let sats: number;
  try {
    sats = await Promise.race([
      getSatoshiValue({
        amount: total,
        currency,
      }),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(
          () => reject(new Error("price conversion timed out")),
          10_000
        );
      }),
    ]);
  } catch (error) {
    throw new PriceConversionError(
      `Could not convert ${currency} to sats: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
  }

  return toCashuMintAmountSats(Math.round(sats));
}

async function handleLightningPayment(
  res: NextApiResponse,
  orderId: string,
  apiKeyId: number,
  buyerPubkey: string,
  product: any,
  productId: string,
  quantity: number,
  totalAmount: number,
  currency: string,
  shippingAddress: Record<string, string> | null,
  pricingBlock: any
) {
  const mint = getTrustedMintUrl();

  let amountInSats: number;
  try {
    amountInSats = await convertOrderTotalToSats(totalAmount, currency);
  } catch (error) {
    if (error instanceof PriceConversionError) {
      return res.status(502).json({ error: error.message });
    }
    throw error;
  }

  try {
    const cashuMint = new CashuMint(mint);
    const wallet = new CashuWallet(cashuMint);
    await wallet.loadMint();
    const mintQuote = await wallet.createMintQuoteBolt11(amountInSats);

    const order = await createMcpOrder(
      orderId,
      apiKeyId,
      buyerPubkey,
      product.pubkey,
      productId,
      product.title,
      quantity,
      totalAmount,
      currency,
      shippingAddress,
      `ln_${mintQuote.quote}`
    );

    pendingLightningPayments.set(orderId, {
      quote: mintQuote.quote,
      mintUrl: mint,
      amount: amountInSats,
      orderId,
    });

    return res.status(402).json({
      status: "payment_required",
      message:
        "Lightning invoice created. Pay the invoice to complete your order.",
      paymentMethod: "lightning",
      order: formatOrderForResponse(order),
      payment: {
        bolt11: mintQuote.request,
        quoteId: mintQuote.quote,
        amount: amountInSats,
        currency: "sats",
        mintUrl: mint,
        expiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
        instructions: {
          step1: "Pay the bolt11 Lightning invoice using any Lightning wallet",
          step2: `Verify payment: POST /api/mcp/verify-payment with { "orderId": "${orderId}" }`,
          step3:
            "Once the invoice is paid, the order status will update to confirmed",
        },
      },
      pricing: pricingBlock,
    });
  } catch (error) {
    console.error("Lightning invoice generation failed:", error);
    return res.status(500).json({
      error: "Failed to generate Lightning invoice",
      details: error instanceof Error ? error.message : "Unknown error",
    });
  }
}

async function handleCashuPayment(
  res: NextApiResponse,
  orderId: string,
  apiKeyId: number,
  buyerPubkey: string,
  product: any,
  productId: string,
  quantity: number,
  totalAmount: number,
  currency: string,
  shippingAddress: Record<string, string> | null,
  pricingBlock: any,
  cashuToken?: string
) {
  if (!cashuToken) {
    return res.status(400).json({
      error:
        "cashuToken is required for Cashu payments. Provide a serialized Cashu token string.",
      example: {
        paymentMethod: "cashu",
        cashuToken: "cashuBo2F0...",
      },
    });
  }

  try {
    const { getDecodedToken } = await import("@cashu/cashu-ts");
    const decoded = getDecodedToken(cashuToken, []);

    if (!decoded || !decoded.proofs || decoded.proofs.length === 0) {
      return res.status(400).json({
        error: "Invalid Cashu token: no proofs found",
      });
    }

    const tokenAmount = sumProofAmounts(decoded.proofs);

    let requiredAmount: number;
    try {
      requiredAmount = await convertOrderTotalToSats(totalAmount, currency);
    } catch (error) {
      if (error instanceof PriceConversionError) {
        return res.status(502).json({ error: error.message });
      }
      throw error;
    }

    if (tokenAmount < requiredAmount) {
      return res.status(400).json({
        error: "Insufficient Cashu token amount",
        provided: tokenAmount,
        required: requiredAmount,
        currency: "sats",
      });
    }

    const tokenMintUrl = decoded.mint;
    const trustedMint = getTrustedMintUrl();

    // The token's embedded mint URL must match the server-controlled trusted mint.
    // Accepting a buyer-chosen mint would let an attacker point the server at a
    // fake mint that always reports redemption success, creating fraudulent paid
    // orders and opening SSRF to arbitrary internal endpoints.
    if (!tokenMintUrl || tokenMintUrl !== trustedMint) {
      return res.status(400).json({
        error:
          "Cashu token issuer is not a supported mint. Only tokens from trusted mints are accepted.",
        supportedMints: [trustedMint],
      });
    }

    try {
      const cashuMint = new CashuMint(tokenMintUrl);
      const wallet = new CashuWallet(cashuMint);
      await wallet.loadMint();
      await withMintRetry(() => wallet.receive(cashuToken), {
        maxAttempts: 4,
        perAttemptTimeoutMs: 20000,
        totalTimeoutMs: 90000,
      });
    } catch (redeemError) {
      console.error("Cashu token redemption failed:", redeemError);
      return res.status(400).json({
        error:
          "Failed to redeem Cashu token. It may be invalid or already spent.",
        details:
          redeemError instanceof Error ? redeemError.message : "Unknown error",
      });
    }

    const order = await createMcpOrder(
      orderId,
      apiKeyId,
      buyerPubkey,
      product.pubkey,
      productId,
      product.title,
      quantity,
      totalAmount,
      currency,
      shippingAddress,
      `cashu_${orderId}`
    );

    await updateOrderPaymentStatus(orderId, "paid");

    return res.status(201).json({
      success: true,
      paymentMethod: "cashu",
      message: "Payment received via Cashu tokens. Order confirmed.",
      order: formatOrderForResponse({ ...order, payment_status: "paid" }),
      payment: {
        method: "cashu",
        amount: tokenAmount,
        required: requiredAmount,
        status: "paid",
        change: tokenAmount > requiredAmount ? tokenAmount - requiredAmount : 0,
      },
      pricing: pricingBlock,
    });
  } catch (error) {
    console.error("Cashu payment failed:", error);
    return res.status(500).json({
      error: "Failed to process Cashu payment",
      details: error instanceof Error ? error.message : "Unknown error",
    });
  }
}

async function updateOrderPaymentStatus(orderId: string, status: string) {
  const { updateMcpOrderPayment } = await import("@/mcp/tools/purchase-tools");
  await updateMcpOrderPayment(orderId, `${status}_${orderId}`, status);
}

async function handleGetOrder(
  res: NextApiResponse,
  orderId: string,
  requesterPubkey: string
) {
  try {
    const order = await getMcpOrder(orderId);
    if (!order) {
      return res.status(404).json({ error: "Order not found" });
    }

    if (
      order.buyer_pubkey !== requesterPubkey &&
      order.seller_pubkey !== requesterPubkey
    ) {
      return res
        .status(403)
        .json({ error: "Not authorized to view this order" });
    }

    return res.status(200).json({
      success: true,
      order: formatOrderForResponse(order),
    });
  } catch (error) {
    console.error("Failed to get MCP order:", error);
    return res.status(500).json({ error: "Failed to get order" });
  }
}

async function handleListOrders(
  req: NextApiRequest,
  res: NextApiResponse,
  requesterPubkey: string
) {
  try {
    const limit = Number(req.query.limit) || 50;
    const offset = Number(req.query.offset) || 0;
    const rawRole = req.query.role;
    if (rawRole !== undefined && typeof rawRole !== "string") {
      return res.status(400).json({
        error: "Invalid role parameter. Must be 'buyer' or 'seller'.",
      });
    }
    const role = rawRole === undefined ? "buyer" : rawRole.trim().toLowerCase();

    if (role !== "buyer" && role !== "seller") {
      return res.status(400).json({
        error: "Invalid role parameter. Must be 'buyer' or 'seller'.",
      });
    }

    const orders =
      role === "seller"
        ? await listMcpOrdersAsSeller(requesterPubkey, limit, offset)
        : await listMcpOrders(requesterPubkey, limit, offset);

    return res.status(200).json({
      success: true,
      orders: orders.map(formatOrderForResponse),
      count: orders.length,
    });
  } catch (error) {
    console.error("Failed to list MCP orders:", error);
    return res.status(500).json({ error: "Failed to list orders" });
  }
}

export { pendingLightningPayments };
