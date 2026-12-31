import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";

import OrderSummary from "@/pages/order-summary";
import { ProductContext } from "@/utils/context/context";
import type { NostrEvent } from "@/utils/types/types";

jest.mock("next/router", () => ({
  useRouter: jest.fn(() => ({ push: jest.fn() })),
}));

jest.mock("@/components/utility-components/protected-route", () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

jest.mock("@/components/storefront/storefront-theme-wrapper", () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

jest.mock("@/components/utility-components/product-card", () => ({
  __esModule: true,
  default: ({ productData }: { productData: { title: string } }) => (
    <div data-testid="recommendation">{productData.title}</div>
  ),
}));

const listing = (
  title: string,
  extraTags: string[][] = [],
  price = "10"
): NostrEvent => ({
  id: title,
  pubkey: "a".repeat(64),
  created_at: 1700000000,
  kind: 30402,
  tags: [
    ["d", title],
    ["title", title],
    ["image", "https://example.com/item.png"],
    ["price", price, "USD"],
    ...extraTags,
  ],
  content: "",
  sig: "sig",
});

const renderSummary = (productEvents: NostrEvent[]) => {
  sessionStorage.setItem(
    "orderSummary",
    JSON.stringify({
      productTitle: "Coffee Beans",
      productImage: "https://example.com/coffee.png",
      amount: "2500",
      currency: "sats",
      paymentMethod: "lightning",
      orderId: "order_12345678",
    })
  );

  render(
    <ProductContext.Provider
      value={{
        productEvents,
        isLoading: false,
        addNewlyCreatedProductEvent: jest.fn(),
        removeDeletedProductEvent: jest.fn(),
      }}
    >
      <OrderSummary />
    </ProductContext.Provider>
  );
};

describe("OrderSummary recommendations", () => {
  beforeEach(() => sessionStorage.clear());

  it.each([
    ["hidden", listing("Excluded", [["visibility", "hidden"]])],
    ["sold", listing("Excluded", [["status", "sold"]])],
    ["expired", listing("Excluded", [["valid_until", "1700000001"]])],
    ["below the minimum price", listing("Excluded", [], "0.5")],
  ])("leaves out a listing that is %s", async (_reason, excluded) => {
    renderSummary([listing("Public Tea"), excluded]);

    expect(await screen.findByText("Public Tea")).toBeInTheDocument();
    expect(screen.getAllByTestId("recommendation")).toHaveLength(1);
  });

  it("recommends a content-warning listing so it can be shown blurred", async () => {
    renderSummary([
      listing("Public Tea"),
      listing("Excluded", [["content-warning", "sensitive"]]),
    ]);

    expect(await screen.findByText("Public Tea")).toBeInTheDocument();
    expect(screen.getByText("Excluded")).toBeInTheDocument();
    expect(screen.getAllByTestId("recommendation")).toHaveLength(2);
  });
});
