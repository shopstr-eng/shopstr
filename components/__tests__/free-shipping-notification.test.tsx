import { render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { getSatoshiValue } from "@getalby/lightning-tools";
import FreeShippingNotification from "../free-shipping-notification";
import { ShopProfile } from "@/utils/types/types";
import { ProductData } from "@/utils/parsers/product-parser-functions";

jest.mock("@getalby/lightning-tools", () => ({
  getSatoshiValue: jest.fn(),
}));

const mockGetSatoshiValue = getSatoshiValue as jest.MockedFunction<
  typeof getSatoshiValue
>;

const SELLER = "seller-pubkey";
const SATS_PER_USD = 1000;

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

const makeItem = (
  id: string,
  price: number,
  currency: string,
  selectedQuantity?: number
) =>
  ({
    id,
    pubkey: SELLER,
    price,
    currency,
    selectedQuantity,
  }) as unknown as ProductData;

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
  beforeEach(() => {
    mockGetSatoshiValue.mockReset();
    mockGetSatoshiValue.mockImplementation(
      async ({ amount }) => Number(amount) * SATS_PER_USD
    );
  });

  it("shows the amount left for a USD threshold when the items are in sats", async () => {
    renderNotification(makeShop(50, "USD"), [makeItem("a", 10000, "SATS", 2)]);

    expect(
      await screen.findByText("30.00 USD away from free shipping!")
    ).toBeInTheDocument();
    expect(mockGetSatoshiValue).toHaveBeenCalledWith({
      amount: 50,
      currency: "USD",
    });
  });

  it("unlocks free shipping when sats items reach a USD threshold", async () => {
    renderNotification(makeShop(50, "USD"), [makeItem("a", 30000, "SATS", 2)]);

    expect(
      await screen.findByText("Free shipping unlocked!")
    ).toBeInTheDocument();
  });

  it("does not show a seller whose threshold could not be converted", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    mockGetSatoshiValue.mockRejectedValue(new Error("rate unavailable"));

    renderNotification(makeShop(50, "USD"), [makeItem("a", 90000, "SATS")]);

    await waitFor(() => expect(warn).toHaveBeenCalled());
    expect(
      screen.queryByText("Free Shipping Progress")
    ).not.toBeInTheDocument();
    warn.mockRestore();
  });

  it("shows the amount left in the threshold currency without a dollar sign", () => {
    renderNotification(makeShop(1000, "SATS"), [makeItem("a", 400, "SATS")]);

    expect(
      screen.getByText("600.00 SATS away from free shipping!")
    ).toBeInTheDocument();
    expect(mockGetSatoshiValue).not.toHaveBeenCalled();
  });

  it("shows free shipping unlocked when the same-currency total reaches the threshold", () => {
    renderNotification(makeShop(50, "USD"), [
      makeItem("a", 30, "USD"),
      makeItem("b", 20, "USD"),
    ]);

    expect(screen.getByText("Free shipping unlocked!")).toBeInTheDocument();
  });

  it("counts the selected quantity of each item", () => {
    renderNotification(makeShop(50, "USD"), [makeItem("a", 20, "USD", 3)]);

    expect(screen.getByText("Free shipping unlocked!")).toBeInTheDocument();
  });
});
