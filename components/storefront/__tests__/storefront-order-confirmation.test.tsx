import React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";

import StorefrontOrderConfirmation from "../storefront-order-confirmation";
import { ProductContext } from "@/utils/context/context";
import { SignerContext } from "@/components/utility-components/nostr-context-provider";
import type { NostrEvent } from "@/utils/types/types";

const mockPush = jest.fn();

jest.mock("next/router", () => ({
  useRouter: jest.fn(() => ({
    push: mockPush,
  })),
}));

jest.mock("@/components/utility-components/product-card", () => ({
  __esModule: true,
  default: ({ productData }: { productData: { title: string } }) => (
    <div data-testid="recommendation">{productData.title}</div>
  ),
}));

const shopPubkey = "a".repeat(64);

const listing = (title: string, extraTags: string[][] = []): NostrEvent => ({
  id: title,
  pubkey: shopPubkey,
  created_at: 1700000000,
  kind: 30402,
  tags: [
    ["d", title],
    ["title", title],
    ["image", "https://example.com/item.png"],
    ["price", "10", "USD"],
    ...extraTags,
  ],
  content: "",
  sig: "sig",
});

describe("StorefrontOrderConfirmation", () => {
  const productContextValue = {
    productEvents: [],
    isLoading: false,
    addNewlyCreatedProductEvent: jest.fn(),
    removeDeletedProductEvent: jest.fn(),
  };

  const signerContextValue = {
    signer: undefined,
    isLoggedIn: false,
    isAuthStateResolved: true,
    pubkey: "",
    npub: "",
    newSigner: {},
  };

  const baseProps = {
    colors: {
      primary: "#111111",
      secondary: "#222222",
      accent: "#333333",
      background: "#ffffff",
      text: "#000000",
    },
    shopName: "Test Shop",
    shopSlug: "test-shop",
    shopPubkey: "seller-pubkey",
  };

  beforeEach(() => {
    jest.clearAllMocks();
    sessionStorage.clear();
  });

  test("consumes orderSummary once and does not redirect under StrictMode", async () => {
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
      <React.StrictMode>
        <SignerContext.Provider value={signerContextValue as any}>
          <ProductContext.Provider value={productContextValue}>
            <StorefrontOrderConfirmation {...baseProps} />
          </ProductContext.Provider>
        </SignerContext.Provider>
      </React.StrictMode>
    );

    expect(await screen.findByText("Order Confirmed!")).toBeInTheDocument();

    await waitFor(() => {
      expect(sessionStorage.getItem("orderSummary")).toBeNull();
      expect(mockPush).not.toHaveBeenCalled();
    });
  });

  test("redirects back to the shop when orderSummary is invalid", async () => {
    sessionStorage.setItem("orderSummary", "{invalid-json");

    render(
      <SignerContext.Provider value={signerContextValue as any}>
        <ProductContext.Provider value={productContextValue}>
          <StorefrontOrderConfirmation {...baseProps} />
        </ProductContext.Provider>
      </SignerContext.Provider>
    );

    await waitFor(() => {
      expect(mockPush).toHaveBeenCalledWith("/shop/test-shop");
    });
  });

  it.each([
    ["hidden", ["visibility", "hidden"]],
    ["sold", ["status", "sold"]],
    ["expired", ["valid_until", "1700000001"]],
  ])("does not recommend a listing that is %s", async (_reason, tag) => {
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
      <SignerContext.Provider value={signerContextValue as any}>
        <ProductContext.Provider
          value={{
            ...productContextValue,
            productEvents: [listing("Public Tea"), listing("Excluded", [tag])],
          }}
        >
          <StorefrontOrderConfirmation {...baseProps} shopPubkey={shopPubkey} />
        </ProductContext.Provider>
      </SignerContext.Provider>
    );

    expect(await screen.findByText("Public Tea")).toBeInTheDocument();
    expect(screen.getAllByTestId("recommendation")).toHaveLength(1);
  });

  it("recommends a content-warning listing so it can be shown blurred", async () => {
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
      <SignerContext.Provider value={signerContextValue as any}>
        <ProductContext.Provider
          value={{
            ...productContextValue,
            productEvents: [
              listing("Public Tea"),
              listing("Excluded", [["content-warning", "sensitive"]]),
            ],
          }}
        >
          <StorefrontOrderConfirmation {...baseProps} shopPubkey={shopPubkey} />
        </ProductContext.Provider>
      </SignerContext.Provider>
    );

    expect(await screen.findByText("Public Tea")).toBeInTheDocument();
    expect(screen.getByText("Excluded")).toBeInTheDocument();
    expect(screen.getAllByTestId("recommendation")).toHaveLength(2);
  });
});
