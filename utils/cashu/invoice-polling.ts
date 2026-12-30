import { Invoice } from "@getalby/lightning-tools";
import { Mint as CashuMint, Wallet as CashuWallet } from "@cashu/cashu-ts";
import { withMintRetry } from "./mint-retry-service";
import {
  getPendingMintQuotes,
  markMintQuotePaid,
  removePendingMintQuote,
} from "./pending-mint-operations";

export const DEFAULT_INVOICE_EXPIRY_SECONDS = 3600;

/**
 * Decode the BOLT-11 expiry timestamp in milliseconds.
 * Falls back to `nowMs + fallbackExpirySeconds * 1000` if the invoice cannot
 * be decoded (e.g. malformed string or mocked lightning-tools in tests).
 */
export function getInvoiceExpiresAtMs(
  bolt11: string,
  nowMs = Date.now(),
  fallbackExpirySeconds = DEFAULT_INVOICE_EXPIRY_SECONDS
): number {
  try {
    if (typeof Invoice === "function" && bolt11) {
      const decoded = new Invoice({ pr: bolt11 });
      if (
        typeof decoded.timestamp === "number" &&
        Number.isFinite(decoded.timestamp) &&
        decoded.timestamp > 0
      ) {
        const expirySeconds =
          typeof decoded.expiry === "number" &&
          Number.isFinite(decoded.expiry) &&
          decoded.expiry > 0
            ? decoded.expiry
            : fallbackExpirySeconds;
        return (decoded.timestamp + expirySeconds) * 1000;
      }
    }
  } catch {
    // Fall back to default expiry window below.
  }
  return nowMs + fallbackExpirySeconds * 1000;
}

/**
 * Progressive backoff for invoice polling:
 * - 2s during the first minute
 * - 5s from 1 to 5 minutes
 * - 15s thereafter until invoice expiry
 */
export function getInvoicePollDelayMs(
  elapsedMs: number,
  remainingMs: number
): number {
  let delayMs: number;
  if (elapsedMs < 60_000) {
    delayMs = 2_000;
  } else if (elapsedMs < 5 * 60_000) {
    delayMs = 5_000;
  } else {
    delayMs = 15_000;
  }
  return Math.max(0, Math.min(delayMs, Math.max(0, remainingMs)));
}

/**
 * Sleep for `ms` milliseconds, resolving immediately with `false` if `signal`
 * aborts before the timer fires.
 */
export function waitForPollInterval(
  ms: number,
  signal?: AbortSignal
): Promise<boolean> {
  if (signal?.aborted) {
    return Promise.resolve(false);
  }
  if (ms <= 0) {
    return Promise.resolve(true);
  }
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      if (signal) {
        signal.removeEventListener("abort", onAbort);
      }
      resolve(true);
    }, ms);

    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };

    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });
}

/**
 * Format remaining milliseconds as `MM:SS` (or `H:MM:SS` when >= 1 hour).
 */
export function formatInvoiceCountdown(remainingMs: number): string {
  const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const mm = String(minutes).padStart(2, "0");
  const ss = String(seconds).padStart(2, "0");
  if (hours > 0) {
    return `${hours}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}

export type CancelCheckResult =
  "not_found" | "unpaid_removed" | "paid_preserved" | "unknown_preserved";

/**
 * Check the mint quote state before deleting a local `awaiting_payment`
 * record on cancel. If the buyer paid right as they closed/backed out, the
 * quote is promoted to `paid_unclaimed` so MintRecoveryBoot can claim it.
 * If the mint is unreachable, the record is preserved for boot recovery.
 */
export async function verifyAndCleanupCancelledMintQuote(params: {
  quoteId: string;
  mintUrl?: string;
  wallet?: CashuWallet;
}): Promise<CancelCheckResult> {
  const { quoteId } = params;
  const existing = getPendingMintQuotes().find((q) => q.quoteId === quoteId);
  if (!existing || existing.status !== "awaiting_payment") {
    return "not_found";
  }

  const mintUrl = params.mintUrl ?? existing.mintUrl;
  try {
    let wallet = params.wallet;
    if (!wallet) {
      wallet = new CashuWallet(new CashuMint(mintUrl));
      await wallet.loadMint();
    }
    const quoteState = await withMintRetry(
      () => wallet!.checkMintQuoteBolt11(quoteId),
      { maxAttempts: 2, perAttemptTimeoutMs: 5000, totalTimeoutMs: 10000 }
    );
    if (quoteState.state === "UNPAID") {
      removePendingMintQuote(quoteId);
      return "unpaid_removed";
    }
    if (quoteState.state === "PAID") {
      markMintQuotePaid(quoteId);
      return "paid_preserved";
    }
    return "unknown_preserved";
  } catch {
    return "unknown_preserved";
  }
}
