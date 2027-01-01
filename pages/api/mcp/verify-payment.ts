import type { NextApiRequest, NextApiResponse } from "next";
import {
  Mint as CashuMint,
  Wallet as CashuWallet,
  MintQuoteState,
} from "@cashu/cashu-ts";
import { authenticateRequest, initializeApiKeysTable } from "@/utils/mcp/auth";
import {
  claimMcpLightningMint,
  getMcpLightningPayment,
  getMcpOrder,
  releaseMcpLightningClaim,
  saveMcpLightningMintOutputs,
  setMcpLightningToken,
  updateMcpOrderPayment,
} from "@/mcp/tools/purchase-tools";
import {
  mintPaidQuote,
  restoreMintedQuote,
  sendOrderPaymentDm,
} from "@/utils/mcp/order-payment";
import { recordRequest } from "@/utils/mcp/metrics";
import { applyRateLimit } from "@/utils/rate-limit";
import { withMintRetry } from "@/utils/cashu/mint-retry-service";
import { consumeInventoryReservation } from "@/utils/db/inventory-service";

// Polled by clients waiting for invoice settlement; the cap is generous
// because polling cadence + retries can stack, but bounded so an open
// invoice loop cannot saturate the mint quote-check pipeline.
const RATE_LIMIT = { limit: 120, windowMs: 60 * 1000 };
const PER_KEY_LIMIT = { limit: 60, windowMs: 60 * 1000 };

// How long a mint claim may run before it is treated as lost. Minting is a
// single call to the mint, so a claim this old means the server stopped midway.
const MINT_CLAIM_TIMEOUT_SECONDS = 120;

let tablesReady = false;

async function ensureTables() {
  if (!tablesReady) {
    await initializeApiKeysTable();
    tablesReady = true;
  }
}

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  const requestStart = Date.now();

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed. Use POST." });
  }

  if (!applyRateLimit(req, res, "mcp-verify-payment:ip", RATE_LIMIT)) {
    recordRequest(Date.now() - requestStart, false, "verify-payment");
    return;
  }

  await ensureTables();

  const apiKey = await authenticateRequest(req, res, "read_write");
  if (!apiKey) {
    recordRequest(Date.now() - requestStart, false, "verify-payment");
    return;
  }

  if (
    !applyRateLimit(
      req,
      res,
      "mcp-verify-payment:key",
      PER_KEY_LIMIT,
      String(apiKey.id)
    )
  ) {
    recordRequest(Date.now() - requestStart, false, "verify-payment");
    return;
  }

  const originalEnd = res.end.bind(res);
  (res as any).end = function (...args: any[]) {
    const durationMs = Date.now() - requestStart;
    res.setHeader("X-Response-Time", `${durationMs}ms`);
    recordRequest(durationMs, res.statusCode < 500, "verify-payment");
    return originalEnd(...args);
  };

  const { orderId } = req.body || {};

  if (!orderId) {
    return res.status(400).json({ error: "orderId is required" });
  }

  try {
    const order = await getMcpOrder(orderId);
    if (!order) {
      return res.status(404).json({ error: "Order not found" });
    }

    if (
      order.buyer_pubkey !== apiKey.pubkey &&
      order.seller_pubkey !== apiKey.pubkey
    ) {
      return res
        .status(403)
        .json({ error: "Not authorized to verify this order" });
    }

    if (order.payment_status === "paid") {
      return res.status(200).json({
        success: true,
        status: "paid",
        message: "Payment has already been confirmed.",
        orderId,
      });
    }

    const payment = await getMcpLightningPayment(orderId);
    if (!payment) {
      return res.status(400).json({
        error: "No pending Lightning payment found for this order.",
        orderId,
      });
    }

    const paymentInfo = {
      method: "lightning",
      amount: payment.amount_sats,
      currency: "sats",
      quoteId: payment.quote_id,
    };
    // A token saved by an earlier request means the invoice is already minted
    // and only the delivery to the seller is left.
    let token = payment.seller_token;

    if (!token) {
      const cashuMint = new CashuMint(payment.mint_url);
      const wallet = new CashuWallet(cashuMint);
      await wallet.loadMint();
      const quoteStatus = await withMintRetry(
        () => wallet.checkMintQuoteBolt11(payment.quote_id),
        { maxAttempts: 2, perAttemptTimeoutMs: 5000 }
      );

      if (quoteStatus.state === MintQuoteState.ISSUED) {
        // A negative age indicates DB clock skew backwards during a fresh
        // claim, so treat it as active until the timeout window elapses.
        const hasActiveClaim =
          typeof payment.claim_age_seconds === "number" &&
          Number.isFinite(payment.claim_age_seconds) &&
          payment.claim_age_seconds < MINT_CLAIM_TIMEOUT_SECONDS;
        if (hasActiveClaim) {
          return res.status(200).json({
            success: true,
            status: "processing",
            message: "Your payment is being settled. Check again shortly.",
            orderId,
            payment: paymentInfo,
          });
        }
        if (!payment.mint_outputs) {
          // Old rows may predate prepared-output storage, or another party
          // redeemed the quote. Keep the paid order available to reconcile.
          return res.status(409).json({
            error:
              "The invoice was issued without saved recovery outputs. Contact support with this order ID.",
            orderId,
          });
        }
        try {
          token = await restoreMintedQuote(
            payment.mint_url,
            payment.mint_outputs.keysetId,
            payment.mint_outputs.outputs,
            payment.amount_sats
          );
          await setMcpLightningToken(orderId, token);
        } catch (error) {
          console.error("Failed to recover issued MCP Lightning quote:", error);
          return res.status(503).json({
            error:
              "Payment was received but could not be recovered automatically. Contact support with this order ID.",
            orderId,
          });
        }
      }

      if (!token && quoteStatus.state !== MintQuoteState.PAID) {
        return res.status(200).json({
          success: true,
          status: "unpaid",
          message: "Payment has not been received yet. Please pay the invoice.",
          orderId,
          payment: { ...paymentInfo, mintUrl: payment.mint_url },
        });
      }

      if (!token && !(await claimMcpLightningMint(orderId))) {
        return res.status(200).json({
          success: true,
          status: "processing",
          message: "Your payment is being settled. Check again shortly.",
          orderId,
          payment: paymentInfo,
        });
      }

      if (!token) {
        // Another request may have saved outputs and released its claim
        // since our initial read. Reuse the state protected by our new claim.
        const claimedPayment = await getMcpLightningPayment(orderId);
        if (!claimedPayment) {
          throw new Error("Lightning payment disappeared after claiming mint");
        }
        try {
          token = await mintPaidQuote(
            payment.mint_url,
            payment.quote_id,
            payment.amount_sats,
            (keysetId, outputs) =>
              saveMcpLightningMintOutputs(orderId, keysetId, outputs),
            claimedPayment.mint_outputs
          );
        } catch (mintError) {
          // If the invoice is still PAID the mint did nothing, so the next
          // request may try again. Otherwise the mint may have gone through and
          // the claim stays, which stops a second attempt.
          const stillPaid = await wallet
            .checkMintQuoteBolt11(payment.quote_id)
            .then((quote) => quote.state === MintQuoteState.PAID)
            .catch(() => false);
          if (stillPaid) {
            await releaseMcpLightningClaim(orderId);
          }
          throw mintError;
        }
      }

      // Do not deliver until the token is durable for a possible DM retry.
      // Prepared outputs remain available if this write fails.
      if (quoteStatus.state === MintQuoteState.PAID) {
        await setMcpLightningToken(orderId, token);
      }
    }

    try {
      await sendOrderPaymentDm({
        orderId,
        buyerPubkey: order.buyer_pubkey,
        sellerPubkey: order.seller_pubkey,
        productAddress: payment.product_address,
        productTitle: order.product_title ?? "",
        quantity: order.quantity,
        amount: payment.amount_sats,
        token,
        selectedSpecs: payment.selected_specs ?? undefined,
        shippingAddress: order.shipping_address,
        // Sign as the buyer only when the buyer is the caller. A seller who
        // verifies must not send the payment from their own key.
        encryptedNsec:
          apiKey.pubkey === order.buyer_pubkey
            ? (apiKey.encrypted_nsec ?? null)
            : null,
      });
    } catch (error) {
      console.error("Failed to send Lightning payment to seller:", error);
      return res.status(502).json({
        error:
          "Your payment was received but could not be delivered to the seller yet. Call verify_payment again to retry.",
        orderId,
      });
    }

    await updateMcpOrderPayment(orderId, `ln_${payment.quote_id}`, "paid");
    await consumeInventoryReservation("mcp_order", orderId).catch((error) =>
      console.error("Failed to consume MCP order inventory:", error)
    );
    await setMcpLightningToken(orderId, null).catch((error) =>
      console.error("Failed to clear delivered payment token:", error)
    );

    return res.status(200).json({
      success: true,
      status: "paid",
      message:
        "Lightning payment confirmed! Your order is now being processed.",
      orderId,
      payment: paymentInfo,
    });
  } catch (error) {
    console.error("Payment verification failed:", error);
    return res.status(500).json({
      error: "Failed to verify payment",
      details: error instanceof Error ? error.message : "Unknown error",
    });
  }
}
