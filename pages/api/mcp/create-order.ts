import type { NextApiRequest, NextApiResponse } from "next";
import { createHash, randomBytes } from "crypto";
import {
  Mint as CashuMint,
  Wallet as CashuWallet,
  getTokenMetadata,
} from "@cashu/cashu-ts";
import { getSatoshiValue } from "@getalby/lightning-tools";
import { toCashuMintAmountSats } from "@/utils/cashu/payment-amount";
import { sumProofAmounts } from "@/utils/cashu/proof-amount";
import { isSellerP2pkEscrowActive } from "@/utils/cashu/p2pk-checkout";
import {
  OrderPaymentError,
  sendOrderPaymentDm,
  swapCashuPayment,
} from "@/utils/mcp/order-payment";
import { authenticateRequest, initializeApiKeysTable } from "@/utils/mcp/auth";
import {
  DatabaseUnavailableError,
  fetchAllProfilesFromDb,
  registerOrderParticipants,
  validateDiscountCode,
} from "@/utils/db/db-service";
import { recordRequest } from "@/utils/mcp/metrics";
import {
  createMcpOrder,
  saveMcpLightningPayment,
  updateMcpOrderPayment,
  getMcpOrder,
  listMcpOrders,
  listMcpOrdersAsSeller,
  formatOrderForResponse,
  CreateOrderInput,
  completeMcpIdempotencyKey,
  releaseMcpIdempotencyKey,
  reserveMcpIdempotencyKey,
  setMcpIdempotencyOrderId,
} from "@/mcp/tools/purchase-tools";
import {
  ListingNotFoundError,
  resolveLatestListing,
} from "@/utils/payments/listing-resolution";
import {
  getListingStock,
  getMissingListingSelection,
  getStockUnits,
  PricingValidationError,
  requireAvailableListing,
  requiresShippingAddress,
} from "@/utils/payments/listing-pricing";
import { hasValidShippingPostcode } from "@/utils/payments/shipping-postcode";
import { computeDiscountAmount } from "@/utils/payments/discount-amount";
import { applyRateLimit } from "@/utils/rate-limit";
import { getTrustedMintUrl } from "@/utils/cashu/trusted-mints";
import { assertMcpEncryptionConfigured } from "@/utils/mcp/secret-encryption";
import {
  buildInventoryItemFromProduct,
  consumeInventoryReservation,
  releaseInventoryReservation,
  reserveInventory,
} from "@/utils/db/inventory-service";

// MCP create-order is on the payment critical path; the per-IP cap is
// generous so a buyer cannot accidentally lock themselves out across
// retries, but bounded enough to stop a runaway client from owning the
// mint quote pipeline.
const RATE_LIMIT = { limit: 60, windowMs: 60 * 1000 };
const PER_KEY_LIMIT = { limit: 30, windowMs: 60 * 1000 };
const MAX_IDEMPOTENCY_KEY_LENGTH = 255;

type IdempotencyContext = {
  apiKeyId: number;
  key: string;
  requestHash: string;
  leaseUntil: string;
  released: boolean;
  sideEffectsStarted: boolean;
};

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

function hasShippingAddress(address: CreateOrderInput["shippingAddress"]) {
  if (!address) return false;
  const {
    name,
    address: street,
    city,
    stateProvince,
    country,
    postalCode,
  } = address;
  return (
    [name, street, city, stateProvince, country].every(
      (value) => typeof value === "string" && value.trim() !== ""
    ) &&
    (postalCode === undefined || typeof postalCode === "string") &&
    hasValidShippingPostcode(country, postalCode)
  );
}

// A seller's settings are split across two events: the user profile (kind 0)
// holds `p2pk`, the shop profile (kind 30019) holds `paymentMethodDiscounts`.
async function getSellerProfile(sellerPubkey: string, kind: 0 | 30019) {
  const profiles = await fetchAllProfilesFromDb({
    kind,
    pubkeys: [sellerPubkey],
  });
  const profile = profiles.find(
    (p) => p.pubkey === sellerPubkey && p.kind === kind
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
        if (reservation.state === "reconciliation_required") {
          return res.status(409).json({
            error:
              "This request may have created an order, but its result could not be saved. Contact support to reconcile it before retrying.",
            orderId: reservation.orderId,
          });
        }
        if (reservation.state === "replay") {
          res.setHeader("Idempotency-Replayed", "true");
          return res.status(reservation.status).json(reservation.body);
        }

        const originalJson = res.json.bind(res);
        const idempotencyContext: IdempotencyContext = {
          apiKeyId: apiKey.id,
          key: idempotencyKey,
          requestHash,
          leaseUntil: reservation.leaseUntil,
          released: false,
          sideEffectsStarted: false,
        };
        res.json = (async (body: unknown) => {
          if (!idempotencyContext.released) {
            if (
              res.statusCode >= 500 &&
              !idempotencyContext.sideEffectsStarted
            ) {
              // Transient failures before payment work begins are safe to retry
              // with this key. If release fails, leave the reservation pending
              // and skip completion so it cannot turn into a cached 5xx.
              await releaseIdempotencyAfterEarlyFailure(idempotencyContext);
            } else {
              try {
                await completeMcpIdempotencyKey(
                  apiKey.id,
                  idempotencyKey,
                  requestHash,
                  res.statusCode,
                  body,
                  idempotencyContext.leaseUntil
                );
              } catch (error) {
                // The order path may already have created an invoice or spent a
                // token. Send the response and leave the reservation in place;
                // after its lease it will require manual reconciliation.
                console.error(
                  "Failed to save MCP idempotency response:",
                  error
                );
                res.setHeader("Idempotency-Reconciliation-Required", "true");
              }
            }
          }
          return originalJson(body);
        }) as typeof res.json;
        return await handleCreateOrder(
          req,
          res,
          apiKey.id,
          apiKey.pubkey,
          apiKey.encrypted_nsec,
          idempotencyContext
        );
      } catch (error) {
        console.error("Failed to reserve MCP idempotency key:", error);
        return res.status(500).json({
          error: "Failed to process idempotent order request",
        });
      }
    }

    return await handleCreateOrder(
      req,
      res,
      apiKey.id,
      apiKey.pubkey,
      apiKey.encrypted_nsec
    );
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

async function markIdempotencySideEffect(
  context: IdempotencyContext | undefined,
  orderId: string
) {
  if (!context) return;
  await setMcpIdempotencyOrderId(
    context.apiKeyId,
    context.key,
    context.requestHash,
    orderId,
    context.leaseUntil
  );
  context.sideEffectsStarted = true;
}

async function releaseIdempotencyAfterEarlyFailure(
  context: IdempotencyContext | undefined
) {
  if (!context || context.released) return;
  try {
    await releaseMcpIdempotencyKey(
      context.apiKeyId,
      context.key,
      context.requestHash,
      context.leaseUntil
    );
  } catch (error) {
    console.error(
      "Failed to release early MCP idempotency reservation:",
      error
    );
  }
  context.released = true;
}

async function handleCreateOrder(
  req: NextApiRequest,
  res: NextApiResponse,
  apiKeyId: number,
  buyerPubkey: string,
  encryptedNsec?: string | null,
  idempotencyContext?: IdempotencyContext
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
    // As in the web checkout: look the listing up by id, then price and record
    // its latest revision.
    const product = await resolveLatestListing(productId);

    // A seller buying from themselves would hold both roles, which the status
    // rules cannot tell apart.
    if (product.pubkey === buyerPubkey) {
      return res
        .status(400)
        .json({ error: "Buyer and seller must be different" });
    }

    // Same rule as the web checkout: no sold, expired or out-of-stock listings.
    try {
      requireAvailableListing(product);
    } catch (error) {
      if (error instanceof PricingValidationError) {
        return res.status(400).json({ error: error.message });
      }
      throw error;
    }

    const missingSelection = getMissingListingSelection(product, {
      selectedSize,
      selectedVolume,
      selectedWeight,
    });
    if (missingSelection) {
      return res.status(400).json({
        error: missingSelection.message,
        field: missingSelection.field,
        availableOptions: missingSelection.availableOptions,
      });
    }

    if (
      requiresShippingAddress(product) &&
      !hasShippingAddress(shippingAddress)
    ) {
      return res.status(400).json({
        error: "Shipping address is required",
        field: "shippingAddress",
      });
    }

    const selectedSpecs: Record<string, any> = {};
    // With a bulk tier the quantity counts bundles, so stock is compared
    // with the units those bundles hold. An unknown tier is rejected below.
    const stockUnits = getStockUnits(
      quantity,
      selectedBulkUnits && product.bulkPrices?.has(selectedBulkUnits)
        ? selectedBulkUnits
        : undefined
    );

    if (selectedSize) {
      if (!product.sizes || !product.sizes.includes(selectedSize)) {
        return res.status(400).json({
          error: `Invalid size selection: "${selectedSize}"`,
          availableSizes: product.sizes || [],
        });
      }
      const sizeStock = product.sizeQuantities?.get(selectedSize);
      if (sizeStock !== undefined && sizeStock < stockUnits) {
        return res.status(400).json({
          error: `Insufficient stock for size "${selectedSize}"`,
          available: sizeStock,
          requested: stockUnits,
        });
      }
      selectedSpecs.size = selectedSize;
    } else {
      const listingStock = getListingStock(product);
      if (listingStock !== undefined && listingStock < stockUnits) {
        return res.status(400).json({
          error: "Insufficient stock",
          available: listingStock,
          requested: stockUnits,
        });
      }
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

    if (discountCode?.trim()) {
      const discountResult = await validateDiscountCode(
        discountCode,
        product.pubkey,
        { rethrow: true }
      );
      // Same rule as the web checkout: never charge full price for a bad code.
      if (!discountResult.valid || !discountResult.discount_percentage) {
        return res.status(400).json({ error: "Invalid discount code" });
      }
      discountPercentage = discountResult.discount_percentage;
      // Same discount rounding as the web checkout.
      subtotal = subtotal - computeDiscountAmount(subtotal, discountPercentage);
    }

    const shopProfile = await getSellerProfile(product.pubkey, 30019);
    if (
      shopProfile?.paymentMethodDiscounts &&
      typeof shopProfile.paymentMethodDiscounts === "object"
    ) {
      const methodDiscount = shopProfile.paymentMethodDiscounts["bitcoin"];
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
        product.id,
        effectiveQuantity,
        totalAmount,
        currency,
        shippingAddress || null,
        pricingBlock,
        cashuToken,
        encryptedNsec,
        idempotencyContext
      );
    }

    return await handleLightningPayment(
      res,
      orderId,
      apiKeyId,
      buyerPubkey,
      product,
      product.id,
      effectiveQuantity,
      totalAmount,
      currency,
      shippingAddress || null,
      pricingBlock,
      idempotencyContext
    );
  } catch (error) {
    if (error instanceof ListingNotFoundError) {
      return res.status(404).json({ error: "Product not found" });
    }
    if (error instanceof DatabaseUnavailableError) {
      return res.status(503).json({
        error: "Service temporarily unavailable. Please try again.",
      });
    }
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
    // Rounds up to a whole sat, as the web checkout does.
    return toCashuMintAmountSats(total);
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

  return toCashuMintAmountSats(sats);
}

// Escrow sellers need a locked token and an arbiter registration, which this
// endpoint cannot make, so they are refused before any funds move. The buyer
// and seller are also registered, so the seller's later status updates are
// trusted by the orders dashboard. Returns the listing address, or null after
// sending the error response.
async function prepareSellerPayment(
  res: NextApiResponse,
  orderId: string,
  buyerPubkey: string,
  product: any,
  idempotencyContext?: IdempotencyContext
): Promise<string | null> {
  const userProfile = await getSellerProfile(product.pubkey, 0);
  if (isSellerP2pkEscrowActive(userProfile?.p2pk)) {
    res.status(400).json({
      error:
        "This seller requires dispute escrow, which is not supported for MCP orders yet.",
    });
    return null;
  }

  if (!product.d) {
    res.status(500).json({ error: "Failed to parse product data" });
    return null;
  }
  const productAddress = `30402:${product.pubkey}:${product.d}`;

  await markIdempotencySideEffect(idempotencyContext, orderId);
  await registerOrderParticipants({
    orderId,
    buyerPubkey,
    sellerPubkey: product.pubkey,
    productAddress,
  });
  return productAddress;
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
  pricingBlock: any,
  idempotencyContext?: IdempotencyContext
) {
  const mint = getTrustedMintUrl();

  let amountInSats: number;
  try {
    amountInSats = await convertOrderTotalToSats(totalAmount, currency);
  } catch (error) {
    if (error instanceof PriceConversionError) {
      await releaseIdempotencyAfterEarlyFailure(idempotencyContext);
      return res.status(502).json({ error: error.message });
    }
    throw error;
  }

  let reserved = false;
  try {
    assertMcpEncryptionConfigured();
    const productAddress = await prepareSellerPayment(
      res,
      orderId,
      buyerPubkey,
      product,
      idempotencyContext
    );
    if (!productAddress) return;

    const inventoryItem = buildInventoryItemFromProduct(
      product,
      quantity,
      pricingBlock.selectedSpecs?.size
    );
    try {
      const reservationResult = await reserveInventory({
        sourceType: "mcp_order",
        sourceId: orderId,
        items: [inventoryItem],
        ttlSeconds: 900,
      });
      reserved = reservationResult.reserved;
    } catch (error) {
      if (error instanceof PricingValidationError) {
        await releaseIdempotencyAfterEarlyFailure(idempotencyContext);
        return res.status(400).json({ error: error.message });
      }
      throw error;
    }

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

    // Kept in the database so the payment can be confirmed after a restart
    // or on another server instance.
    try {
      await saveMcpLightningPayment({
        orderId,
        quoteId: mintQuote.quote,
        mintUrl: mint,
        amountSats: amountInSats,
        productAddress,
        selectedSpecs: pricingBlock.selectedSpecs,
      });
    } catch (error) {
      await updateMcpOrderPayment(orderId, `failed_${orderId}`, "failed").catch(
        (updateError) =>
          console.error("Failed to mark order as failed:", updateError)
      );
      throw error;
    }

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
    if (reserved) {
      await releaseInventoryReservation("mcp_order", orderId).catch((err) =>
        console.error("Failed to release MCP Lightning reservation:", err)
      );
    }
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
  cashuToken?: string,
  encryptedNsec?: string | null,
  idempotencyContext?: IdempotencyContext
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

  let metadata: ReturnType<typeof getTokenMetadata>;
  try {
    // Reads the token without the mint's keysets, so tokens from v2 keyset
    // mints decode too.
    metadata = getTokenMetadata(cashuToken);
  } catch {
    return res.status(400).json({ error: "Invalid Cashu token" });
  }

  if (metadata.incompleteProofs.length === 0) {
    return res.status(400).json({
      error: "Invalid Cashu token: no proofs found",
    });
  }

  if (metadata.unit !== "sat") {
    return res.status(400).json({
      error: `Only sat tokens are accepted, got "${metadata.unit}"`,
    });
  }

  try {
    const tokenAmount = sumProofAmounts(metadata.incompleteProofs);

    let requiredAmount: number;
    try {
      requiredAmount = await convertOrderTotalToSats(totalAmount, currency);
    } catch (error) {
      if (error instanceof PriceConversionError) {
        await releaseIdempotencyAfterEarlyFailure(idempotencyContext);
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

    const tokenMintUrl = metadata.mint;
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

    const productAddress = await prepareSellerPayment(
      res,
      orderId,
      buyerPubkey,
      product,
      idempotencyContext
    );
    if (!productAddress) return;

    const inventoryItem = buildInventoryItemFromProduct(
      product,
      quantity,
      pricingBlock.selectedSpecs?.size
    );
    let reserved = false;
    try {
      const reservationResult = await reserveInventory({
        sourceType: "mcp_order",
        sourceId: orderId,
        items: [inventoryItem],
        ttlSeconds: 900,
      });
      reserved = reservationResult.reserved;
    } catch (error) {
      if (error instanceof PricingValidationError) {
        await releaseIdempotencyAfterEarlyFailure(idempotencyContext);
        return res.status(400).json({ error: error.message });
      }
      throw error;
    }

    let settlement;
    try {
      settlement = await swapCashuPayment(
        cashuToken,
        tokenMintUrl,
        requiredAmount
      );
    } catch (error) {
      if (reserved) {
        await releaseInventoryReservation("mcp_order", orderId).catch((err) =>
          console.error("Failed to release MCP Cashu reservation:", err)
        );
      }
      throw error;
    }

    // From here the buyer's token is spent. If the order cannot be finished,
    // the buyer gets everything back in `refundToken`.
    const refund = async (error: string) => {
      if (reserved) {
        await releaseInventoryReservation("mcp_order", orderId).catch((err) =>
          console.error("Failed to release refunded MCP reservation:", err)
        );
      }
      return res.status(502).json({
        error,
        refundToken: settlement.refundToken,
        refundAmount: settlement.refundAmount,
        currency: "sats",
      });
    };

    let order;
    try {
      order = await createMcpOrder(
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
    } catch (error) {
      console.error("Failed to record Cashu order:", error);
      return await refund(
        "Order could not be recorded. Use refundToken to recover your sats."
      );
    }

    try {
      await sendOrderPaymentDm({
        orderId,
        buyerPubkey,
        sellerPubkey: product.pubkey,
        productAddress,
        productTitle: product.title,
        quantity,
        amount: requiredAmount,
        token: settlement.sellerToken,
        selectedSpecs: pricingBlock.selectedSpecs,
        shippingAddress,
        encryptedNsec,
      });
    } catch (error) {
      console.error("Failed to send Cashu payment to seller:", error);
      await updateMcpOrderPayment(orderId, `failed_${orderId}`, "failed").catch(
        (updateError) =>
          console.error("Failed to mark order as failed:", updateError)
      );
      return await refund(
        "Payment could not be delivered to the seller. Use refundToken to recover your sats."
      );
    }

    // The seller already has the payment, so a failed status write must not
    // turn a completed order into an error.
    try {
      await updateMcpOrderPayment(orderId, `paid_${orderId}`, "paid");
    } catch (error) {
      console.error("Failed to mark Cashu order as paid:", error);
    }

    if (reserved) {
      await consumeInventoryReservation("mcp_order", orderId).catch((err) =>
        console.error("Failed to consume MCP Cashu inventory:", err)
      );
    }

    return res.status(201).json({
      success: true,
      paymentMethod: "cashu",
      message: "Payment sent to the seller. Order confirmed.",
      order: formatOrderForResponse({ ...order, payment_status: "paid" }),
      payment: {
        method: "cashu",
        amount: tokenAmount,
        required: requiredAmount,
        status: "paid",
        change: settlement.changeAmount,
        changeToken: settlement.changeToken,
      },
      pricing: pricingBlock,
    });
  } catch (error) {
    if (error instanceof OrderPaymentError) {
      return res.status(error.status).json({ error: error.message });
    }
    console.error("Cashu payment failed:", error);
    return res.status(500).json({
      error: "Failed to process Cashu payment",
      details: error instanceof Error ? error.message : "Unknown error",
    });
  }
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
