import { nip19 } from "nostr-tools";
import { getStockUnits } from "@/utils/payments/listing-pricing";

export type OrderStatusFilter =
  "all" | "pending" | "confirmed" | "shipped" | "completed" | "canceled";

export interface OrderStatusFilterOption {
  value: OrderStatusFilter;
  label: string;
}

export const ORDER_STATUS_FILTER_OPTIONS: readonly OrderStatusFilterOption[] = [
  { value: "all", label: "All" },
  { value: "pending", label: "Pending" },
  { value: "confirmed", label: "Confirmed" },
  { value: "shipped", label: "Shipped" },
  { value: "completed", label: "Delivered" },
  { value: "canceled", label: "Cancelled" },
] as const;

export interface DashboardOrderRecord {
  orderId: string;
  buyerPubkey: string;
  sellerPubkey?: string;
  productAddress: string;
  productTitle?: string;
  quantity?: number;
  selectedBulkOption?: number;
  amount: number;
  currency?: string;
  status: string;
  orderCreatedAt: number;
  address?: string;
  pickupLocation?: string;
  paymentMethod?: string;
  tracking?: string;
  carrier?: string;
  donationAmount?: number;
  isSale?: boolean;
}

const HEX_PUBKEY_RE = /^[0-9a-f]{64}$/i;
const FORMULA_PREFIX_RE = /^[\t\r ]*[=+\-@]/;
const CONTROL_PREFIX_RE = /^[\t\r]/;

function toNpubSafe(pubkey: string | undefined): string {
  if (!pubkey || !HEX_PUBKEY_RE.test(pubkey)) return "";
  try {
    return nip19.npubEncode(pubkey.toLowerCase());
  } catch {
    return "";
  }
}

export function getOrderCounterpartyPubkey(
  order: Pick<
    DashboardOrderRecord,
    "isSale" | "buyerPubkey" | "sellerPubkey" | "productAddress"
  >
): string {
  if (order.isSale) return order.buyerPubkey || "";
  return (
    order.sellerPubkey ||
    order.productAddress.split(":")[1] ||
    order.buyerPubkey ||
    ""
  );
}

export function matchesOrderStatusFilter(
  orderStatus: string,
  filter: OrderStatusFilter
): boolean {
  if (filter === "all") return true;
  const normalized = orderStatus.trim().toLowerCase();
  if (filter === "completed") {
    return normalized === "completed" || normalized === "delivered";
  }
  if (filter === "canceled") {
    return normalized === "canceled" || normalized === "cancelled";
  }
  return normalized === filter;
}

export function getOrderStatusCounts(
  orders: readonly Pick<DashboardOrderRecord, "status">[]
): Record<OrderStatusFilter, number> {
  const counts: Record<OrderStatusFilter, number> = {
    all: orders.length,
    pending: 0,
    confirmed: 0,
    shipped: 0,
    completed: 0,
    canceled: 0,
  };

  for (const order of orders) {
    for (const option of ORDER_STATUS_FILTER_OPTIONS) {
      if (option.value === "all") continue;
      if (matchesOrderStatusFilter(order.status, option.value)) {
        counts[option.value] += 1;
      }
    }
  }

  return counts;
}

export function filterDashboardOrders<T extends DashboardOrderRecord>(
  orders: readonly T[],
  options: { query?: string; status?: OrderStatusFilter }
): T[] {
  const normalizedQuery = (options.query ?? "").trim().toLowerCase();
  const statusFilter = options.status ?? "all";

  return orders.filter((order) => {
    if (!matchesOrderStatusFilter(order.status, statusFilter)) {
      return false;
    }

    if (!normalizedQuery) return true;

    const sellerPubkey =
      order.sellerPubkey || order.productAddress.split(":")[1] || "";
    const counterpartyPubkey = getOrderCounterpartyPubkey(order);

    const searchFields = [
      order.orderId,
      order.productTitle ?? "",
      order.buyerPubkey,
      toNpubSafe(order.buyerPubkey),
      sellerPubkey,
      toNpubSafe(sellerPubkey),
      counterpartyPubkey,
      toNpubSafe(counterpartyPubkey),
      order.tracking ?? "",
      order.carrier ?? "",
    ];

    return searchFields.some((field) =>
      field.toLowerCase().includes(normalizedQuery)
    );
  });
}

/**
 * Formats a CSV cell while neutralizing spreadsheet formula-injection prefixes
 * (`=`, `+`, `-`, `@`, `\t`, `\r`) and quoting RFC 4180 special characters.
 */
export function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  let text = String(value);

  if (FORMULA_PREFIX_RE.test(text) || CONTROL_PREFIX_RE.test(text)) {
    text = `'${text}`;
  }

  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }

  return text;
}

export function getOrderProductLabels(
  order: Pick<
    DashboardOrderRecord,
    "orderId" | "productTitle" | "quantity" | "selectedBulkOption"
  >
) {
  const bundleSize = order.selectedBulkOption;
  // Web checkout counts bundles. MCP's create-order already sends total units.
  const units =
    order.orderId.startsWith("mcp_") && order.quantity !== undefined
      ? order.quantity
      : getStockUnits(order.quantity ?? 1, bundleSize);
  const productLabel = `${order.productTitle ?? "Unknown Product"} x ${units}`;
  let bundleLabel: string | undefined;
  if (bundleSize && bundleSize > 1) {
    const bundles = units / bundleSize;
    bundleLabel =
      Number.isInteger(bundles) && bundles > 1
        ? `${bundles} bundles of ${bundleSize} units`
        : `Bundle: ${bundleSize} units`;
  }
  return { productLabel, bundleLabel };
}

export function buildOrdersCsv(
  orders: readonly DashboardOrderRecord[],
  options: { includeTypeColumn?: boolean } = {}
): string {
  const includeTypeColumn = options.includeTypeColumn ?? true;

  const headers = [
    "Order ID",
    ...(includeTypeColumn ? ["Type"] : []),
    "Counterparty",
    "Amount",
    "Currency",
    "Status",
    "Date",
    "Address",
    "Pickup Location",
    "Product",
    "Payment Method",
    "Carrier",
    "Tracking",
    "Donation Sats",
  ];

  const rows = orders.map((order) => {
    const counterparty = getOrderCounterpartyPubkey(order);
    const formattedDate =
      Number.isFinite(order.orderCreatedAt) && order.orderCreatedAt > 0
        ? new Date(order.orderCreatedAt * 1000).toISOString()
        : "";

    const cells: unknown[] = [
      order.orderId,
      ...(includeTypeColumn ? [order.isSale ? "Sale" : "Purchase"] : []),
      counterparty,
      order.amount > 0 ? order.amount : "N/A",
      order.currency || "sats",
      order.status,
      formattedDate,
      order.address || "",
      order.pickupLocation || "",
      getOrderProductLabels(order).productLabel,
      order.paymentMethod || "",
      order.carrier || "",
      order.tracking || "",
      order.donationAmount !== undefined && order.donationAmount > 0
        ? order.donationAmount
        : "",
    ];

    return cells.map(escapeCsvCell).join(",");
  });

  return [headers.map(escapeCsvCell).join(","), ...rows].join("\r\n");
}
