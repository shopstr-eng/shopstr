import type { McpOrder } from "./purchase-tools";

const SELLER_MANAGED_ORDER_STATUSES = new Set([
  "confirmed",
  "shipped",
  "delivered",
]);

const BUYER_MANAGED_ORDER_STATUSES = new Set(["cancelled"]);

type OrderParticipants = Pick<McpOrder, "buyer_pubkey" | "seller_pubkey">;

export function canActorUpdateMcpOrderStatus(
  order: OrderParticipants,
  orderStatus: string,
  actorPubkey: string
): boolean {
  if (actorPubkey === order.seller_pubkey) {
    return SELLER_MANAGED_ORDER_STATUSES.has(orderStatus);
  }

  if (actorPubkey === order.buyer_pubkey) {
    return BUYER_MANAGED_ORDER_STATUSES.has(orderStatus);
  }

  return false;
}

const MCP_ORDER_STATUS_PRIORITY: Record<string, number> = {
  pending: 1,
  confirmed: 2,
  shipped: 3,
  delivered: 4,
  cancelled: 5,
};

const ALLOWED_MCP_SOURCE_STATUSES: Record<string, readonly string[]> = {
  confirmed: ["pending", "confirmed"],
  shipped: ["pending", "confirmed", "shipped"],
  delivered: ["pending", "confirmed", "shipped", "delivered"],
  cancelled: ["pending", "confirmed", "cancelled"],
};

export function allowedSourceStatusesForMcpTarget(
  nextStatus: string
): readonly string[] | null {
  return ALLOWED_MCP_SOURCE_STATUSES[nextStatus] ?? null;
}

export function canTransitionMcpOrderStatus(
  currentStatus: string | undefined,
  nextStatus: string
): boolean {
  const nextPriority = MCP_ORDER_STATUS_PRIORITY[nextStatus];
  if (!nextPriority) return false;

  if (!currentStatus) return true;

  // Buyers cannot cancel once shipped or delivered, and neither party can
  // leave terminal states (`delivered` / `cancelled`).
  if (nextStatus === "cancelled") {
    return (
      currentStatus === "pending" ||
      currentStatus === "confirmed" ||
      currentStatus === "cancelled"
    );
  }

  if (currentStatus === "cancelled") {
    return false;
  }

  const currentPriority = MCP_ORDER_STATUS_PRIORITY[currentStatus];
  if (!currentPriority) return true;

  return nextPriority >= currentPriority;
}

export function canActorSendShippingUpdate(
  order: OrderParticipants,
  actorPubkey: string,
  buyerPubkey: string
): boolean {
  return (
    actorPubkey === order.seller_pubkey &&
    buyerPubkey === order.buyer_pubkey &&
    canActorUpdateMcpOrderStatus(order, "shipped", actorPubkey)
  );
}
