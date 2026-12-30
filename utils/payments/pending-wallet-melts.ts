import type { Proof } from "@cashu/cashu-ts";
import { STORAGE_KEYS } from "@/utils/storage";

const STORAGE_KEY = STORAGE_KEYS.PENDING_WALLET_MELTS;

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

export function clearPendingWalletMelt(meltQuoteId: string): void {
  if (typeof window === "undefined") return;

  const remaining = getPendingWalletMelts().filter(
    (record) => record.meltQuoteId !== meltQuoteId
  );
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(remaining));
}
