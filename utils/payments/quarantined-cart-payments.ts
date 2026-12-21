import { isHexPubkey } from "@/utils/nostr/pubkey";
import {
  createStorageKey,
  storage,
  STORAGE_KEY_PREFIXES,
} from "@/utils/storage";

const prefix = STORAGE_KEY_PREFIXES.QUARANTINED_CART_PAYMENT;

export type QuarantinedCartPayment = {
  orderId: string;
  buyerPubkey: string;
  sellerPubkey: string;
  productId: string;
  amountSats: number;
  mintUrl: string;
  encryptedToken: string;
  createdAt: number;
};

// These records are saved before publication and may outlive a successful
// delivery. Never infer a failed payment or a wallet credit from their presence.
export function getQuarantinedCartPayments(
  buyer: string
): QuarantinedCartPayment[] {
  if (!buyer || typeof window === "undefined") return [];
  const payments: QuarantinedCartPayment[] = [];
  let keys: string[];
  try {
    keys = Object.keys(window.localStorage);
  } catch {
    return [];
  }
  for (const key of keys) {
    if (!key.startsWith(prefix)) continue;
    const orderId = key.slice(prefix.length);
    try {
      const raw = storage.getItem(createStorageKey(prefix, orderId));
      if (!raw) continue;
      const payment: QuarantinedCartPayment = JSON.parse(raw);
      if (
        !orderId ||
        payment?.orderId !== orderId ||
        payment.buyerPubkey !== buyer ||
        typeof payment.sellerPubkey !== "string" ||
        !isHexPubkey(payment.sellerPubkey) ||
        typeof payment.productId !== "string" ||
        !Number.isSafeInteger(payment.amountSats) ||
        payment.amountSats <= 0 ||
        !Number.isSafeInteger(payment.createdAt) ||
        payment.createdAt <= 0 ||
        !Number.isFinite(new Date(payment.createdAt).getTime()) ||
        typeof payment.encryptedToken !== "string" ||
        !payment.encryptedToken ||
        typeof payment.mintUrl !== "string"
      ) {
        continue;
      }
      const mint = new URL(payment.mintUrl);
      if (
        !["http:", "https:"].includes(mint.protocol) ||
        mint.username ||
        mint.password ||
        mint.search ||
        mint.hash
      ) {
        continue;
      }
      payments.push(payment);
    } catch {
      // Leave unreadable entries intact and keep their contents out of logs.
    }
  }
  return payments.sort((a, b) => b.createdAt - a.createdAt);
}
