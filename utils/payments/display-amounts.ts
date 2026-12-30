// For display only. Payment code keeps using the unrounded amounts.

import { computeProductPricing } from "@/utils/cart-totals";
import { computeDiscountAmount } from "@/utils/payments/discount-amount";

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

export interface CartLineDisplayAmounts {
  productCost: number;
  savings: number;
  discountedPrice: number;
  shippingCost: number;
}

/**
 * The amounts shown for one cart line, `quantity` units of `unitPrice`.
 *
 * Sat amounts are the whole sats the cart charges (computeProductPricing), so
 * the savings are the difference between the shown prices. Other currencies
 * use the listing checkout's discount and only lose floating point noise; the
 * cart charges them in sats after conversion.
 */
export function getCartLineDisplayAmounts({
  unitPrice,
  unitShippingCost,
  quantity,
  discountPercent,
  currency,
}: {
  unitPrice: number;
  unitShippingCost: number;
  quantity: number;
  discountPercent: number;
  currency: string;
}): CartLineDisplayAmounts {
  if (isSats(currency)) {
    const charged = (percent: number) => {
      const pricing = computeProductPricing({
        id: "",
        priceSats: unitPrice,
        shippingSats: unitShippingCost,
        discountPercent: percent,
        quantity,
      });
      return pricing.status === "priced"
        ? pricing
        : { price: Math.ceil(unitPrice * quantity), shipping: 0 };
    };
    const full = charged(0);
    const discountedPrice =
      discountPercent > 0 ? charged(discountPercent).price : full.price;
    return {
      productCost: full.price,
      savings: full.price - discountedPrice,
      discountedPrice,
      shippingCost: full.shipping,
    };
  }

  const productCost = unitPrice * quantity;
  const savings = computeDiscountAmount(productCost, discountPercent);
  return {
    productCost: toDisplayAmount(productCost, currency),
    savings: toDisplayAmount(savings, currency),
    discountedPrice: toDisplayAmount(productCost - savings, currency),
    shippingCost: toDisplayAmount(unitShippingCost * quantity, currency),
  };
}
