import { computeDiscountAmount } from "@/utils/payments/discount-amount";

describe("computeDiscountAmount", () => {
  it.each([
    // price, percent, discount
    [1, 7, 0.07],
    [1, 14, 0.14],
    [1, 28, 0.28],
    [2, 7, 0.14],
    [1000, 20, 200],
    [999, 10, 99.9],
  ])(
    "takes %d at %d%% off as %d, without floating point noise",
    (price, percent, discount) => {
      expect(computeDiscountAmount(price, percent)).toBe(discount);
    }
  );

  it("rounds a fraction of a hundredth up, in the buyer's favour", () => {
    // 7% of 19.99 is 1.3993.
    expect(computeDiscountAmount(19.99, 7)).toBe(1.4);
    // 12.5% of 1 sat is 0.125.
    expect(computeDiscountAmount(1, 12.5)).toBe(0.13);
  });

  it("returns 0 without a positive percentage", () => {
    expect(computeDiscountAmount(1000, 0)).toBe(0);
    expect(computeDiscountAmount(1000, -5)).toBe(0);
  });

  it("matches exact arithmetic for every whole-sat price and whole percentage", () => {
    const mismatches: string[] = [];
    for (let price = 1; price <= 5000; price++) {
      for (let percent = 1; percent <= 100; percent++) {
        // price * percent is an exact integer number of hundredths here.
        const expected = (price * percent) / 100;
        if (computeDiscountAmount(price, percent) !== expected) {
          mismatches.push(`${price} at ${percent}%`);
        }
      }
    }
    expect(mismatches).toEqual([]);
  });
});
