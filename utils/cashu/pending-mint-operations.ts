import { Wallet as CashuWallet, Proof } from "@cashu/cashu-ts";
import { withMintRetry } from "./mint-retry-service";
import type { MintRetryOptions } from "./mint-retry-service";
import { claimMintQuote, MintQuoteIssuedError } from "./claim-mint-quote";
import { withLock } from "./with-lock";
import { storage, STORAGE_KEYS } from "@/utils/storage";

export type PendingMintQuoteStatus =
  "awaiting_payment" | "paid_unclaimed" | "claimed" | "failed_terminal";

/** Seed counters (NUT-13) that outputs for a mint quote were made from. */
export interface MintQuoteOutputs {
  seedId: string;
  keysetId: string;
  start: number;
  count: number;
}

export interface PendingMintQuote {
  quoteId: string;
  mintUrl: string;
  amount: number;
  invoice: string;
  ownerPubkey?: string;
  createdAt: number;
  lastAttemptAt?: number;
  attempts: number;
  status: PendingMintQuoteStatus;
  lastErrorMessage?: string;
  /** Every set of outputs that was sent for this quote, oldest first. */
  outputs?: MintQuoteOutputs[];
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
  const now = Date.now();
  const existingOwner =
    existingIdx >= 0 ? quotes[existingIdx]!.ownerPubkey : undefined;
  const ownerPubkey = existingOwner ?? input.ownerPubkey;
  const next: PendingMintQuote = {
    quoteId: input.quoteId,
    mintUrl: input.mintUrl,
    amount: input.amount,
    invoice: input.invoice,
    ...(ownerPubkey ? { ownerPubkey } : {}),
    createdAt: existingIdx >= 0 ? quotes[existingIdx]!.createdAt : now,
    attempts: existingIdx >= 0 ? quotes[existingIdx]!.attempts : 0,
    status: input.status ?? "awaiting_payment",
  };
  if (existingIdx >= 0) {
    quotes[existingIdx] = { ...quotes[existingIdx]!, ...next };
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
}): PendingMintQuote[] {
  let quotes = readAll();
  if (filter?.status) quotes = quotes.filter((q) => q.status === filter.status);
  if (filter?.mintUrl)
    quotes = quotes.filter((q) => q.mintUrl === filter.mintUrl);
  return quotes;
}

export function isPendingMintQuoteVisibleTo(
  quote: PendingMintQuote,
  ownerPubkey?: string
): boolean {
  if (!quote.ownerPubkey) return true;
  return Boolean(ownerPubkey && quote.ownerPubkey === ownerPubkey);
}

/**
 * Claim a paid quote, hand the proofs to `persist` and drop the record.
 * The button and the recovery on page load can both get here for the same quote,
 * so only one of them runs at a time and the other finds it already claimed.
 *
 * `persist` should call markMintQuoteClaimed as soon as the proofs are saved.
 * If the record outlives that, a later restore could bring back proofs that
 * were sent to someone in the meantime.
 */
export function claimPendingMintQuote({
  wallet,
  quoteId,
  amount,
  cashuPrivkey,
  retry,
  persist,
}: {
  wallet: CashuWallet;
  quoteId: string;
  amount: number;
  cashuPrivkey?: string;
  retry: MintRetryOptions;
  persist: (proofs: Proof[]) => Promise<void>;
}): Promise<void> {
  return withLock(`shopstr.mintQuote.${quoteId}`, async () => {
    if (!readAll().some((quote) => quote.quoteId === quoteId)) {
      const { state } = await withMintRetry(
        () => wallet.checkMintQuoteBolt11(quoteId),
        { maxAttempts: 3, perAttemptTimeoutMs: 10000, totalTimeoutMs: 25000 }
      );
      if (state === "ISSUED") return;
    }
    // Saved before the claim: once it is issued, only this tells the next
    // visit that there is something to restore.
    markMintQuotePaid(quoteId);
    const proofs = await claimMintQuote(
      wallet,
      quoteId,
      amount,
      cashuPrivkey,
      retry
    );
    if (proofs.length === 0) throw new Error("Mint returned empty proofs");
    await persist(proofs);
    markMintQuoteClaimed(quoteId);
  });
}

export interface RecoveryDeps {
  /**
   * Optional signed-in pubkey. When provided, quotes bound to a different
   * ownerPubkey are skipped so recovery cannot cross accounts.
   */
  ownerPubkey?: string;
  /**
   * Build a `loadMint`-ready CashuWallet bound to the given mint URL.
   * Caller is responsible for the v3+ `await wallet.loadMint()` call.
   */
  buildWallet: (mintUrl: string) => Promise<CashuWallet>;
  /** Cashu wallet key the seed comes from. Without it secrets are random. */
  cashuPrivkey?: string;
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

const recoveryListeners = new Set<() => void>();

/** Ask MintRecoveryBoot, which is always mounted, for another pass. */
export function requestMintRecovery(): void {
  recoveryListeners.forEach((listener) => listener());
}

export function onMintRecoveryRequest(listener: () => void): () => void {
  recoveryListeners.add(listener);
  return () => {
    recoveryListeners.delete(listener);
  };
}

let inFlightRecovery: Promise<RecoveryResult> | null = null;
let inFlightOwnerPubkey: string | undefined;

/**
 * Walk every pending mint quote in localStorage and attempt to advance it to
 * a terminal state (claimed, abandoned, or still-pending-but-unpaid).
 *
 * Safe to invoke on every app boot; uses the mint as the source of truth.
 * Concurrent calls for the same owner share the in-flight pass so quotes are
 * never claimed twice in parallel; calls for a different account wait for the
 * active pass to settle so switching accounts never skips the new owner's quotes.
 */
export function recoverPendingMintQuotes(
  deps: RecoveryDeps
): Promise<RecoveryResult> {
  if (inFlightRecovery) {
    if (deps.ownerPubkey !== inFlightOwnerPubkey) {
      return inFlightRecovery
        .catch(() => undefined)
        .then(() => recoverPendingMintQuotes(deps));
    }
    return inFlightRecovery;
  }

  inFlightOwnerPubkey = deps.ownerPubkey;
  const run = runRecoverPendingMintQuotes(deps).finally(() => {
    if (inFlightRecovery === run) {
      inFlightRecovery = null;
      inFlightOwnerPubkey = undefined;
    }
  });
  inFlightRecovery = run;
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
  const all = getPendingMintQuotes().filter((quote) =>
    isPendingMintQuoteVisibleTo(quote, deps.ownerPubkey)
  );
  result.total = all.length;
  if (all.length === 0) return result;

  for (const quote of all) {
    if (quote.status === "claimed" || quote.status === "failed_terminal") {
      continue;
    }
    // Saved outputs can be restored at any age, so those are never given up.
    if (
      Date.now() - quote.createdAt > PAID_UNCLAIMED_MAX_AGE_MS &&
      !quote.outputs?.length
    ) {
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

      if (
        state.state === "ISSUED" &&
        quote.status !== "paid_unclaimed" &&
        !quote.outputs?.length
      ) {
        // Mint already issued these proofs and we never marked them locally,
        // but we also have no record of needing to claim. Most likely a
        // duplicate record from another device — drop it.
        removePendingMintQuote(quote.quoteId);
        continue;
      }

      try {
        await claimPendingMintQuote({
          wallet,
          quoteId: quote.quoteId,
          amount: quote.amount,
          cashuPrivkey: deps.cashuPrivkey,
          retry: {
            maxAttempts: 4,
            perAttemptTimeoutMs: 15000,
            totalTimeoutMs: 90000,
          },
          persist: (proofs) => deps.onProofsClaimed(quote, proofs),
        });
        result.recovered++;
      } catch (mintError) {
        const message =
          mintError instanceof Error ? mintError.message : String(mintError);
        if (mintError instanceof MintQuoteIssuedError) {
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
