import { Proof, Wallet as CashuWallet } from "@cashu/cashu-ts";
import { Proof } from "@cashu/cashu-ts";
import { sumProofAmounts } from "@/utils/cashu/proof-amount";
import { publishProofEvent } from "@/utils/nostr/nostr-helper-functions";
import { storage, STORAGE_KEYS } from "@/utils/storage";
import { TRANSACTION_TYPES } from "@/utils/types/types";
import { withMintRetry } from "./mint-retry-service";

type Nostr = Parameters<typeof publishProofEvent>[0];
type Signer = Parameters<typeof publishProofEvent>[1];

function proofKey(proof: Partial<Proof>): string | undefined {
  return proof.secret || proof.C;
}

/**
 * Persist freshly-minted proofs into the buyer's local wallet when the
 * downstream seller-DM hand-off fails. Mirrors the wallet-top-up bookkeeping
 * done by the mint-button claim path: localStorage `tokens`, history entry,
 * and a kind-7375 wallet event so other devices can sync.
 *
 * Idempotency: incoming proofs are deduplicated by secret/C against the
 * current local wallet before writing, so repeated calls never double-count
 * proofs or history entries.
 */
export async function recoverProofsToBuyerWallet(
  nostr: Nostr,
  signer: Signer,
  mintUrl: string,
  proofs: Proof[],
  amount: number
): Promise<void> {
  if (typeof window === "undefined") return;
  if (!proofs || proofs.length === 0) return;

  const tokens = storage.getJson<Proof[]>(STORAGE_KEYS.TOKENS, []);
  const seenKeys = new Set(
    tokens
      .map((proof) => proofKey(proof))
      .filter((key): key is string => Boolean(key))
  );
  const newProofs = proofs.filter((proof) => {
    const key = proofKey(proof);
    if (!key) return true;
    if (seenKeys.has(key)) return false;
    seenKeys.add(key);
    return true;
  });
  if (newProofs.length === 0) return;

  const recoveredAmount =
    newProofs.length === proofs.length ? amount : sumProofAmounts(newProofs);
  const history = storage.getJson<any[]>(STORAGE_KEYS.HISTORY, []);

  const proofArray = [...tokens, ...newProofs];
  storage.setJson(STORAGE_KEYS.TOKENS, proofArray);
  storage.setJson(STORAGE_KEYS.HISTORY, [
    {
      type: TRANSACTION_TYPES.MINT,
      amount: recoveredAmount,
      date: Math.floor(Date.now() / 1000),
    },
    ...history,
  ]);

  // Best-effort wallet event publish; localStorage is the source of truth and
  // sendGiftWrappedMessageEvent / publishProofEvent already cache to DB first
  // so durability does not depend on relay reachability here.
  try {
    await publishProofEvent(
      nostr,
      signer,
      mintUrl,
      newProofs,
      "in",
      recoveredAmount.toString()
    );
  } catch (err) {
    console.warn(
      "[wallet-recovery] proof event publish failed; tokens are safe in localStorage:",
      err
    );
  }
}

/**
 * Race a promise against a deadline. On timeout the returned promise rejects
 * with an Error tagged `__timeout = true` and aborts the supplied
 * `AbortSignal` so cooperative callers (`safeSwap`, `withMintRetry`,
 * multi-step hand-offs) stop retrying or advancing once the deadline passes.
 */
export interface TimeoutError extends Error {
  __timeout: true;
}

export function isTimeoutError(err: unknown): err is TimeoutError {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { __timeout?: unknown }).__timeout === true
  );
}

export async function withDeadline<T>(
  work: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  label = "operation"
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      const err = new Error(
        `${label} timed out after ${timeoutMs}ms`
      ) as TimeoutError;
      err.__timeout = true;
      reject(err);
    }, timeoutMs);
  });
  try {
    return await Promise.race([work(controller.signal), timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Deduplicate candidate proofs by secret and filter them to only proofs
 * confirmed `UNSPENT` by the mint via `checkProofsStates`. Prevents crediting
 * already-spent proofs when a downstream step fails after an earlier swap.
 */
export async function filterUnspentProofs(
  wallet: CashuWallet,
  candidateProofs: Proof[],
  fallbackOnCheckFailure = false
): Promise<Proof[]> {
  if (!candidateProofs || candidateProofs.length === 0) return [];
  const seen = new Set<string>();
  const uniqueProofs: Proof[] = [];
  for (const proof of candidateProofs) {
    if (!seen.has(proof.secret)) {
      seen.add(proof.secret);
      uniqueProofs.push(proof);
    }
  }
  try {
    const states = await withMintRetry(
      () => wallet.checkProofsStates(uniqueProofs),
      {
        maxAttempts: 3,
        perAttemptTimeoutMs: 10000,
        totalTimeoutMs: 25000,
      }
    );
    if (!Array.isArray(states) || states.length !== uniqueProofs.length) {
      return fallbackOnCheckFailure ? uniqueProofs : [];
    }
    return uniqueProofs.filter((_, idx) => states[idx]?.state === "UNSPENT");
  } catch (err) {
    console.warn(
      "[wallet-recovery] checkProofsStates failed during recovery:",
      err
    );
    return fallbackOnCheckFailure ? uniqueProofs : [];
  }
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const err = new Error("Operation aborted due to deadline timeout");
    err.name = "AbortError";
    throw err;
  }
}

export interface CheckoutProofTracker {
  recordSellerSwap: (keep: Proof[], send: Proof[]) => void;
  recordDonationSwap: (keep: Proof[], send: Proof[]) => void;
  markSellerHandedOff: () => void;
  markDonationHandedOff: () => void;
  markUnknownSwap: () => void;
  getCandidateRecoverableProofs: () => Proof[];
  getSellersPaidCount: () => number;
  hadUnknownSwap: () => boolean;
  hasSwapped: () => boolean;
  clear: () => void;
}

/**
 * Tracks live unspent proofs (`keep` and unsent `send` outputs) across
 * multi-step checkout swaps and persists a durable checkpoint in localStorage
 * after every swap so a subsequent failure never falls back to already-spent
 * input proofs.
 */
export function createCheckoutProofTracker(
  initialProofs: Proof[],
  checkpointKey?: string
): CheckoutProofTracker {
  let workingProofs: Proof[] = [...initialProofs];
  let pendingSellerProofs: Proof[] = [];
  let pendingDonationProofs: Proof[] = [];
  let sellersPaid = 0;
  let unknownSwap = false;
  let swapped = false;

  const persist = () => {
    if (!checkpointKey || typeof window === "undefined") return;
    try {
      window.localStorage.setItem(
        checkpointKey,
        JSON.stringify({
          workingProofs,
          pendingSellerProofs,
          pendingDonationProofs,
          sellersPaid,
          unknownSwap,
          updatedAt: Date.now(),
        })
      );
    } catch {
      // Best-effort checkpoint; in-memory state still tracks live proofs.
    }
  };

  persist();

  return {
    recordSellerSwap(keep: Proof[], send: Proof[]) {
      swapped = true;
      workingProofs = [...keep];
      pendingSellerProofs = [...send];
      persist();
    },
    recordDonationSwap(keep: Proof[], send: Proof[]) {
      swapped = true;
      workingProofs = [...keep];
      pendingDonationProofs = [...send];
      persist();
    },
    markSellerHandedOff() {
      pendingSellerProofs = [];
      sellersPaid += 1;
      persist();
    },
    markDonationHandedOff() {
      pendingDonationProofs = [];
      persist();
    },
    markUnknownSwap() {
      unknownSwap = true;
      persist();
    },
    getCandidateRecoverableProofs() {
      return [
        ...workingProofs,
        ...pendingSellerProofs,
        ...pendingDonationProofs,
      ];
    },
    getSellersPaidCount() {
      return sellersPaid;
    },
    hadUnknownSwap() {
      return unknownSwap;
    },
    hasSwapped() {
      return swapped;
    },
    clear() {
      if (!checkpointKey || typeof window === "undefined") return;
      try {
        window.localStorage.removeItem(checkpointKey);
      } catch {
        // Ignore storage cleanup errors
      }
    },
  };
}
