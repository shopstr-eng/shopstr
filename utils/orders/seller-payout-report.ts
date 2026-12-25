import { formatUnixTimestampAsDateTimeLocalValue } from "@/utils/datetime-local";
import type { SellerPayout } from "@/utils/orders/seller-payouts";
import type { SellerWalletMatch } from "@/utils/orders/seller-wallet-matches";

export interface SellerPayoutOrder {
  orderId: string;
  orderCreatedAt: number;
  productTitle?: string;
  paymentMethod?: string;
  sellerPayout?: SellerPayout;
}

export const sellerPayoutStatusLabels = {
  confirmed: "Confirmed",
  reported: "Reported",
  pending: "Pending",
  "needs-review": "Needs review",
  cancelled: "Cancelled",
  matched: "Matched by seller",
  claimed: "Claimed in wallet",
} satisfies Record<SellerPayout["status"] | "matched" | "claimed", string>;

export type SellerPayoutStatus = keyof typeof sellerPayoutStatusLabels;

export interface SellerPayoutReportRow {
  orderId: string;
  productTitle: string;
  orderDate: string;
  method: string;
  amountSats?: number;
  status: SellerPayoutStatus;
  payoutDate: string;
}

export interface SellerPayoutFilters {
  dateField: "orderDate" | "payoutDate";
  from: string;
  through: string;
  status: SellerPayoutStatus | "all";
}

function calendarDate(timestamp?: number): string {
  if (!timestamp || !Number.isFinite(new Date(timestamp * 1000).getTime())) {
    return "";
  }
  return formatUnixTimestampAsDateTimeLocalValue(timestamp).slice(0, 10);
}

export function toSellerPayoutReportRow(
  order: SellerPayoutOrder,
  match?: SellerWalletMatch,
  claim?: SellerWalletMatch
): SellerPayoutReportRow {
  const payout = order.sellerPayout;
  const confirmed = payout?.status === "confirmed";
  const walletClaim = confirmed ? undefined : claim;
  const matched = confirmed || walletClaim ? undefined : match;
  return {
    orderId: order.orderId,
    productTitle: order.productTitle || "Order",
    orderDate: calendarDate(order.orderCreatedAt),
    method: walletClaim
      ? "Cashu"
      : payout?.status === "reported"
        ? payout.method
        : order.paymentMethod === "hodl"
          ? "Lightning Escrow"
          : order.paymentMethod || "Not specified",
    amountSats:
      walletClaim?.amountSats ??
      matched?.amountSats ??
      (confirmed || payout?.status === "reported"
        ? payout.amountSats
        : undefined),
    status: walletClaim
      ? "claimed"
      : matched
        ? "matched"
        : (payout?.status ?? "needs-review"),
    payoutDate:
      walletClaim?.paymentDate ??
      matched?.paymentDate ??
      (confirmed ? calendarDate(payout.confirmedAt) : ""),
  };
}

export function filterSellerPayoutRows(
  rows: SellerPayoutReportRow[],
  { dateField, from, through, status }: SellerPayoutFilters
): SellerPayoutReportRow[] {
  return rows.filter((row) => {
    if (status !== "all" && status !== row.status) return false;
    if (!from && !through) return true;
    const date = row[dateField];
    return Boolean(
      date && (!from || date >= from) && (!through || date <= through)
    );
  });
}

function csvCell(value: string | number | undefined): string {
  if (typeof value !== "string") return String(value ?? "");
  const spreadsheetText = /^(?:[\t\r\n]|[\s\uFEFF]*[=+\-@])/.test(value)
    ? "'" + value
    : value;
  return '"' + spreadsheetText.replace(/"/g, '""') + '"';
}

export function buildSellerPayoutCsv(
  rows: SellerPayoutReportRow[],
  incomplete: boolean
): string {
  const header = [
    "Order ID",
    "Product",
    "Order date",
    "Payment method",
    "Payout sats",
    "Payout status",
    "Payout date",
    "Data availability",
  ];
  const records = rows.map((row) => [
    row.orderId,
    row.productTitle,
    row.orderDate,
    row.method,
    row.amountSats,
    sellerPayoutStatusLabels[row.status],
    row.payoutDate,
    incomplete ? "Partial" : "Available",
  ]);
  return (
    [header, ...records]
      .map((record) => record.map(csvCell).join(","))
      .join("\r\n") + "\r\n"
  );
}

export function downloadSellerPayoutCsv(
  rows: SellerPayoutReportRow[],
  incomplete: boolean
) {
  const csv = buildSellerPayoutCsv(rows, incomplete);
  const url = URL.createObjectURL(
    new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" })
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = incomplete
    ? "shopstr-seller-payouts-partial.csv"
    : "shopstr-seller-payouts.csv";
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
