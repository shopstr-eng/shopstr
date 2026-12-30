export const invalidShippingEstimate =
  "Enter a delivery estimate that gives a valid arrival date.";

export function shippingEta(
  value: string | number | undefined,
  unit: "days" | "minutes",
  now = Date.now()
): number | null {
  if (value === undefined || (typeof value === "string" && !value.trim()))
    return null;
  const delay = Number(value);
  if (!Number.isFinite(delay) || delay < 0) return null;
  const seconds = unit === "minutes" ? 60 : 86400;
  const eta = Math.floor(now / 1000) + Math.round(delay * seconds);
  return Number.isFinite(new Date(eta * 1000).getTime()) ? eta : null;
}
