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
