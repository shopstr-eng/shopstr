/**
 * Mints can issue tokens in units other than sats (usd, eur, msat). The wallet
 * adds up proof amounts as sats, so it can only hold sat tokens. A missing unit
 * means sat.
 */
export const isSatUnit = (unit?: string): boolean => !unit || unit === "sat";
