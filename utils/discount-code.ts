/**
 * Discount codes are stored and matched in upper case. The seller form and
 * the buyer inputs already upper-case what is typed, but codes created or
 * redeemed through the API and MCP arrive as given, so `summer20` would
 * never match `SUMMER20`. Surrounding whitespace is trimmed too.
 */
export function normalizeDiscountCode(code: string): string {
  return code.trim().toUpperCase();
}
