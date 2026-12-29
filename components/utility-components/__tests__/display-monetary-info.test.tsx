import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import type { ComponentProps } from "react";
import CompactPriceDisplay, {
  DisplayCheckoutCost,
  calculateTotalCost,
  formatCardAmount,
  formatWithCommas,
} from "../display-monetary-info";

type MonetaryInfo = ComponentProps<typeof CompactPriceDisplay>["monetaryInfo"];

describe("CompactPriceDisplay", () => {
  it("formats large prices with compact notation", () => {
    const monetaryInfo: MonetaryInfo = { price: 50000, currency: "SATS" };
    render(<CompactPriceDisplay monetaryInfo={monetaryInfo} />);
    expect(screen.getByText(/50k\s+SATS/i)).toBeInTheDocument();
  });

  // Compact notation alone rounds to two significant digits, so 19.99 showed
  // as "20" and 1,049 as "1k". A card must not show a different price.
  it.each([
    [4.99, "4.99 USD"],
    [19.99, "19.99 USD"],
    [129.95, "129.95 USD"],
    [999.99, "999.99 USD"],
    [1049, "1,049 USD"],
    [1049.5, "1,049.5 USD"],
    [12499, "12,499 USD"],
    [123456, "123,456 USD"],
    [1234567, "1,234,567 USD"],
  ])("shows %s without rounding it", (price, expected) => {
    const monetaryInfo: MonetaryInfo = { price, currency: "USD" };
    render(<CompactPriceDisplay monetaryInfo={monetaryInfo} />);
    expect(screen.getByText(expected)).toBeInTheDocument();
  });

  it.each([
    [1500, "1.5k USD"],
    [11700, "11.7k USD"],
    [11710, "11.71k USD"],
    [50000, "50k USD"],
    [1230000, "1.23m USD"],
    [2000000, "2m USD"],
  ])("shortens %s only when no digit is lost", (price, expected) => {
    const monetaryInfo: MonetaryInfo = { price, currency: "USD" };
    render(<CompactPriceDisplay monetaryInfo={monetaryInfo} />);
    expect(screen.getByText(expected)).toBeInTheDocument();
  });

  it("says so when a listing has no price", () => {
    render(<CompactPriceDisplay monetaryInfo={{ currency: "USD" }} />);
    expect(screen.getByText("No price")).toBeInTheDocument();
  });

  it("does not round the shipping cost either", () => {
    const monetaryInfo: MonetaryInfo = {
      price: 25,
      currency: "USD",
      shippingType: "Added Cost",
      shippingCost: 12.99,
    };
    render(<CompactPriceDisplay monetaryInfo={monetaryInfo} />);
    expect(
      screen.getByText(/25\s+USD\s+\+\s+12\.99\s+USD\s+Shipping/i)
    ).toBeInTheDocument();
  });

  it('displays "Added Cost" shipping correctly', () => {
    const monetaryInfo: MonetaryInfo = {
      price: 1000,
      currency: "USD",
      shippingType: "Added Cost",
      shippingCost: 50,
    };
    render(<CompactPriceDisplay monetaryInfo={monetaryInfo} />);
    expect(
      screen.getByText(/1k\s+USD\s+\+\s+50\s+USD\s+Shipping/i)
    ).toBeInTheDocument();
  });

  it('displays "Free Shipping" correctly', () => {
    const monetaryInfo: MonetaryInfo = {
      price: 2000,
      currency: "SATS",
      shippingType: "Free",
    };
    render(<CompactPriceDisplay monetaryInfo={monetaryInfo} />);
    expect(
      screen.getByText(/2k\s+SATS\s+-\s+Free\s+Shipping/i)
    ).toBeInTheDocument();
  });

  it('displays "Pickup Only" correctly', () => {
    const monetaryInfo: MonetaryInfo = {
      price: 300,
      currency: "SATS",
      shippingType: "Pickup",
    };
    render(<CompactPriceDisplay monetaryInfo={monetaryInfo} />);
    expect(screen.getByText(/300 SATS - Pickup Only/)).toBeInTheDocument();
  });

  it('displays "Free / Pickup" correctly', () => {
    const monetaryInfo: MonetaryInfo = {
      price: 450,
      currency: "SATS",
      shippingType: "Free/Pickup",
    };
    render(<CompactPriceDisplay monetaryInfo={monetaryInfo} />);
    expect(screen.getByText(/450 SATS - Free \/ Pickup/)).toBeInTheDocument();
  });

  it("does not display a shipping label if no shipping type is provided", () => {
    const monetaryInfo: MonetaryInfo = { price: 100, currency: "SATS" };
    render(<CompactPriceDisplay monetaryInfo={monetaryInfo} />);
    const mainSpan = screen.getByText(/100 SATS/);
    expect(mainSpan.textContent?.trim()).toBe("100 SATS");
  });
});

describe("formatCardAmount", () => {
  const unitOf: Record<string, number> = { k: 1e3, m: 1e6, b: 1e9, t: 1e12 };
  const readBack = (text: string) => {
    const suffix = text.slice(-1);
    return unitOf[suffix]
      ? Number(text.slice(0, -1)) * unitOf[suffix]
      : Number(text.replace(/,/g, ""));
  };

  it("never shows a number different from the price", () => {
    const prices: number[] = [];
    for (let n = 1; n <= 30000; n += 7) prices.push(n);
    for (let n = 1000; n <= 5_000_000; n += 9973) prices.push(n);
    for (let n = 1; n <= 3000; n += 1) prices.push(n / 100, n + 0.99, n * 10);
    for (const price of prices) {
      expect(readBack(formatCardAmount(price))).toBeCloseTo(price, 6);
    }
  });
});

describe("DisplayCheckoutCost", () => {
  it("renders price and shipping type correctly", () => {
    const monetaryInfo: MonetaryInfo = {
      price: 1500,
      currency: "USD",
      shippingType: "Free",
    };
    render(<DisplayCheckoutCost monetaryInfo={monetaryInfo} />);
    expect(screen.getByText("1,500 USD")).toBeInTheDocument();
    expect(screen.getByText("Shipping: Free")).toBeInTheDocument();
  });

  it("renders only price if shipping type is not provided", () => {
    const monetaryInfo: MonetaryInfo = { price: 2500, currency: "SATS" };
    render(<DisplayCheckoutCost monetaryInfo={monetaryInfo} />);
    expect(screen.getByText("2,500 SATS")).toBeInTheDocument();
    expect(screen.queryByText(/Shipping:/)).not.toBeInTheDocument();
  });
});

describe("calculateTotalCost", () => {
  it("adds shipping cost to the price", () => {
    const info = { price: 100, shippingCost: 50, currency: "USD" };
    expect(calculateTotalCost(info)).toBe(150);
  });

  it("handles missing shipping cost by adding 0", () => {
    const info = { price: 100, currency: "USD" };
    expect(calculateTotalCost(info)).toBe(100);
  });

  it("works with zero values", () => {
    const info = { price: 0, shippingCost: 0, currency: "USD" };
    expect(calculateTotalCost(info)).toBe(0);
  });
});

describe("formatWithCommas", () => {
  it("formats a number with commas", () => {
    expect(formatWithCommas(1234567, "SATS")).toBe("1,234,567 SATS");
  });

  it("does not add commas to numbers less than 1000", () => {
    expect(formatWithCommas(999, "SATS")).toBe("999 SATS");
  });

  it("handles numbers with decimal points", () => {
    expect(formatWithCommas(1234.56, "SATS")).toBe("1,234.56 SATS");
  });

  it('returns "0 SATS" for an amount of 0', () => {
    expect(formatWithCommas(0, "SATS")).toBe("0 SATS");
  });
});
