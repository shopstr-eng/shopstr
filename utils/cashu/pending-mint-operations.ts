import { Wallet as CashuWallet, Proof } from "@cashu/cashu-ts";
import { withMintRetry } from "./mint-retry-service";
import { storage, STORAGE_KEYS } from "@/utils/storage";

export type PendingMintQuoteStatus =
  "awaiting_payment" | "paid_unclaimed" | "claimed" | "failed_terminal";

export interface PendingMintQuote {
  quoteId: string;
  mintUrl: string;
  amount: number;
  invoice: string;
  /** Bound at write time so another account signing in on the same browser cannot claim these proofs. */
  ownerPubkey?: string;
  createdAt: number;
  lastAttemptAt?: number;
  attempts: number;
  status: PendingMintQuoteStatus;
  lastErrorMessage?: string;
}

/**
 * Mints typically retain quote state for ~24 h. After this much wall-clock
 * time we stop trying to recover and mark the quote terminally lost.
 */
export const PAID_UNCLAIMED_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

function readAll(): PendingMintQuote[] {
  return storage.getJson<PendingMintQuote[]>(
    STORAGE_KEYS.PENDING_MINT_QUOTES,
    []
  );
}

function writeAll(quotes: PendingMintQuote[]): void {
  storage.setJson(STORAGE_KEYS.PENDING_MINT_QUOTES, quotes);
}

export interface RecordPendingMintQuoteInput {
  quoteId: string;
  mintUrl: string;
  amount: number;
  invoice: string;
  ownerPubkey?: string;
  status?: PendingMintQuoteStatus;
}

export function recordPendingMintQuote(
  input: RecordPendingMintQuoteInput
): PendingMintQuote {
  const quotes = readAll();
  const existingIdx = quotes.findIndex((q) => q.quoteId === input.quoteId);
  const existing = existingIdx >= 0 ? quotes[existingIdx] : undefined;
  const now = Date.now();
  const ownerPubkey = input.ownerPubkey ?? existing?.ownerPubkey;
  const next: PendingMintQuote = {
    quoteId: input.quoteId,
    mintUrl: input.mintUrl,
    amount: input.amount,
    invoice: input.invoice,
    ...(ownerPubkey ? { ownerPubkey } : {}),
    createdAt: existing ? existing.createdAt : now,
    attempts: existing ? existing.attempts : 0,
    status: input.status ?? "awaiting_payment",
  };
  if (existingIdx >= 0) {
    quotes[existingIdx] = { ...existing!, ...next };
  } else {
    quotes.push(next);
  }
  writeAll(quotes);
  return next;
}

export function updatePendingMintQuote(
  quoteId: string,
  patch: Partial<PendingMintQuote>
): PendingMintQuote | undefined {
  const quotes = readAll();
  const idx = quotes.findIndex((q) => q.quoteId === quoteId);
  if (idx < 0) return undefined;
  const merged = { ...quotes[idx]!, ...patch };
  quotes[idx] = merged;
  writeAll(quotes);
  return merged;
}

export function markMintQuotePaid(quoteId: string): void {
  updatePendingMintQuote(quoteId, { status: "paid_unclaimed" });
}

export function removePendingMintQuote(quoteId: string): void {
  const quotes = readAll().filter((q) => q.quoteId !== quoteId);
  writeAll(quotes);
}

export function markMintQuoteClaimed(quoteId: string): void {
  removePendingMintQuote(quoteId);
}

export function getPendingMintQuotes(filter?: {
  status?: PendingMintQuoteStatus;
  mintUrl?: string;
  ownerPubkey?: string;
}): PendingMintQuote[] {
  let quotes = readAll();
  if (filter?.status) quotes = quotes.filter((q) => q.status === filter.status);
  if (filter?.mintUrl)
    quotes = quotes.filter((q) => q.mintUrl === filter.mintUrl);
  if (filter?.ownerPubkey !== undefined)
    quotes = quotes.filter((q) => q.ownerPubkey === filter.ownerPubkey);
  return quotes;
}

export interface RecoveryDeps {
  /**
   * Signed-in account pubkey. When provided, only quotes bound to this exact
   * `ownerPubkey` are inspected or claimed; quotes belonging to another user
   * or legacy unbound quotes are skipped untouched.
   */
  ownerPubkey?: string;
  /**
   * Build a `loadMint`-ready CashuWallet bound to the given mint URL.
   * Caller is responsible for the v3+ `await wallet.loadMint()` call.
   */
  buildWallet: (mintUrl: string) => Promise<CashuWallet>;
  /**
   * Persist newly-recovered proofs (typically: append to local tokens,
   * publish a kind-7375 wallet event). Throwing aborts the recovery so the
   * pending record is preserved for the next attempt.
   */
  onProofsClaimed: (quote: PendingMintQuote, proofs: Proof[]) => Promise<void>;
  /** Optional structured logger; defaults to console. */
  logger?: Pick<Console, "warn" | "error" | "info">;
}

export interface RecoveryResult {
  total: number;
  recovered: number;
  failed: number;
  stillPending: number;
  abandoned: number;
}

const inFlightRecoveryByOwner = new Map<string, Promise<RecoveryResult>>();

/**
 * Walk pending mint quotes in localStorage (scoped to `deps.ownerPubkey` when
 * provided) and attempt to advance each to a terminal state.
 *
 * Safe to invoke on every app boot; uses the mint as the source of truth.
 * Concurrent calls for the same owner share one in-flight pass so quotes are
 * never claimed twice in parallel.
 */
export function recoverPendingMintQuotes(
  deps: RecoveryDeps
): Promise<RecoveryResult> {
  const ownerKey = deps.ownerPubkey ?? "__all__";
  const existing = inFlightRecoveryByOwner.get(ownerKey);
  if (existing) {
    return existing;
  }

  const run = runRecoverPendingMintQuotes(deps).finally(() => {
    if (inFlightRecoveryByOwner.get(ownerKey) === run) {
      inFlightRecoveryByOwner.delete(ownerKey);
    }
  });
  inFlightRecoveryByOwner.set(ownerKey, run);
  return run;
}

async function runRecoverPendingMintQuotes(
  deps: RecoveryDeps
): Promise<RecoveryResult> {
  const log = deps.logger ?? console;
  const result: RecoveryResult = {
    total: 0,
    recovered: 0,
    failed: 0,
    stillPending: 0,
    abandoned: 0,
  };
  const all =
    deps.ownerPubkey !== undefined
      ? getPendingMintQuotes({ ownerPubkey: deps.ownerPubkey })
      : getPendingMintQuotes();
  result.total = all.length;
  if (all.length === 0) return result;

  for (const quote of all) {
    if (quote.status === "claimed" || quote.status === "failed_terminal") {
      continue;
    }
    if (Date.now() - quote.createdAt > PAID_UNCLAIMED_MAX_AGE_MS) {
      updatePendingMintQuote(quote.quoteId, {
        status: "failed_terminal",
        lastErrorMessage: "Pending quote exceeded maximum recovery age",
      });
      result.abandoned++;
      continue;
    }

    try {
      const wallet = await deps.buildWallet(quote.mintUrl);
      const state = await withMintRetry(
        () => wallet.checkMintQuoteBolt11(quote.quoteId),
        { maxAttempts: 3, perAttemptTimeoutMs: 10000, totalTimeoutMs: 45000 }
      );

      if (state.state === "UNPAID") {
        result.stillPending++;
        continue;
      }

      if (state.state === "ISSUED" && quote.status !== "paid_unclaimed") {
        // Mint already issued these proofs and we never marked them locally,
        // but we also have no record of needing to claim. Most likely a
        // duplicate record from another device — drop it.
        removePendingMintQuote(quote.quoteId);
        continue;
      }

      let proofs: Proof[];
      try {
        proofs = await withMintRetry(
          () => wallet.mintProofsBolt11(quote.amount, quote.quoteId),
          { maxAttempts: 4, perAttemptTimeoutMs: 15000, totalTimeoutMs: 90000 }
        );
      } catch (mintError) {
        const message =
          mintError instanceof Error ? mintError.message : String(mintError);
        if (
          message.toLowerCase().includes("issued") ||
          message.toLowerCase().includes("already")
        ) {
          updatePendingMintQuote(quote.quoteId, {
            status: "failed_terminal",
            lastErrorMessage:
              "Mint reports quote already issued; proofs not recoverable client-side",
          });
          result.abandoned++;
          log.warn(
            `[mint-recovery] quote ${quote.quoteId} terminally lost: ${message}`
          );
        } else {
          updatePendingMintQuote(quote.quoteId, {
            attempts: quote.attempts + 1,
            lastAttemptAt: Date.now(),
            lastErrorMessage: message,
          });
          result.failed++;
        }
        continue;
      }

      if (proofs && proofs.length > 0) {
        try {
          await deps.onProofsClaimed(quote, proofs);
          markMintQuoteClaimed(quote.quoteId);
          result.recovered++;
        } catch (persistError) {
          const message =
            persistError instanceof Error
              ? persistError.message
              : String(persistError);
          updatePendingMintQuote(quote.quoteId, {
            attempts: quote.attempts + 1,
            lastAttemptAt: Date.now(),
            lastErrorMessage: message,
          });
          result.failed++;
          log.warn(
            `[mint-recovery] quote ${quote.quoteId} persistence failed: ${message}`
          );
        }
      } else {
        updatePendingMintQuote(quote.quoteId, {
          attempts: quote.attempts + 1,
          lastAttemptAt: Date.now(),
          lastErrorMessage: "Mint returned empty proofs",
        });
        result.failed++;
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      updatePendingMintQuote(quote.quoteId, {
        attempts: quote.attempts + 1,
        lastAttemptAt: Date.now(),
        lastErrorMessage: message,
      });
      result.failed++;
      log.warn(
        `[mint-recovery] quote ${quote.quoteId} attempt failed: ${message}`
      );
    }
  }

  return result;
}
