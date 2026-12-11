import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import FreeShippingNotification from "../free-shipping-notification";
import { ShopProfile } from "@/utils/types/types";
import { ProductData } from "@/utils/parsers/product-parser-functions";

const SELLER = "seller-pubkey";

const makeShop = (threshold: number, currency: string): ShopProfile => ({
  pubkey: SELLER,
  content: {
    name: "Test Shop",
    about: "",
    ui: { picture: "", banner: "", theme: "", darkMode: false },
    merchants: [],
    freeShippingThreshold: threshold,
    freeShippingCurrency: currency,
  },
  created_at: 0,
});

const makeItem = (id: string, price: number, currency: string) =>
  ({ id, pubkey: SELLER, price, currency }) as unknown as ProductData;

const renderNotification = (shop: ShopProfile, cart: ProductData[]) =>
  render(
    <FreeShippingNotification
      isVisible
      onClose={jest.fn()}
      shopData={new Map([[SELLER, shop]])}
      cart={cart}
    />
  );

describe("FreeShippingNotification", () => {
  it("does not compare prices and a threshold in different currencies", () => {
    renderNotification(makeShop(50, "USD"), [makeItem("a", 10000, "SATS")]);

    expect(
      screen.queryByText("Free shipping unlocked!")
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("Free Shipping Progress")
    ).not.toBeInTheDocument();
  });

  it("shows the amount left in the threshold currency without a dollar sign", () => {
    renderNotification(makeShop(1000, "SATS"), [makeItem("a", 400, "SATS")]);

    expect(
      screen.getByText("600.00 SATS away from free shipping!")
    ).toBeInTheDocument();
  });

  it("shows free shipping unlocked when the same-currency total reaches the threshold", () => {
    renderNotification(makeShop(50, "USD"), [
      makeItem("a", 30, "USD"),
      makeItem("b", 20, "USD"),
    ]);

    expect(screen.getByText("Free shipping unlocked!")).toBeInTheDocument();
  });
});
