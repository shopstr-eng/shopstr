import { fireEvent, render, screen } from "@testing-library/react";
import { ProductContext } from "@/utils/context/context";
import type { ProductData } from "@/utils/parsers/product-parser-functions";
import type { NostrEvent } from "@/utils/types/types";
import StorefrontProductGrid from "../storefront-product-grid";

jest.mock("@/components/utility-components/product-card", () => ({
  __esModule: true,
  default: ({
    productData,
    href,
  }: {
    productData: ProductData;
    href: string;
  }) => <a href={href}>{productData.title}</a>,
}));

function renderGrid(
  layout: "featured" | "grid" | "list",
  count: number,
  {
    firstHidden = false,
    limit,
    productEvents = [],
    listing = {},
  }: {
    firstHidden?: boolean;
    limit?: number;
    productEvents?: NostrEvent[];
    listing?: Partial<ProductData>;
  } = {}
) {
  const products: ProductData[] = Array.from({ length: count }, (_, index) => ({
    id: String(index + 1),
    title: `Product ${index + 1}`,
    pubkey: "seller",
    createdAt: 0,
    publishedAt: "",
    summary: "",
    images: [],
    categories: [],
    location: "",
    currency: "sats",
    price: 100,
    totalCost: 100,
    visibility: firstHidden && index === 0 ? "hidden" : "on-sale",
    ...listing,
  }));

  render(
    <StorefrontProductGrid
      products={products}
      limit={limit}
      layout={layout}
      colors={{
        primary: "#ffffff",
        secondary: "#000000",
        accent: "#000000",
        background: "#ffffff",
        text: "#000000",
      }}
    />,
    {
      wrapper: ({ children }) => (
        <ProductContext.Provider
          value={{
            productEvents,
            isLoading: false,
            addNewlyCreatedProductEvent: jest.fn(),
            removeDeletedProductEvent: jest.fn(),
          }}
        >
          {children}
        </ProductContext.Provider>
      ),
    }
  );
}

function listingLinks() {
  return screen.getAllByRole("link").map((link) => link.getAttribute("href"));
}

describe("StorefrontProductGrid", () => {
  it.each(["grid", "featured"] as const)(
    "links to this shop's listing in %s layout when another seller uses the same title",
    (layout) => {
      const listing = (id: string, pubkey: string) =>
        ({
          id,
          pubkey,
          kind: 30402,
          tags: [
            ["title", "Product 1"],
            ["price", "100", "sats"],
          ],
        }) as NostrEvent;

      renderGrid(layout, 1, {
        productEvents: [listing("2", "another-seller"), listing("1", "seller")],
      });

      expect(listingLinks()).toEqual(["/listing/Product-1-seller"]);
    }
  );

  // The Featured price used to be the total with shipping, without saying so.
  it.each<[string, Partial<ProductData>]>([
    [
      "20 USD + 15 USD Shipping",
      {
        price: 20,
        currency: "USD",
        shippingType: "Added Cost",
        shippingCost: 15,
        totalCost: 35,
      },
    ],
    [
      "12,345 sats - Free Shipping",
      { price: 12345, shippingType: "Free", totalCost: 12345 },
    ],
    ["No price", { price: undefined, currency: "USD", totalCost: 0 }],
  ])("shows the Featured price as %s, like the cards", (expected, listing) => {
    renderGrid("featured", 1, { listing });
    expect(screen.getByText(expected)).toBeInTheDocument();
  });

  it("applies the featured limit after excluding hidden products", () => {
    renderGrid("featured", 3, { firstHidden: true, limit: 1 });
    expect(listingLinks()).toEqual(["/listing/Product-2"]);
  });

  it.each([25, 49])(
    "shows every product in a %i-product Featured catalog",
    (count) => {
      renderGrid("featured", count);

      for (let firstProduct = 1; firstProduct <= count; firstProduct += 24) {
        const page = Math.ceil(firstProduct / 24);
        if (page > 1) {
          fireEvent.click(
            screen.getByRole("button", { name: `pagination item ${page}` })
          );
        }

        const firstCard = Math.max(2, firstProduct);
        const lastCard = Math.min(firstProduct + 23, count);
        const cards = Array.from(
          { length: lastCard - firstCard + 1 },
          (_, index) => `/listing/Product-${firstCard + index}`
        );
        expect(listingLinks()).toEqual(["/listing/Product-1", ...cards]);
      }
    }
  );

  it.each(["grid", "list"] as const)(
    "shows the first listing on page 2 in %s layout",
    (layout) => {
      renderGrid(layout, 25);

      fireEvent.click(
        screen.getByRole("button", { name: "pagination item 2" })
      );

      expect(listingLinks()).toEqual(["/listing/Product-25"]);
    }
  );
});
