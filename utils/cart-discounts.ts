export type CartDiscountsMap = Record<string, { code: string }>;

export const isCartDiscountsMap = (
  value: unknown
): value is CartDiscountsMap => {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }

  return Object.values(value).every((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      return false;
    }

    const candidate = entry as { code?: unknown };
    return typeof candidate.code === "string";
  });
};

export const DISCOUNT_PERCENTAGE_ERROR =
  "Discount must be between 0.01 and 100 with up to 2 decimal places";

/**
 * Matches the `discount_codes` database column (`DECIMAL(5,2)` with
 * `CHECK (discount_percentage > 0 AND discount_percentage <= 100)`),
 * rejecting values below 0.01 or with more than 2 decimal places.
 */
export const isValidDiscountPercentage = (value: unknown): value is number => {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < 0.01 ||
    value > 100
  ) {
    return false;
  }

  return Number(value.toFixed(2)) === value;
};
