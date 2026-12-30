import type { Proof, Wallet as CashuWallet } from "@cashu/cashu-ts";
import { withMintRetry } from "@/utils/cashu/mint-retry-service";
import { storage, STORAGE_KEYS } from "@/utils/storage";

export type PendingWalletSwap = {
  swapId: string;
  mintUrl: string;
  amount: number;
  /** Bound at write time so another account cannot claim or clear these proofs. */
  ownerPubkey: string;
  quarantinedProofs: Proof[];
  errorMessage: string;
  createdAt: number;
  updatedAt: number;
};

type RecordPendingWalletSwapInput = {
  swapId?: string;
  mintUrl: string;
  amount: number;
  ownerPubkey: string;
  quarantinedProofs: Proof[];
  errorMessage: string;
};

export type ReconcileWalletSwapsResult = {
  restored: number;
  clearedSpent: number;
  keptPending: number;
};

export function proofKey(proof: Partial<Proof>): string | undefined {
  return proof.secret || proof.C;
}

export function dedupeProofs(proofs: Proof[]): Proof[] {
  const seen = new Set<string>();
  return proofs.filter((proof) => {
    const key = proofKey(proof);
    if (!key) return true;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function deriveSwapId(mintUrl: string, proofs: Proof[]): string {
  const keys = proofs
    .map((p) => proofKey(p) ?? "")
    .filter(Boolean)
    .sort();
  return `swap:${mintUrl}:${keys.join(",")}`;
}

export function getPendingWalletSwaps(filter?: {
  ownerPubkey?: string;
  mintUrl?: string;
}): PendingWalletSwap[] {
  if (typeof window === "undefined") return [];
  try {
    const parsed = JSON.parse(
      window.localStorage.getItem(STORAGE_KEYS.PENDING_WALLET_SWAPS) ?? "[]"
    );
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is PendingWalletSwap => {
      if (!item || typeof item !== "object") return false;
      if (filter?.ownerPubkey && item.ownerPubkey !== filter.ownerPubkey) {
        return false;
      }
      if (filter?.mintUrl && item.mintUrl !== filter.mintUrl) {
        return false;
      }
      return true;
    });
  } catch {
    return [];
  }
}

export function recordPendingWalletSwap(
  input: RecordPendingWalletSwapInput
): PendingWalletSwap {
  if (typeof window === "undefined") {
    throw new Error("Cannot persist pending wallet swap outside browser");
  }
  if (!input.ownerPubkey) {
    throw new Error(
      "Refusing to record a pending wallet swap without an owner identity."
    );
  }
  if (
    !Array.isArray(input.quarantinedProofs) ||
    input.quarantinedProofs.length === 0
  ) {
    throw new Error("Refusing to record an empty pending wallet swap.");
  }
  if (input.quarantinedProofs.some((p) => !proofKey(p))) {
    throw new Error(
      "Refusing to record quarantined proofs without a secret or commitment."
    );
  }
  const existing = getPendingWalletSwaps();
  const swapId =
    input.swapId ?? deriveSwapId(input.mintUrl, input.quarantinedProofs);
  const previous = existing.find((record) => record.swapId === swapId);
  const now = Date.now();
  const record: PendingWalletSwap = {
    swapId,
    mintUrl: input.mintUrl,
    amount: input.amount,
    ownerPubkey: input.ownerPubkey,
    quarantinedProofs: input.quarantinedProofs,
    errorMessage: input.errorMessage,
    createdAt: previous?.createdAt ?? now,
    updatedAt: now,
  };
  const next = [...existing.filter((item) => item.swapId !== swapId), record];
  window.localStorage.setItem(
    STORAGE_KEYS.PENDING_WALLET_SWAPS,
    JSON.stringify(next)
  );
  return record;
}

function clearPendingWalletSwap(swapId: string): void {
  if (typeof window === "undefined") return;
  const remaining = getPendingWalletSwaps().filter(
    (record) => record.swapId !== swapId
  );
  window.localStorage.setItem(
    STORAGE_KEYS.PENDING_WALLET_SWAPS,
    JSON.stringify(remaining)
  );
}

function countTargetKeys(
  tokens: Proof[],
  targetKeys: Set<string>
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const token of tokens) {
    const key = proofKey(token);
    if (key && targetKeys.has(key)) {
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  return counts;
}

/**
 * Restore UNSPENT proofs with fresh-read dedupe, duplicate healing, and
 * read-back verification (exactly one copy per restored key) before clearing.
 */
function restoreAndVerifyProofs(proofsToRestore: Proof[]): boolean {
  const targetKeys = new Set(
    proofsToRestore
      .map((p) => proofKey(p))
      .filter((k): k is string => Boolean(k))
  );
  if (targetKeys.size === 0) return false;

  const currentTokens = storage.getJson<Proof[]>(STORAGE_KEYS.TOKENS, []);
  const existingKeys = new Set(
    currentTokens.map((p) => proofKey(p)).filter((k): k is string => Boolean(k))
  );
  const toInsert = proofsToRestore.filter((p) => {
    const key = proofKey(p);
    return key ? !existingKeys.has(key) : true;
  });

  if (toInsert.length > 0) {
    storage.setJson(
      STORAGE_KEYS.TOKENS,
      dedupeProofs([...currentTokens, ...toInsert])
    );
  }

  let readBack = storage.getJson<Proof[]>(STORAGE_KEYS.TOKENS, []);
  let counts = countTargetKeys(readBack, targetKeys);

  // Heal pre-existing or concurrent duplicates on target keys even if toInsert was empty.
  if ([...counts.values()].some((count) => count > 1)) {
    storage.setJson(STORAGE_KEYS.TOKENS, dedupeProofs(readBack));
    readBack = storage.getJson<Proof[]>(STORAGE_KEYS.TOKENS, []);
    counts = countTargetKeys(readBack, targetKeys);
  }

  return [...targetKeys].every((key) => counts.get(key) === 1);
}

const inFlightReconciliations = new Map<
  string,
  Promise<ReconcileWalletSwapsResult>
>();

/**
 * Reconcile quarantined swap inputs for `(ownerPubkey, mintUrl)`. Concurrent
 * callers share a single in-flight pass per `(ownerPubkey, mintUrl)` so an
 * opening modal check cannot race with a subsequent Send submission.
 */
export function reconcilePendingWalletSwaps(params: {
  ownerPubkey: string;
  mintUrl: string;
  wallet: CashuWallet;
}): Promise<ReconcileWalletSwapsResult> {
  const { ownerPubkey, mintUrl } = params;
  if (!ownerPubkey) {
    return Promise.resolve({ restored: 0, clearedSpent: 0, keptPending: 0 });
  }

  const key = `${ownerPubkey}:${mintUrl}`;
  const existing = inFlightReconciliations.get(key);
  if (existing) {
    return existing;
  }

  const run = runReconcilePendingWalletSwaps(params).finally(() => {
    if (inFlightReconciliations.get(key) === run) {
      inFlightReconciliations.delete(key);
    }
  });
  inFlightReconciliations.set(key, run);
  return run;
}

async function runReconcilePendingWalletSwaps(params: {
  ownerPubkey: string;
  mintUrl: string;
  wallet: CashuWallet;
}): Promise<ReconcileWalletSwapsResult> {
  const { ownerPubkey, mintUrl, wallet } = params;
  const matching = getPendingWalletSwaps({ ownerPubkey, mintUrl });
  let restored = 0;
  let clearedSpent = 0;
  let keptPending = 0;

  for (const record of matching) {
    if (!record.ownerPubkey || record.ownerPubkey !== ownerPubkey) continue;
    if (record.quarantinedProofs.length === 0) {
      clearPendingWalletSwap(record.swapId);
      continue;
    }

    try {
      const states = await withMintRetry(
        () => wallet.checkProofsStates(record.quarantinedProofs),
        { maxAttempts: 3, perAttemptTimeoutMs: 10000, totalTimeoutMs: 25000 }
      );
      if (
        !Array.isArray(states) ||
        states.length !== record.quarantinedProofs.length
      ) {
        keptPending++;
        continue;
      }

      // Confirm the record was not already cleared while awaiting the mint.
      const stillPresent = getPendingWalletSwaps({
        ownerPubkey,
        mintUrl,
      }).some((item) => item.swapId === record.swapId);
      if (!stillPresent) {
        continue;
      }

      const unspentProofs: Proof[] = [];
      let hasPending = false;
      for (let i = 0; i < record.quarantinedProofs.length; i++) {
        const state = states[i]?.state;
        if (state === "UNSPENT") {
          unspentProofs.push(record.quarantinedProofs[i]!);
        } else if (state === "PENDING") {
          hasPending = true;
        }
      }

      if (hasPending) {
        keptPending++;
        continue;
      }

      if (unspentProofs.length > 0) {
        const verified = restoreAndVerifyProofs(unspentProofs);
        if (verified) {
          clearPendingWalletSwap(record.swapId);
          restored += unspentProofs.length;
        } else {
          keptPending++;
        }
      } else {
        clearPendingWalletSwap(record.swapId);
        clearedSpent++;
      }
    } catch {
      keptPending++;
    }
  }

  return { restored, clearedSpent, keptPending };
}
