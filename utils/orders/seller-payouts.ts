import type { StoredHodlOrder } from "@/utils/db/hodl-order-store";

export function isCheckoutFeeChange(content: string): boolean {
  return content.startsWith("Overpaid fee change:");
}

type ReportedPayout = {
  status: "reported";
  amountSats: number;
  method: "Cashu" | "Lightning";
};

export type SellerPayout =
  | ReportedPayout
  | { status: "confirmed"; amountSats: number; confirmedAt?: number }
  | { status: "pending" | "needs-review" | "cancelled" };

export function mergeReportedPayouts(
  existing: SellerPayout | undefined,
  incoming: SellerPayout | undefined
): SellerPayout | undefined {
  if (!existing || !incoming) return existing ?? incoming;
  if (
    existing.status === "reported" &&
    incoming.status === "reported" &&
    existing.amountSats === incoming.amountSats &&
    existing.method === incoming.method
  ) {
    return existing;
  }
  return { status: "needs-review" };
}

export function getHodlSellerPayout({
  status,
  payoutStatus,
  amountSats,
  payoutConfirmedAt,
}: StoredHodlOrder): SellerPayout {
  if (status === "cancelled") return { status: "cancelled" };
  if (payoutStatus === "paid") {
    if (
      status !== "settled" ||
      !Number.isSafeInteger(amountSats) ||
      amountSats <= 0
    ) {
      return { status: "needs-review" };
    }
    return { status: "confirmed", amountSats, confirmedAt: payoutConfirmedAt };
  }
  if (payoutStatus === "abandoned" || payoutStatus === "failed") {
    return { status: "needs-review" };
  }
  return { status: "pending" };
}
