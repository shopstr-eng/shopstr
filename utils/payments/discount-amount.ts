/**
 * The amount a percentage discount takes off `price`, rounded up to the
 * hundredth (in the buyer's favour), as charged by listing checkout.
 *
 * `price * percent` is the discount in hundredths. It is rounded to 6 decimals
 * before rounding up, because the float product can land just above a whole
 * number: 1 sat at 7% gives 7.000000000000001 hundredths, which would round up
 * to 0.08 instead of 0.07.
 */
export function computeDiscountAmount(price: number, percent: number): number {
  if (!(percent > 0)) return 0;
  const hundredths = Number((price * percent).toFixed(6));
  return Math.ceil(hundredths) / 100;
}
