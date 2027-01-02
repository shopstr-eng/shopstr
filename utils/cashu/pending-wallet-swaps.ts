import {
  OutputData,
  type Proof,
  type SerializedBlindedSignature,
  type SerializedOutputData,
  type Wallet as CashuWallet,
} from "@cashu/cashu-ts";
import { withMintRetry } from "@/utils/cashu/mint-retry-service";
import type { SerializedSwapOutputs } from "@/utils/cashu/swap-retry-service";
import { storage, STORAGE_KEYS } from "@/utils/storage";
import { storageEmitter } from "@/utils/storage-emitter";

export type PendingWalletSwapStatus = "quarantined" | "spent_unrecovered";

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
  status?: PendingWalletSwapStatus;
  spentAmount?: number;
  pendingOutputs?: SerializedSwapOutputs;
};

type RecordPendingWalletSwapInput = {
  swapId?: string;
  mintUrl: string;
  amount: number;
  ownerPubkey: string;
  quarantinedProofs: Proof[];
  errorMessage: string;
  pendingOutputs?: SerializedSwapOutputs;
};

export type ReconcileWalletSwapsResult = {
  restored: number;
  restoredSats: number;
  recoveredOutputs: number;
  recoveredOutputSats: number;
  spentUnrecovered: number;
  spentUnrecoveredSats: number;
  keptPending: number;
};

function emptyReconcileResult(): ReconcileWalletSwapsResult {
  return {
    restored: 0,
    restoredSats: 0,
    recoveredOutputs: 0,
    recoveredOutputSats: 0,
    spentUnrecovered: 0,
    spentUnrecoveredSats: 0,
    keptPending: 0,
  };
}

export function proofKey(proof: Partial<Proof>): string | undefined {
  return proof.secret || proof.C;
}

function safeProofAmount(proof: Partial<Proof>): number {
  const raw = proof.amount as unknown;
  if (
    typeof raw === "object" &&
    raw !== null &&
    "toNumber" in raw &&
    typeof (raw as { toNumber: () => number }).toNumber === "function"
  ) {
    const converted = (raw as { toNumber: () => number }).toNumber();
    return Number.isFinite(converted) ? converted : 0;
  }
  const numeric = Number(raw ?? 0);
  return Number.isFinite(numeric) ? numeric : 0;
}

function sumSafeProofAmounts(proofs: Proof[]): number {
  return proofs.reduce((sum, p) => sum + safeProofAmount(p), 0);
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

/**
 * Returns proof keys currently held by pending or unrecovered swap records for
 * `ownerPubkey` so reloads reading kind-7375 events never re-insert them into TOKENS.
 */
export function getQuarantinedSwapProofKeys(ownerPubkey?: string): Set<string> {
  if (!ownerPubkey) return new Set();
  const keys = new Set<string>();
  for (const record of getPendingWalletSwaps({ ownerPubkey })) {
    for (const proof of record.quarantinedProofs ?? []) {
      const key = proofKey(proof);
      if (key) keys.add(key);
    }
  }
  return keys;
}

/**
 * Writes using direct window.localStorage.setItem so QuotaExceededError still
 * throws instead of being swallowed, then notifies same-tab subscribers.
 */
function writePendingWalletSwaps(records: PendingWalletSwap[]): void {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(
    STORAGE_KEYS.PENDING_WALLET_SWAPS,
    JSON.stringify(records)
  );
  storageEmitter.emit(STORAGE_KEYS.PENDING_WALLET_SWAPS);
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
    amount: Number(input.amount ?? 0),
    ownerPubkey: input.ownerPubkey,
    quarantinedProofs: input.quarantinedProofs,
    errorMessage: input.errorMessage,
    pendingOutputs: input.pendingOutputs ?? previous?.pendingOutputs,
    status: "quarantined",
    createdAt: previous?.createdAt ?? now,
    updatedAt: now,
  };
  writePendingWalletSwaps([
    ...existing.filter((item) => item.swapId !== swapId),
    record,
  ]);
  return record;
}

export function dismissPendingWalletSwap(
  swapId: string,
  ownerPubkey: string
): boolean {
  if (typeof window === "undefined" || !ownerPubkey) return false;
  const existing = getPendingWalletSwaps();
  const target = existing.find(
    (record) => record.swapId === swapId && record.ownerPubkey === ownerPubkey
  );
  if (!target) return false;
  writePendingWalletSwaps(
    existing.filter((record) => record.swapId !== swapId)
  );
  return true;
}

function updatePendingWalletSwapRecord(updated: PendingWalletSwap): void {
  const existing = getPendingWalletSwaps();
  const next = existing.map((record) =>
    record.swapId === updated.swapId ? updated : record
  );
  writePendingWalletSwaps(next);
}

function clearPendingWalletSwap(swapId: string): void {
  const remaining = getPendingWalletSwaps().filter(
    (record) => record.swapId !== swapId
  );
  writePendingWalletSwaps(remaining);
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

type OutputRecoveryOutcome =
  | {
      status: "recovered";
      proofs: Proof[];
      remainingPendingOutputs: SerializedOutputData[];
    }
  | { status: "retry" }
  | { status: "unrecoverable" };

async function recoverOutputsFromMint(
  wallet: CashuWallet,
  pendingOutputs?: SerializedSwapOutputs
): Promise<OutputRecoveryOutcome> {
  if (!pendingOutputs) return { status: "unrecoverable" };
  const allSerialized = [
    ...(pendingOutputs.keepOutputs ?? []),
    ...(pendingOutputs.sendOutputs ?? []),
  ];
  if (
    allSerialized.length === 0 ||
    typeof (wallet as { mint?: { restore?: unknown } }).mint?.restore !==
      "function" ||
    typeof (wallet as { getKeyset?: unknown }).getKeyset !== "function"
  ) {
    return { status: "unrecoverable" };
  }

  let keyset: ReturnType<CashuWallet["getKeyset"]>;
  try {
    keyset = wallet.getKeyset(pendingOutputs.keysetId);
  } catch {
    return { status: "unrecoverable" };
  }
  if (!keyset) return { status: "unrecoverable" };

  const deserialized: Array<{
    od: OutputData;
    serialized: SerializedOutputData;
  }> = [];
  for (const s of allSerialized) {
    try {
      const od = OutputData.deserialize(s);
      if (od?.blindedMessage?.B_) {
        deserialized.push({ od, serialized: s });
      }
    } catch {
      // Ignore malformed serialized OutputData (e.g., CTSError)
    }
  }
  if (deserialized.length === 0) return { status: "unrecoverable" };

  let restoreResp: {
    outputs?: Array<{ B_?: string }>;
    signatures?: SerializedBlindedSignature[];
  };
  try {
    restoreResp = await withMintRetry(
      () =>
        wallet.mint.restore({
          outputs: deserialized.map((entry) => entry.od.blindedMessage),
        }),
      { maxAttempts: 3, perAttemptTimeoutMs: 10000, totalTimeoutMs: 25000 }
    );
  } catch {
    // Transient network error calling mint restore; keep quarantined to retry later.
    return { status: "retry" };
  }

  const sigByB_ = new Map<string, SerializedBlindedSignature>();
  const respOutputs = Array.isArray(restoreResp?.outputs)
    ? restoreResp.outputs
    : [];
  const respSigs = Array.isArray(restoreResp?.signatures)
    ? restoreResp.signatures
    : [];
  for (let i = 0; i < respOutputs.length && i < respSigs.length; i++) {
    const b_ = respOutputs[i]?.B_;
    const sig = respSigs[i];
    if (b_ && sig) {
      sigByB_.set(b_, sig);
    }
  }

  const reconstructed: Array<{
    proof: Proof;
    serialized: SerializedOutputData;
  }> = [];
  for (const entry of deserialized) {
    const sig = sigByB_.get(entry.od.blindedMessage.B_);
    if (!sig) continue;
    try {
      const proof = entry.od.toProof(sig, keyset);
      reconstructed.push({ proof, serialized: entry.serialized });
    } catch {
      // Ignore signature/keyset conversion failures for an individual output
    }
  }

  if (reconstructed.length === 0) {
    return { status: "unrecoverable" };
  }

  let outputStates: Array<{ state?: string }>;
  try {
    outputStates = await withMintRetry(
      () => wallet.checkProofsStates(reconstructed.map((r) => r.proof)),
      { maxAttempts: 3, perAttemptTimeoutMs: 10000, totalTimeoutMs: 25000 }
    );
  } catch {
    // Follow-up state check failed transiently: keep quarantined so outputs are not hidden permanently.
    return { status: "retry" };
  }

  if (
    !Array.isArray(outputStates) ||
    outputStates.length !== reconstructed.length
  ) {
    return { status: "retry" };
  }

  const unspentOutputs: Proof[] = [];
  const remainingPendingOutputs: SerializedOutputData[] = [];
  for (let i = 0; i < reconstructed.length; i++) {
    const state = outputStates[i]?.state;
    if (state === "UNSPENT") {
      unspentOutputs.push(reconstructed[i]!.proof);
    } else if (state !== "SPENT") {
      remainingPendingOutputs.push(reconstructed[i]!.serialized);
    }
  }

  if (unspentOutputs.length === 0 && remainingPendingOutputs.length > 0) {
    return { status: "retry" };
  }

  if (unspentOutputs.length === 0) {
    return { status: "unrecoverable" };
  }

  return {
    status: "recovered",
    proofs: unspentOutputs,
    remainingPendingOutputs,
  };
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
    return Promise.resolve(emptyReconcileResult());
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
  const result = emptyReconcileResult();

  for (const record of matching) {
    if (!record.ownerPubkey || record.ownerPubkey !== ownerPubkey) continue;
    if (record.status === "spent_unrecovered") continue;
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
        result.keptPending++;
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
      const pendingProofs: Proof[] = [];
      const spentProofs: Proof[] = [];
      for (let i = 0; i < record.quarantinedProofs.length; i++) {
        const state = states[i]?.state;
        const proof = record.quarantinedProofs[i]!;
        if (state === "UNSPENT") {
          unspentProofs.push(proof);
        } else if (state === "SPENT") {
          spentProofs.push(proof);
        } else {
          pendingProofs.push(proof);
        }
      }

      // Restore UNSPENT proofs immediately even if sibling proofs are PENDING or SPENT.
      let unspentVerified = true;
      if (unspentProofs.length > 0) {
        unspentVerified = restoreAndVerifyProofs(unspentProofs);
        if (unspentVerified) {
          result.restored += unspentProofs.length;
          result.restoredSats += sumSafeProofAmounts(unspentProofs);
        }
      }

      const remainingPending = unspentVerified
        ? pendingProofs
        : [...unspentProofs, ...pendingProofs];

      if (remainingPending.length > 0) {
        const remainingProofs = [...remainingPending, ...spentProofs];
        if (
          remainingProofs.length !== record.quarantinedProofs.length &&
          remainingProofs.length > 0
        ) {
          updatePendingWalletSwapRecord({
            ...record,
            status: "quarantined",
            quarantinedProofs: remainingProofs,
            updatedAt: Date.now(),
          });
        }
        result.keptPending++;
        continue;
      }

      if (spentProofs.length === 0) {
        clearPendingWalletSwap(record.swapId);
        continue;
      }

      // All remaining proofs are SPENT. Attempt NUT-09 output recovery before flagging spent_unrecovered.
      const narrowedRecord: PendingWalletSwap =
        spentProofs.length !== record.quarantinedProofs.length
          ? {
              ...record,
              status: "quarantined",
              quarantinedProofs: spentProofs,
              updatedAt: Date.now(),
            }
          : record;

      const outputOutcome = await recoverOutputsFromMint(
        wallet,
        narrowedRecord.pendingOutputs
      );

      if (outputOutcome.status === "retry") {
        if (narrowedRecord !== record) {
          updatePendingWalletSwapRecord(narrowedRecord);
        }
        result.keptPending++;
        continue;
      }

      if (outputOutcome.status === "recovered") {
        const outputsVerified = restoreAndVerifyProofs(outputOutcome.proofs);
        if (!outputsVerified) {
          if (narrowedRecord !== record) {
            updatePendingWalletSwapRecord(narrowedRecord);
          }
          result.keptPending++;
          continue;
        }
        result.recoveredOutputs += outputOutcome.proofs.length;
        result.recoveredOutputSats += sumSafeProofAmounts(outputOutcome.proofs);

        if (outputOutcome.remainingPendingOutputs.length > 0) {
          updatePendingWalletSwapRecord({
            ...narrowedRecord,
            status: "quarantined",
            pendingOutputs: {
              keysetId: narrowedRecord.pendingOutputs!.keysetId,
              keepOutputs: outputOutcome.remainingPendingOutputs,
              sendOutputs: [],
            },
            updatedAt: Date.now(),
          });
          result.keptPending++;
        } else {
          clearPendingWalletSwap(record.swapId);
        }
        continue;
      }

      // Mint marked inputs SPENT and no recoverable outputs exist: keep record visible with spentAmount.
      const spentSats =
        sumSafeProofAmounts(spentProofs) + Number(record.spentAmount ?? 0);
      updatePendingWalletSwapRecord({
        ...narrowedRecord,
        status: "spent_unrecovered",
        spentAmount: spentSats,
        pendingOutputs: undefined,
        updatedAt: Date.now(),
      });
      result.spentUnrecovered++;
      result.spentUnrecoveredSats += spentSats;
    } catch {
      result.keptPending++;
    }
  }

  return result;
}
