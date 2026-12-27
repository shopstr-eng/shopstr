import { Proof } from "@cashu/cashu-ts";
import { sumProofAmounts } from "@/utils/cashu/proof-amount";
import { publishProofEvent } from "@/utils/nostr/nostr-helper-functions";
import { storage, STORAGE_KEYS } from "@/utils/storage";
import { TRANSACTION_TYPES } from "@/utils/types/types";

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
 * with a Error tagged `__timeout = true`, which callers can branch on to
 * distinguish a genuine throw from an unbounded hang.
 *
 * The original work is NOT cancelled (JS has no general cancellation) — but
 * the caller's UI is unblocked and any in-flight proofs have already been
 * captured by the caller before the race begins.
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
  work: () => Promise<T>,
  timeoutMs: number,
  label = "operation"
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(
        `${label} timed out after ${timeoutMs}ms`
      ) as TimeoutError;
      err.__timeout = true;
      reject(err);
    }, timeoutMs);
  });
  try {
    return await Promise.race([work(), timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
