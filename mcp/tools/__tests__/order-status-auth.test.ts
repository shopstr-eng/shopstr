import {
  allowedSourceStatusesForMcpTarget,
  canActorSendShippingUpdate,
  canActorUpdateMcpOrderStatus,
  canTransitionMcpOrderStatus,
} from "@/mcp/tools/order-status-auth";

const order = {
  buyer_pubkey: "buyer-pubkey",
  seller_pubkey: "seller-pubkey",
};

describe("order status auth helpers", () => {
  it.each(["confirmed", "shipped", "delivered"])(
    "allows the seller to set %s",
    (status) => {
      expect(
        canActorUpdateMcpOrderStatus(order, status, order.seller_pubkey)
      ).toBe(true);
    }
  );

  it.each(["confirmed", "shipped", "delivered"])(
    "blocks the buyer from setting %s",
    (status) => {
      expect(
        canActorUpdateMcpOrderStatus(order, status, order.buyer_pubkey)
      ).toBe(false);
    }
  );

  it("blocks completed because delivered is the database-backed terminal state", () => {
    expect(
      canActorUpdateMcpOrderStatus(order, "completed", order.seller_pubkey)
    ).toBe(false);
    expect(
      canActorUpdateMcpOrderStatus(order, "completed", order.buyer_pubkey)
    ).toBe(false);
  });

  it("allows the buyer to cancel", () => {
    expect(
      canActorUpdateMcpOrderStatus(order, "cancelled", order.buyer_pubkey)
    ).toBe(true);
  });

  it("blocks the seller from cancelling", () => {
    expect(
      canActorUpdateMcpOrderStatus(order, "cancelled", order.seller_pubkey)
    ).toBe(false);
  });

  it("allows shipping updates only for the seller and the recorded buyer", () => {
    expect(
      canActorSendShippingUpdate(order, order.seller_pubkey, order.buyer_pubkey)
    ).toBe(true);
    expect(
      canActorSendShippingUpdate(order, order.buyer_pubkey, order.buyer_pubkey)
    ).toBe(false);
    expect(
      canActorSendShippingUpdate(order, order.seller_pubkey, "someone-else")
    ).toBe(false);
  });

  it("enforces forward-only order status transitions and blocks leaving terminal states", () => {
    expect(canTransitionMcpOrderStatus("pending", "confirmed")).toBe(true);
    expect(canTransitionMcpOrderStatus("pending", "shipped")).toBe(true);
    expect(canTransitionMcpOrderStatus("pending", "delivered")).toBe(true);
    expect(canTransitionMcpOrderStatus("pending", "cancelled")).toBe(true);
    expect(canTransitionMcpOrderStatus("confirmed", "shipped")).toBe(true);
    expect(canTransitionMcpOrderStatus("confirmed", "cancelled")).toBe(true);
    expect(canTransitionMcpOrderStatus("shipped", "delivered")).toBe(true);

    // Backwards / post-shipment / post-terminal transitions must fail.
    expect(canTransitionMcpOrderStatus("shipped", "confirmed")).toBe(false);
    expect(canTransitionMcpOrderStatus("shipped", "cancelled")).toBe(false);
    expect(canTransitionMcpOrderStatus("delivered", "confirmed")).toBe(false);
    expect(canTransitionMcpOrderStatus("delivered", "shipped")).toBe(false);
    expect(canTransitionMcpOrderStatus("delivered", "cancelled")).toBe(false);
    expect(canTransitionMcpOrderStatus("cancelled", "confirmed")).toBe(false);
    expect(canTransitionMcpOrderStatus("cancelled", "shipped")).toBe(false);
    expect(canTransitionMcpOrderStatus("cancelled", "delivered")).toBe(false);
    expect(canTransitionMcpOrderStatus(undefined, "confirmed")).toBe(true);
    expect(canTransitionMcpOrderStatus("pending", "completed")).toBe(false);

    expect(allowedSourceStatusesForMcpTarget("confirmed")).toEqual([
      "pending",
      "confirmed",
    ]);
    expect(allowedSourceStatusesForMcpTarget("cancelled")).toEqual([
      "pending",
      "confirmed",
      "cancelled",
    ]);
    expect(allowedSourceStatusesForMcpTarget("completed")).toBeNull();
  });
});
