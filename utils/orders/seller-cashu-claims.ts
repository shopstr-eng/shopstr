import type { Proof } from "@cashu/cashu-ts";
import { sumProofAmounts } from "@/utils/cashu/proof-amount";
import { formatCurrentDateTimeLocalValue } from "@/utils/datetime-local";
import type { NostrMessageEvent } from "@/utils/types/types";
import { isCheckoutFeeChange } from "@/utils/orders/seller-payouts";
import {
  createStorageKey,
  storage,
  STORAGE_KEY_PREFIXES,
  STORAGE_KEYS,
} from "@/utils/storage";
import {
  parseSellerWalletMatch,
  type SellerWalletMatch,
} from "@/utils/orders/seller-wallet-matches";

// Only link claims of incoming Cashu order payments addressed to this merchant.
export function linkedSellerCashuToken(
  message: NostrMessageEvent,
  sellerPubkey?: string
) {
  if (!sellerPubkey || message.pubkey === sellerPubkey) return undefined;
  const tag = (name: string) => message.tags.find(([key]) => key === name)?.[1];
  const address = tag("a") || tag("item");
  const payment = message.tags.find(([key]) => key === "payment");
  if (
    tag("subject") !== "order-payment" ||
    isCheckoutFeeChange(message.content) ||
    tag("p") !== sellerPubkey ||
    !tag("order") ||
    !address?.startsWith("30402:" + sellerPubkey + ":") ||
    payment?.[1] !== "ecash"
  )
    return undefined;
  return payment[3] || payment[2];
}

export function sellerCashuClaimKey(sellerPubkey: string, orderId: string) {
  return createStorageKey(
    STORAGE_KEY_PREFIXES.SELLER_CASHU_CLAIM,
    JSON.stringify([sellerPubkey, orderId])
  );
}

export function readSellerCashuClaim(sellerPubkey: string, orderId: string) {
  return parseSellerWalletMatch(
    storage.getJson<unknown>(sellerCashuClaimKey(sellerPubkey, orderId), null)
  );
}

export function writeSellerCashuClaim(
  sellerPubkey: string,
  orderId: string,
  claim: SellerWalletMatch
) {
  // There is one consolidated payout row per order. Preserve the first recorded credit.
  const key = sellerCashuClaimKey(sellerPubkey, orderId);
  if (!readSellerCashuClaim(sellerPubkey, orderId))
    storage.setItem(key, JSON.stringify(claim));
}

export function buildSellerCashuClaim(
  creditedProofs: Proof[]
): SellerWalletMatch | null {
  if (creditedProofs.length === 0) return null;

  // The wallet storage helper can swallow serialization errors. Check the
  // actual persisted wallet before creating a record that claims a credit.
  const stored = storage.getJson<Proof[]>(STORAGE_KEYS.TOKENS, []);
  const commitments = new Set(stored.map((proof) => proof.C));
  const credited = new Set(creditedProofs.map((proof) => proof.C));
  if (
    credited.size !== creditedProofs.length ||
    !creditedProofs.every((proof) => commitments.has(proof.C))
  ) {
    return null;
  }
  return parseSellerWalletMatch({
    amountSats: sumProofAmounts(creditedProofs),
    paymentDate: formatCurrentDateTimeLocalValue().slice(0, 10),
  });
}
