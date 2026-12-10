import {
  getCartLineDisplayAmounts,
  toDisplayAmount,
  toDisplaySavings,
} from "@/utils/payments/display-amounts";
import { computeProductPricing } from "@/utils/cart-totals";

describe("toDisplayAmount", () => {
  it.each(["sats", "SATS", "sat"])(
    "rounds %s up to a whole sat",
    (currency) => {
      expect(toDisplayAmount(899.1, currency)).toBe(900);
      expect(toDisplayAmount(900, currency)).toBe(900);
    }
  );

  it("keeps fractions in other currencies", () => {
    expect(toDisplayAmount(17.99, "USD")).toBe(17.99);
    expect(toDisplayAmount(0.00012345, "BTC")).toBe(0.00012345);
  });

  it("drops floating point noise in other currencies", () => {
    expect(toDisplayAmount(0.3 - 0.1, "USD")).toBe(0.2);
  });
});

describe("toDisplaySavings", () => {
  it("matches the difference between the whole-sat prices", () => {
    // 10% off 999 sats is charged as 900.
    expect(toDisplaySavings(999, 99.9, "SATS")).toBe(99);
  });

  it("returns the discount amount for other currencies", () => {
    expect(toDisplaySavings(19.99, 2, "USD")).toBe(2);
  });
});

describe("getCartLineDisplayAmounts", () => {
  it("shows the whole sats the cart charges for a discounted sat line", () => {
    // 10% off 999 sats is charged as 900 per unit, 2 units.
    expect(
      getCartLineDisplayAmounts({
        unitPrice: 999,
        unitShippingCost: 10.5,
        quantity: 2,
        discountPercent: 10,
        currency: "sats",
      })
    ).toEqual({
      productCost: 1998,
      savings: 198,
      discountedPrice: 1800,
      shippingCost: 21,
    });
  });

  it("matches computeProductPricing for sat lines", () => {
    for (const [unitPrice, quantity, discountPercent] of [
      [999, 1, 10],
      [100, 3, 41],
      [10.5, 3, 0],
      [7, 5, 12.5],
    ] as const) {
      const charged = computeProductPricing({
        id: "p",
        priceSats: unitPrice,
        shippingSats: 0,
        discountPercent,
        quantity,
      });
      const shown = getCartLineDisplayAmounts({
        unitPrice,
        unitShippingCost: 0,
        quantity,
        discountPercent,
        currency: "SATS",
      });
      expect(charged.status).toBe("priced");
      if (charged.status === "priced") {
        expect(shown.discountedPrice).toBe(charged.price);
      }
      expect(shown.productCost - shown.savings).toBe(shown.discountedPrice);
    }
  });

  it("keeps fractions without floating point noise in other currencies", () => {
    // 3 x 10.10 is 30.299999999999997 in floating point.
    expect(
      getCartLineDisplayAmounts({
        unitPrice: 10.1,
        unitShippingCost: 2.1,
        quantity: 3,
        discountPercent: 10,
        currency: "USD",
      })
    ).toEqual({
      productCost: 30.3,
      savings: 3.03,
      discountedPrice: 27.27,
      shippingCost: 6.3,
    });
  });
});
