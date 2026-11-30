import { computeProductPricing } from "@/utils/cart-totals";

// For display only. Payment code keeps using the unrounded amounts.

const isSats = (currency: string) => /^sats?$/i.test(currency);

/**
 * Sat amounts are rounded up to a whole sat when charged, so they are shown
 * that way. Other currencies only lose floating point noise.
 */
export function toDisplayAmount(amount: number, currency: string): number {
  return isSats(currency) ? Math.ceil(amount) : Number(amount.toFixed(8));
}

/** What the buyer saves, consistent with the displayed prices. */
export function toDisplaySavings(
  originalPrice: number,
  discountAmount: number,
  currency: string
): number {
  if (!isSats(currency)) return toDisplayAmount(discountAmount, currency);
  return Math.ceil(originalPrice) - Math.ceil(originalPrice - discountAmount);
}

/**
 * The saving and discounted price of a cart line. Sat lines are computed as
 * the cart charges them: the discounted unit price is rounded up, then
 * multiplied by the quantity.
 */
export function toCartDiscountDisplay(
  unitPrice: number,
  quantity: number,
  discountPercent: number,
  currency: string
): { savings: number; price: number } {
  const total = unitPrice * quantity;
  if (isSats(currency)) {
    const charged = computeProductPricing({
      id: "",
      priceSats: unitPrice,
      shippingSats: 0,
      discountPercent,
      quantity,
    });
    if (charged.status === "priced") {
      return {
        savings: Math.ceil(total) - charged.price,
        price: charged.price,
      };
    }
  }
  const discountAmount =
    Math.ceil(((total * discountPercent) / 100) * 100) / 100;
  return {
    savings: toDisplayAmount(discountAmount, currency),
    price: toDisplayAmount(total * (1 - discountPercent / 100), currency),
  };
}
