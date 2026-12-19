import {
  createStorageKey,
  storage,
  STORAGE_KEY_PREFIXES,
} from "@/utils/storage";

export interface SellerWalletMatch {
  amountSats: number;
  paymentDate: string;
}

export function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + "T00:00:00Z");
  return (
    Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
  );
}

export function parseSellerWalletMatch(
  value: unknown
): SellerWalletMatch | null {
  if (typeof value !== "object" || value === null) return null;
  const { amountSats, paymentDate } = value as Partial<SellerWalletMatch>;
  if (
    typeof amountSats !== "number" ||
    !Number.isSafeInteger(amountSats) ||
    amountSats <= 0 ||
    typeof paymentDate !== "string" ||
    !isCalendarDate(paymentDate)
  ) {
    return null;
  }
  return { amountSats, paymentDate };
}

export function sellerWalletMatchKey(sellerPubkey: string, orderId: string) {
  return createStorageKey(
    STORAGE_KEY_PREFIXES.SELLER_WALLET_MATCH,
    JSON.stringify([sellerPubkey, orderId])
  );
}

export function readSellerWalletMatch(sellerPubkey: string, orderId: string) {
  return parseSellerWalletMatch(
    storage.getJson<unknown>(sellerWalletMatchKey(sellerPubkey, orderId), null)
  );
}

export function writeSellerWalletMatch(
  sellerPubkey: string,
  orderId: string,
  match: SellerWalletMatch | null
) {
  const key = sellerWalletMatchKey(sellerPubkey, orderId);
  if (match) {
    storage.setItem(key, JSON.stringify(match));
  } else {
    storage.removeItem(key);
  }
}
