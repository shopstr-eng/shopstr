import {
  Mint as CashuMint,
  Wallet as CashuWallet,
  type Proof,
} from "@cashu/cashu-ts";
import { recoverProofsToBuyerWallet } from "@/utils/cashu/wallet-recovery";
import { sumProofAmounts } from "@/utils/cashu/proof-amount";
import { storage, STORAGE_KEYS } from "@/utils/storage";

const STORAGE_KEY = STORAGE_KEYS.PENDING_WALLET_MELTS;
const DEFAULT_MINT_TIMEOUT_MS = 15_000;

type Nostr = Parameters<typeof recoverProofsToBuyerWallet>[0];
type Signer = Parameters<typeof recoverProofsToBuyerWallet>[1];

export type PendingWalletMelt = {
  meltQuoteId: string;
  mintUrl: string;
  invoice: string;
  /** Bound at write time so another account cannot claim these proofs. */
  ownerPubkey: string;
  status: "pending" | "unknown";
  /** Swap change kept in the spendable wallet after quarantine. */
  recoverableProofs: Proof[];
  /** Melt inputs held aside until the quote resolves. */
  quarantinedProofs: Proof[];
  errorMessage: string;
  createdAt: number;
  updatedAt: number;
};

type PendingWalletMeltInput = Omit<
  PendingWalletMelt,
  "createdAt" | "updatedAt"
>;

export function getPendingWalletMelts(): PendingWalletMelt[] {
  if (typeof window === "undefined") return [];

  try {
    const parsed = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * Record a wallet Pay melt whose Lightning outcome is still ambiguous.
 * Requires `ownerPubkey` so recovery cannot cross accounts (see
 * `.agents/memory/recovery-record-safety.md`).
 */
export function recordPendingWalletMelt(
  input: PendingWalletMeltInput
): PendingWalletMelt {
  if (!input.ownerPubkey) {
    throw new Error(
      "Refusing to record a pending wallet melt without an owner identity."
    );
  }
  const existing = getPendingWalletMelts();
  const previous = existing.find(
    (record) => record.meltQuoteId === input.meltQuoteId
  );
  const now = Date.now();
  const record: PendingWalletMelt = {
    ...input,
    createdAt: previous?.createdAt ?? now,
    updatedAt: now,
  };
  const next = [
    ...existing.filter((item) => item.meltQuoteId !== input.meltQuoteId),
    record,
  ];
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  return record;
}

export function removePendingWalletMelt(meltQuoteId: string): void {
  if (typeof window === "undefined") return;
  const remaining = getPendingWalletMelts().filter(
    (item) => item.meltQuoteId !== meltQuoteId
  );
  if (remaining.length === 0) {
    window.localStorage.removeItem(STORAGE_KEY);
  } else {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(remaining));
  }
}

export type PendingWalletMeltResolution =
  | { status: "completed"; recoveredAmount: number }
  | { status: "recovered"; recoveredAmount: number }
  | { status: "still-pending"; reason: string }
  | { status: "not-owner" }
  | { status: "unknown"; reason: string };

function withMintDeadline<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${label} timed out`)),
      timeoutMs
    );
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

function dedupeProofsBySecret(proofs: Proof[]): Proof[] {
  const seen = new Set<string>();
  return proofs.filter((proof) => {
    if (seen.has(proof.secret)) return false;
    seen.add(proof.secret);
    return true;
  });
}

async function restoreProofsVerified(
  nostr: Nostr,
  signer: Signer,
  mintUrl: string,
  proofs: Proof[]
): Promise<Proof[] | null> {
  const uniqueProofs = dedupeProofsBySecret(proofs);
  if (uniqueProofs.length === 0) return [];

  const existingSecrets = new Set(
    storage.getJson<Proof[]>(STORAGE_KEYS.TOKENS, []).map((t) => t.secret)
  );
  const toInsert = uniqueProofs.filter((p) => !existingSecrets.has(p.secret));
  if (toInsert.length > 0) {
    await recoverProofsToBuyerWallet(
      nostr,
      signer,
      mintUrl,
      toInsert,
      sumProofAmounts(toInsert)
    );
  }

  const targetSecrets = new Set(uniqueProofs.map((p) => p.secret));
  const tokens = storage.getJson<Proof[]>(STORAGE_KEYS.TOKENS, []);
  const counts = new Map<string, number>();
  for (const token of tokens) {
    if (targetSecrets.has(token.secret)) {
      counts.set(token.secret, (counts.get(token.secret) ?? 0) + 1);
    }
  }
  const verified = [...targetSecrets].every(
    (secret) => counts.get(secret) === 1
  );
  return verified ? toInsert : null;
}

/**
 * Reconcile a recorded pending/unknown wallet Lightning melt against the mint.
 * Enforces owner-pubkey isolation, mutation-time deduplication, and read-back
 * verification before clearing the recovery record.
 */
export async function resolvePendingWalletMelt(
  record: PendingWalletMelt,
  nostr: Nostr,
  signer: Signer,
  currentOwnerPubkey?: string,
  timeoutMs = DEFAULT_MINT_TIMEOUT_MS
): Promise<PendingWalletMeltResolution> {
  if (!record.ownerPubkey || record.ownerPubkey !== currentOwnerPubkey) {
    return { status: "not-owner" };
  }

  const wallet = new CashuWallet(new CashuMint(record.mintUrl));
  let quoteState: string;
  try {
    const quote = await withMintDeadline(
      (async () => {
        await wallet.loadMint();
        return wallet.checkMeltQuoteBolt11(record.meltQuoteId);
      })(),
      timeoutMs,
      "Melt quote check"
    );
    quoteState = String(quote.state);
  } catch (error) {
    return {
      status: "unknown",
      reason: `Could not reach the mint to check the payment: ${
        error instanceof Error ? error.message : String(error)
      }`,
    };
  }

  if (quoteState === "PENDING") {
    return {
      status: "still-pending",
      reason: "The mint is still processing this Lightning payment.",
    };
  }

  if (quoteState !== "PAID" && quoteState !== "UNPAID") {
    return {
      status: "unknown",
      reason: `Mint returned unexpected melt quote state: ${quoteState}`,
    };
  }

  const candidates =
    quoteState === "PAID"
      ? dedupeProofsBySecret(record.recoverableProofs)
      : dedupeProofsBySecret([
          ...record.recoverableProofs,
          ...record.quarantinedProofs,
        ]);

  const presentSecrets = new Set(
    storage.getJson<Proof[]>(STORAGE_KEYS.TOKENS, []).map((t) => t.secret)
  );
  const missing = candidates.filter((p) => !presentSecrets.has(p.secret));

  let recoveredAmount = 0;
  if (missing.length > 0) {
    let states: string[];
    try {
      const raw = await withMintDeadline(
        wallet.checkProofsStates(missing),
        timeoutMs,
        "Proof-state check"
      );
      if (!Array.isArray(raw) || raw.length !== missing.length) {
        return {
          status: "unknown",
          reason: "Mint returned a malformed proof-state response.",
        };
      }
      states = raw.map((entry) => String(entry?.state));
    } catch (error) {
      return {
        status: "unknown",
        reason: `Failed to verify proof states at the mint: ${
          error instanceof Error ? error.message : String(error)
        }`,
      };
    }

    if (states.some((s) => s === "PENDING")) {
      return {
        status: "still-pending",
        reason: "The mint still has some proofs locked as pending.",
      };
    }

    const unspent = missing.filter((_, idx) => states[idx] === "UNSPENT");
    if (unspent.length > 0) {
      const restored = await restoreProofsVerified(
        nostr,
        signer,
        record.mintUrl,
        unspent
      );
      if (!restored) {
        return {
          status: "unknown",
          reason:
            "Wallet storage write could not be verified; recovery record was kept.",
        };
      }
      recoveredAmount = sumProofAmounts(restored);
    }
  }

  try {
    removePendingWalletMelt(record.meltQuoteId);
  } catch {
    return {
      status: "unknown",
      reason:
        "Funds were reconciled, but the pending record could not be cleared.",
    };
  }

  return quoteState === "PAID"
    ? { status: "completed", recoveredAmount }
    : { status: "recovered", recoveredAmount };
}
