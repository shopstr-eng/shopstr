import {
  toCartDiscountDisplay,
  toDisplayAmount,
  toDisplaySavings,
} from "@/utils/payments/display-amounts";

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

describe("toCartDiscountDisplay", () => {
  it("rounds the sat unit price up before multiplying, as charged", () => {
    // 899.1 is charged as 900 per unit.
    expect(toCartDiscountDisplay(999, 3, 10, "SATS")).toEqual({
      savings: 297,
      price: 2700,
    });
  });

  it("shows no floating point noise for a whole-sat result", () => {
    expect(toCartDiscountDisplay(100, 1, 41, "sats")).toEqual({
      savings: 41,
      price: 59,
    });
  });

  it("keeps fractions in other currencies", () => {
    expect(toCartDiscountDisplay(19.99, 1, 10, "USD")).toEqual({
      savings: 2,
      price: 17.991,
    });
  });
});
