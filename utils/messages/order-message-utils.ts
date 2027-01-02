import { NostrMessageEvent } from "../types/types";

const normalizeKeyPart = (value?: string | null) =>
  value?.trim().toLowerCase() || "__empty__";

const buildTagMap = (messageEvent: NostrMessageEvent) =>
  new Map(
    messageEvent.tags
      .filter((tag) => tag.length >= 2)
      .map((tag) => [tag[0], tag[1]] as [string, string])
  );

const hasOrderGroupingData = (value?: string | null) => Boolean(value?.trim());

const _buildOrderGroupingKeyFromMap = (
  tagsMap: Map<string, string>,
  messageEvent: NostrMessageEvent
) => {
  const itemTag = messageEvent.tags.find((tag) => tag[0] === "item");
  const productReference = tagsMap.get("a") || itemTag?.[1] || "";
  const amount = tagsMap.get("amount") || "";
  const fulfillmentTarget =
    tagsMap.get("address") || tagsMap.get("pickup") || "";

  if (
    !hasOrderGroupingData(productReference) ||
    !hasOrderGroupingData(amount) ||
    !hasOrderGroupingData(fulfillmentTarget)
  ) {
    return "";
  }

  return [productReference, amount, fulfillmentTarget]
    .map(normalizeKeyPart)
    .join("\0");
};

export const buildOrderGroupingKey = (
  messageEvent: NostrMessageEvent
): string =>
  _buildOrderGroupingKeyFromMap(buildTagMap(messageEvent), messageEvent);

export const getOrderStatusLookupKeys = (messageEvent: NostrMessageEvent) => {
  const tagsMap = buildTagMap(messageEvent);
  const orderTag = tagsMap.get("order");
  const orderGroupKey = _buildOrderGroupingKeyFromMap(tagsMap, messageEvent);

  // Always include both the explicit orderTag and the computed grouping key so
  // that a status cached under the grouping key (before the orderTag was seen)
  // is still found when the orderTag is present on a later message.
  return Array.from(
    new Set(
      [orderTag, orderGroupKey, messageEvent.id].filter(
        (value): value is string => Boolean(value)
      )
    )
  );
};

type OrderConsolidationCandidate = {
  orderId: string;
  orderTag?: string;
  orderGroupKey: string;
};

export const getOrderConsolidationKey = (
  order: OrderConsolidationCandidate,
  taggedOrderGroupKeys: Map<string, string | null>
) => {
  if (order.orderTag) {
    return order.orderTag;
  }

  if (order.orderGroupKey) {
    const matchedTaggedOrderKey = taggedOrderGroupKeys.get(order.orderGroupKey);
    if (matchedTaggedOrderKey) {
      return matchedTaggedOrderKey;
    }
  }

  return order.orderId;
};

export const registerTaggedOrderGroupingKey = (
  order: OrderConsolidationCandidate,
  taggedOrderGroupKeys: Map<string, string | null>,
  consolidationKey: string
) => {
  if (!order.orderTag || !order.orderGroupKey) {
    return;
  }

  const existingTaggedOrderKey = taggedOrderGroupKeys.get(order.orderGroupKey);

  if (typeof existingTaggedOrderKey === "undefined") {
    taggedOrderGroupKeys.set(order.orderGroupKey, consolidationKey);
    return;
  }

  if (existingTaggedOrderKey !== consolidationKey) {
    // null is a meaningful sentinel: it signals that two different consolidation
    // keys share this group key, making the group key ambiguous and ineligible
    // for resolution in getOrderConsolidationKey. It is not an uninitialized value.
    taggedOrderGroupKeys.set(order.orderGroupKey, null);
  }
};

export const resolveExplicitPaymentMethod = (paymentTag?: string) => {
  if (!paymentTag) return "Not specified";

  switch (paymentTag.toLowerCase()) {
    case "ecash":
      return "Cashu";
    case "lightning":
      return "Lightning";
    case "hodl":
      return "Lightning Escrow";
    default:
      return paymentTag.charAt(0).toUpperCase() + paymentTag.slice(1);
  }
};

export const isCheckoutOrderSubject = (subject: string | undefined) =>
  subject === "order-payment" ||
  subject === "order-info" ||
  subject === "order-receipt" ||
  subject === "zapsnag-order";

/**
 * Flash sale orders carry the delivery details as JSON in the message content
 * instead of in tags. The buyer controls the content, so check every field.
 */
export function parseFlashSaleOrder(content: string): {
  address?: string;
  title?: string;
} {
  let order;
  try {
    order = JSON.parse(content);
  } catch {
    return {};
  }
  if (order?.type !== "zapsnag_order") return {};

  const text = (value: unknown) =>
    typeof value === "string" ? value.trim() : "";
  const shipping = order.shipping ?? {};
  const address = [
    shipping.name,
    shipping.address,
    shipping.unit,
    shipping.city,
    shipping.state,
    shipping.zip,
    shipping.country,
  ]
    .map(text)
    .filter(Boolean)
    .join(", ");

  return {
    ...(address && { address }),
    ...(text(order.title) && { title: text(order.title) }),
  };
}

export function parseOrderItemQuantity(itemTag?: string[]): number | undefined {
  const quantity = Number(itemTag?.[2]);
  return Number.isSafeInteger(quantity) && quantity > 0 ? quantity : undefined;
}

export function getCheckoutOrderQuantity(
  messages: NostrMessageEvent[],
  orderId: string,
  productAddress: string
): number | undefined {
  if (!orderId || !productAddress) return undefined;

  let quantity: number | undefined;
  for (const message of messages) {
    const tags = buildTagMap(message);
    if (
      tags.get("order") !== orderId ||
      !isCheckoutOrderSubject(tags.get("subject"))
    ) {
      continue;
    }
    const itemTag = message.tags.find(
      ([key, address]) => key === "item" && address === productAddress
    );
    const itemQuantity = parseOrderItemQuantity(itemTag);
    if (itemQuantity !== undefined) {
      // Older checkout copies could default to one for a multi-unit order.
      quantity = Math.max(quantity ?? 1, itemQuantity);
    }
  }
  return quantity;
}

const CUSTOMER_INFO_PREFIX = "Additional customer information: ";

// Checkout sends the buyer's answer to the listing's required field only as
// the text of an order-info message.
export function readCustomerInfo(event: NostrMessageEvent): string | undefined {
  if (
    buildTagMap(event).get("subject") !== "order-info" ||
    !event.content.startsWith(CUSTOMER_INFO_PREFIX)
  ) {
    return undefined;
  }
  return event.content.slice(CUSTOMER_INFO_PREFIX.length).trim() || undefined;
}

export const RETURN_REQUEST_SUBJECT = "return-request";

export const RETURN_REQUEST_LABELS = {
  return: "Return",
  refund: "Refund",
  exchange: "Exchange",
} as const;

export type ReturnRequestType = keyof typeof RETURN_REQUEST_LABELS;

export type OrderReturnRequest = {
  orderId: string;
  sellerPubkey: string;
  type: ReturnRequestType;
  event: NostrMessageEvent;
};

export function readReturnRequest(
  event: NostrMessageEvent
): OrderReturnRequest | null {
  const tags = buildTagMap(event);
  const orderId = tags.get("order");
  const sellerPubkey = tags.get("p");
  const type = tags.get("status");
  if (
    event.kind !== 14 ||
    tags.get("subject") !== RETURN_REQUEST_SUBJECT ||
    !orderId ||
    !sellerPubkey ||
    !event.content.trim() ||
    !event.id ||
    !Number.isFinite(event.created_at) ||
    (type !== "return" && type !== "refund" && type !== "exchange")
  ) {
    return null;
  }
  return { orderId, sellerPubkey, type, event };
}

export const ADDRESS_CHANGE_SUBJECT = "address-change";

export type OrderAddressChange = {
  orderId: string;
  sellerPubkey: string;
  address: string;
  event: NostrMessageEvent;
};

export function readAddressChange(
  event: NostrMessageEvent
): OrderAddressChange | null {
  const tags = buildTagMap(event);
  const orderId = tags.get("order");
  const sellerPubkey = tags.get("p");
  const address = tags.get("address")?.trim();
  if (
    event.kind !== 14 ||
    tags.get("subject") !== ADDRESS_CHANGE_SUBJECT ||
    !orderId ||
    !sellerPubkey ||
    !address ||
    !event.id ||
    !Number.isFinite(event.created_at)
  ) {
    return null;
  }
  return { orderId, sellerPubkey, address, event };
}

export type ShippingInfo = {
  tracking: string;
  carrier: string;
  eta: number;
  missingFields: Array<"tracking" | "carrier">;
};

export const getLatestShippingInfo = (
  messages: NostrMessageEvent[]
): ShippingInfo | null => {
  const shippingMessage = messages
    .slice()
    .reverse()
    .find((messageEvent) => {
      const subject = buildTagMap(messageEvent).get("subject");
      return subject === "shipping-info";
    });

  if (!shippingMessage) return null;

  const tagsMap = buildTagMap(shippingMessage);
  const tracking = tagsMap.get("tracking") || "";
  const carrier = tagsMap.get("carrier") || "";
  const etaValue = tagsMap.get("eta");
  // Number() + Number.isFinite rejects partially-numeric strings like "12days"
  // that parseInt would silently accept, ensuring malformed ETA tags produce 0.
  const parsedEta = etaValue ? Number(etaValue.trim()) : 0;
  const eta = Number.isFinite(parsedEta) ? parsedEta : 0;
  const missingFields: ShippingInfo["missingFields"] = [];

  if (!tracking) {
    missingFields.push("tracking");
  }

  if (!carrier) {
    missingFields.push("carrier");
  }

  return {
    tracking,
    carrier,
    eta,
    missingFields,
  };
};
