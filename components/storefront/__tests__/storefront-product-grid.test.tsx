import { fireEvent, render, screen } from "@testing-library/react";
import type { ProductData } from "@/utils/parsers/product-parser-functions";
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

function renderGrid(layout: "featured" | "grid" | "list", count: number) {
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
  }));

  render(
    <StorefrontProductGrid
      products={products}
      layout={layout}
      colors={{
        primary: "#ffffff",
        secondary: "#000000",
        accent: "#000000",
        background: "#ffffff",
        text: "#000000",
      }}
    />
  );
}

function listingLinks() {
  return screen.getAllByRole("link").map((link) => link.getAttribute("href"));
}

describe("StorefrontProductGrid", () => {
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
