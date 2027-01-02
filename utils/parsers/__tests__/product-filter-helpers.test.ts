import {
  productSatisfiesCategoryFilter,
  productSatisfiesLocationFilter,
  productSatisfiesPriceFilter,
  productSatisfiesSearchFilter,
  productSatisfiesAllFilters,
  sortProducts,
  getMyListingStatus,
  countMyListingsByStatus,
  productMatchesStatusFilter,
} from "../product-filter-helpers";
import { ProductData } from "../product-parser-functions";
import { nip19 } from "nostr-tools";

jest.mock("nostr-tools", () => ({
  nip19: {
    decode: jest.fn(),
  },
}));

const mockedNip19Decode = nip19.decode as jest.Mock;

describe("product-filter-helpers", () => {
  const mockProduct: ProductData = {
    id: "test-id",
    pubkey: "test-pubkey",
    createdAt: 12345678,
    title: "Eco Friendly Water Bottle",
    summary: "A sustainable way to stay hydrated.",
    publishedAt: "2023-01-01",
    images: ["img1.jpg"],
    categories: ["Outdoors", "Sustainable"],
    location: "San Francisco",
    price: 25.0,
    currency: "USD",
    totalCost: 25.0,
    d: "bottle-identifier",
  };

  describe("productSatisfiesCategoryFilter", () => {
    it("should return true if no categories are selected", () => {
      expect(productSatisfiesCategoryFilter(mockProduct, new Set())).toBe(true);
    });

    it("should return true if product matches a selected category (case-insensitive)", () => {
      expect(
        productSatisfiesCategoryFilter(mockProduct, new Set(["outdoors"]))
      ).toBe(true);
    });

    it("should return true if product matches any of the selected categories", () => {
      expect(
        productSatisfiesCategoryFilter(
          mockProduct,
          new Set(["Gadgets", "Sustainable"])
        )
      ).toBe(true);
    });

    it("should return false if product matches none of the selected categories", () => {
      expect(
        productSatisfiesCategoryFilter(mockProduct, new Set(["Electronics"]))
      ).toBe(false);
    });

    it.each([
      ["Art", "Smart Home"],
      ["Art", "Party"],
      ["Home", "Homemade"],
      ["Pets", "Carpets"],
    ])("should not match %s inside the category %s", (selected, category) => {
      expect(
        productSatisfiesCategoryFilter(
          { ...mockProduct, categories: [category] },
          new Set([selected])
        )
      ).toBe(false);
    });

    it("should ignore spaces around a category", () => {
      expect(
        productSatisfiesCategoryFilter(
          { ...mockProduct, categories: [" Art "] },
          new Set(["art"])
        )
      ).toBe(true);
    });

    it("should handle special regex characters in category names correctly", () => {
      const productWithSpecialCategory = {
        ...mockProduct,
        categories: ["A.B", "C*D", "E(F)"],
      };
      expect(
        productSatisfiesCategoryFilter(
          productWithSpecialCategory,
          new Set(["A.B"])
        )
      ).toBe(true);
      expect(
        productSatisfiesCategoryFilter(
          productWithSpecialCategory,
          new Set(["C*D"])
        )
      ).toBe(true);
      expect(
        productSatisfiesCategoryFilter(
          productWithSpecialCategory,
          new Set(["E(F)"])
        )
      ).toBe(true);
    });
  });

  describe("productSatisfiesLocationFilter", () => {
    it("should return true if no location is selected", () => {
      expect(productSatisfiesLocationFilter(mockProduct, "")).toBe(true);
    });

    it("should return true if location matches", () => {
      expect(productSatisfiesLocationFilter(mockProduct, "San Francisco")).toBe(
        true
      );
    });

    it("should return false if location does not match", () => {
      expect(productSatisfiesLocationFilter(mockProduct, "New York")).toBe(
        false
      );
    });
  });

  describe("productSatisfiesSearchFilter", () => {
    beforeEach(() => {
      mockedNip19Decode.mockReset();
    });

    it("should return true if search is empty", () => {
      expect(productSatisfiesSearchFilter(mockProduct, "  ")).toBe(true);
    });

    it("should return false when the product has no title", () => {
      expect(
        productSatisfiesSearchFilter({ ...mockProduct, title: "" }, "bottle")
      ).toBe(false);
    });

    it("should match a valid naddr search when identifier and pubkey align", () => {
      mockedNip19Decode.mockReturnValue({
        type: "naddr",
        data: {
          identifier: "bottle-identifier",
          pubkey: "test-pubkey",
        },
      });

      expect(productSatisfiesSearchFilter(mockProduct, "naddr1valid")).toBe(
        true
      );
    });

    it("should return false for a decoded naddr that does not match the product", () => {
      mockedNip19Decode.mockReturnValue({
        type: "naddr",
        data: {
          identifier: "different-identifier",
          pubkey: "different-pubkey",
        },
      });

      expect(productSatisfiesSearchFilter(mockProduct, "naddr1valid")).toBe(
        false
      );
    });

    it("should return false when an naddr search decodes to the wrong Nip-19 type", () => {
      mockedNip19Decode.mockReturnValue({
        type: "npub",
        data: "test-pubkey",
      });

      expect(productSatisfiesSearchFilter(mockProduct, "naddr1valid")).toBe(
        false
      );
    });

    it("should match a valid npub search when the pubkey aligns", () => {
      mockedNip19Decode.mockReturnValue({
        type: "npub",
        data: "test-pubkey",
      });

      expect(productSatisfiesSearchFilter(mockProduct, "npub1valid")).toBe(
        true
      );
    });

    it("should return false for a decoded npub that does not match the product", () => {
      mockedNip19Decode.mockReturnValue({
        type: "npub",
        data: "different-pubkey",
      });

      expect(productSatisfiesSearchFilter(mockProduct, "npub1valid")).toBe(
        false
      );
    });

    it("should return false when an npub search decodes to the wrong Nip-19 type", () => {
      mockedNip19Decode.mockReturnValue({
        type: "naddr",
        data: {
          identifier: "bottle-identifier",
          pubkey: "test-pubkey",
        },
      });

      expect(productSatisfiesSearchFilter(mockProduct, "npub1valid")).toBe(
        false
      );
    });

    it("should match text in title (case-insensitive)", () => {
      expect(productSatisfiesSearchFilter(mockProduct, "bottle")).toBe(true);
      expect(productSatisfiesSearchFilter(mockProduct, "ECO")).toBe(true);
    });

    it("should match text in summary", () => {
      expect(productSatisfiesSearchFilter(mockProduct, "hydrated")).toBe(true);
    });

    it("should return false when the summary is empty and the title does not match", () => {
      const productWithoutSummary = {
        ...mockProduct,
        summary: "",
      };

      expect(
        productSatisfiesSearchFilter(productWithoutSummary, "hydrated")
      ).toBe(false);
    });

    it("should match by exact numeric price", () => {
      expect(productSatisfiesSearchFilter(mockProduct, "25")).toBe(true);
    });

    // parseFloat read "3d printer" as 3, matching every listing priced 3.
    it.each(["3d printer", "3 pack", "3x", "3.5mm cable"])(
      "does not treat the text query %s as a price",
      (query) => {
        const listing = {
          ...mockProduct,
          price: query.startsWith("3.5") ? 3.5 : 3,
        };
        expect(productSatisfiesSearchFilter(listing, query)).toBe(false);
      }
    );

    it.each(["25", "25.00", " 25 ", "25 usd", "25 USD", "25USD"])(
      "matches the price for %s",
      (query) => {
        expect(productSatisfiesSearchFilter(mockProduct, query)).toBe(true);
      }
    );

    it.each([
      ["25 sats", "SAT"],
      ["25 sat", "sats"],
      ["25 SATS", "sats"],
    ])("matches %s against a listing priced in %s", (query, currency) => {
      expect(
        productSatisfiesSearchFilter({ ...mockProduct, currency }, query)
      ).toBe(true);
    });

    it("does not match a price given in another currency", () => {
      expect(productSatisfiesSearchFilter(mockProduct, "25 eur")).toBe(false);
    });

    it("should return false if price is not an exact match", () => {
      expect(productSatisfiesSearchFilter(mockProduct, "25.0001")).toBe(false);
      expect(productSatisfiesSearchFilter(mockProduct, "24.9999")).toBe(false);
      expect(productSatisfiesSearchFilter(mockProduct, "25.01")).toBe(false);
    });

    it("should return false if no match found", () => {
      expect(productSatisfiesSearchFilter(mockProduct, "smartphone")).toBe(
        false
      );
    });

    it("should handle regex special characters in search", () => {
      const productWithSpecialChars = {
        ...mockProduct,
        title: "Phone (v2) [Refurbished]",
      };
      expect(
        productSatisfiesSearchFilter(productWithSpecialChars, "(v2)")
      ).toBe(true);
      expect(
        productSatisfiesSearchFilter(productWithSpecialChars, "[Refurbished]")
      ).toBe(true);
    });

    it("should still use plain-text matching for non-bech32 searches containing npub/naddr text", () => {
      const productWithNostrTerms = {
        ...mockProduct,
        title: "npub guide",
        summary: "how to read an naddr reference",
      };
      expect(
        productSatisfiesSearchFilter(productWithNostrTerms, "npub guide")
      ).toBe(true);
      expect(
        productSatisfiesSearchFilter(productWithNostrTerms, "naddr reference")
      ).toBe(true);
    });

    // Note: Nip-19 decoding (naddr/npub) is handled by nostr-tools.
    // In a full integration test we would use real naddr strings.
    // Here we're mainly testing that the logic reaches the decode block.
    it("should return false for invalid naddr/npub strings instead of crashing", () => {
      expect(productSatisfiesSearchFilter(mockProduct, "naddr1invalid")).toBe(
        false
      );
      expect(productSatisfiesSearchFilter(mockProduct, "npub1invalid")).toBe(
        false
      );
    });

    it("should return false when the search regex construction throws", () => {
      const originalRegExp = globalThis.RegExp;
      const throwingRegExp = jest.fn(() => {
        throw new Error("regex failure");
      }) as unknown as typeof RegExp;

      globalThis.RegExp = throwingRegExp;

      try {
        expect(productSatisfiesSearchFilter(mockProduct, "bottle")).toBe(false);
      } finally {
        globalThis.RegExp = originalRegExp;
      }
    });
  });

  describe("productSatisfiesPriceFilter", () => {
    it("should return true when the product price is at least 1", () => {
      expect(productSatisfiesPriceFilter({ ...mockProduct, price: 1 })).toBe(
        true
      );
      expect(productSatisfiesPriceFilter({ ...mockProduct, price: 25 })).toBe(
        true
      );
    });

    it("should return false when the product price is below 1", () => {
      expect(productSatisfiesPriceFilter({ ...mockProduct, price: 0.99 })).toBe(
        false
      );
      expect(productSatisfiesPriceFilter({ ...mockProduct, price: 0 })).toBe(
        false
      );
    });
  });

  describe("productSatisfiesAllFilters", () => {
    it("should return true if all filters match", () => {
      const filters = {
        selectedCategories: new Set(["Outdoors"]),
        selectedLocation: "San Francisco",
        selectedSearch: "bottle",
      };
      expect(productSatisfiesAllFilters(mockProduct, filters)).toBe(true);
    });

    it("should return false if any filter fails", () => {
      const filters = {
        selectedCategories: new Set(["Outdoors"]),
        selectedLocation: "New York", // Fails
        selectedSearch: "bottle",
      };
      expect(productSatisfiesAllFilters(mockProduct, filters)).toBe(false);
    });

    it("should return false if the product price is below 1", () => {
      const filters = {
        selectedCategories: new Set(["Outdoors"]),
        selectedLocation: "San Francisco",
        selectedSearch: "bottle",
      };
      expect(
        productSatisfiesAllFilters({ ...mockProduct, price: 0 }, filters)
      ).toBe(false);
    });

    it("should match seller profile and shop names while ignoring unverified nip05", () => {
      const sellerContext = {
        profileData: new Map([
          [
            "test-pubkey",
            {
              content: {
                name: "alice_btc",
                display_name: "Alice Merchant",
                nip05: "alice@shopstr.market",
              },
              nip05Verified: true,
            },
          ],
          [
            "unverified-pubkey",
            {
              content: { name: "bob", nip05: "spoof@shopstr.market" },
              nip05Verified: false,
            },
          ],
        ]),
        shopData: new Map([
          ["test-pubkey", { content: { name: "Bitcoin Roasters" } }],
        ]),
      };

      expect(
        productSatisfiesSearchFilter(mockProduct, "ALICE_BTC", sellerContext)
      ).toBe(true);
      expect(
        productSatisfiesSearchFilter(mockProduct, "merchant", sellerContext)
      ).toBe(true);
      expect(
        productSatisfiesSearchFilter(
          mockProduct,
          "alice@shopstr.market",
          sellerContext
        )
      ).toBe(true);
      expect(
        productSatisfiesSearchFilter(mockProduct, "roasters", sellerContext)
      ).toBe(true);
      expect(
        productSatisfiesSearchFilter(
          { ...mockProduct, pubkey: "unverified-pubkey" },
          "spoof@shopstr.market",
          sellerContext
        )
      ).toBe(false);
      expect(
        productSatisfiesAllFilters(mockProduct, {
          selectedCategories: new Set(["Outdoors"]),
          selectedLocation: "San Francisco",
          selectedSearch: "roasters",
          sellerContext,
        })
      ).toBe(true);
    });
  });

  describe("sortProducts", () => {
    const items: ProductData[] = [
      {
        ...mockProduct,
        id: "a",
        title: "Zebra Mug",
        price: 50,
        createdAt: 100,
      },
      {
        ...mockProduct,
        id: "b",
        title: "Alpha Hat",
        price: 10,
        createdAt: 300,
      },
      {
        ...mockProduct,
        id: "c",
        title: "Mango Tee",
        price: 50,
        createdAt: 200,
      },
    ];

    it("sorts by newest and oldest without mutating the input array", () => {
      const originalIds = items.map((i) => i.id);
      expect(sortProducts(items, "newest").map((i) => i.id)).toEqual([
        "b",
        "c",
        "a",
      ]);
      expect(sortProducts(items, "oldest").map((i) => i.id)).toEqual([
        "a",
        "c",
        "b",
      ]);
      expect(items.map((i) => i.id)).toEqual(originalIds);
    });

    it("sorts by price-asc, price-desc (breaking ties by newest), and title-asc", () => {
      expect(sortProducts(items, "price-asc").map((i) => i.id)).toEqual([
        "b",
        "c",
        "a",
      ]);
      expect(sortProducts(items, "price-desc").map((i) => i.id)).toEqual([
        "c",
        "a",
        "b",
      ]);
      expect(sortProducts(items, "title-asc").map((i) => i.id)).toEqual([
        "b",
        "c",
        "a",
      ]);
    });

    it("normalizes mixed currencies to satoshis before comparing prices", () => {
      const mixedCurrencyItems: ProductData[] = [
        { ...mockProduct, id: "usd", price: 50, currency: "USD" }, // 50,000 sats at 1000 sats/USD
        { ...mockProduct, id: "sats", price: 1000, currency: "sats" }, // 1,000 sats
        { ...mockProduct, id: "btc", price: 0.002, currency: "BTC" }, // 200,000 sats
      ];

      expect(
        sortProducts(mixedCurrencyItems, "price-asc", { USD: 1000 }).map(
          (i) => i.id
        )
      ).toEqual(["sats", "usd", "btc"]);
      expect(
        sortProducts(mixedCurrencyItems, "price-desc", { USD: 1000 }).map(
          (i) => i.id
        )
      ).toEqual(["btc", "usd", "sats"]);
    });

    it("keeps each currency in price order when its rate is missing", () => {
      const unratedItems: ProductData[] = [
        {
          ...mockProduct,
          id: "usd20",
          price: 20,
          currency: "USD",
          createdAt: 300,
        },
        {
          ...mockProduct,
          id: "eur15",
          price: 15,
          currency: "EUR",
          createdAt: 200,
        },
        {
          ...mockProduct,
          id: "usd10",
          price: 10,
          currency: "USD",
          createdAt: 100,
        },
      ];

      expect(sortProducts(unratedItems, "price-asc").map((i) => i.id)).toEqual([
        "eur15",
        "usd10",
        "usd20",
      ]);
      expect(sortProducts(unratedItems, "price-desc").map((i) => i.id)).toEqual(
        ["eur15", "usd20", "usd10"]
      );
    });
  });

  describe("my-listings status helpers", () => {
    const NOW = 1_750_000_000;
    const activeItem: ProductData = {
      ...mockProduct,
      id: "active-1",
      status: "active",
      visibility: "on-sale",
      expiration: NOW + 3600,
    };
    const soldItem: ProductData = {
      ...mockProduct,
      id: "sold-1",
      status: "sold",
      visibility: "on-sale",
      expiration: NOW - 10,
    };
    const hiddenItem: ProductData = {
      ...mockProduct,
      id: "hidden-1",
      status: "active",
      visibility: "hidden",
    };
    const outdatedItem: ProductData = {
      ...mockProduct,
      id: "outdated-1",
      status: "active",
      visibility: "on-sale",
      expiration: NOW - 10,
    };

    it("classifies listings and counts mutually exclusive status buckets", () => {
      const catalog = [activeItem, soldItem, hiddenItem, outdatedItem];
      expect(getMyListingStatus(activeItem, NOW)).toBe("active");
      expect(getMyListingStatus(soldItem, NOW)).toBe("sold");
      expect(getMyListingStatus(hiddenItem, NOW)).toBe("hidden");
      expect(getMyListingStatus(outdatedItem, NOW)).toBe("outdated");

      expect(countMyListingsByStatus(catalog, NOW)).toEqual({
        all: 4,
        active: 1,
        sold: 1,
        hidden: 1,
        outdated: 1,
      });

      expect(productMatchesStatusFilter(activeItem, "all", NOW)).toBe(true);
      expect(productMatchesStatusFilter(outdatedItem, "outdated", NOW)).toBe(
        true
      );
      expect(productMatchesStatusFilter(hiddenItem, "active", NOW)).toBe(false);
    });
  });
});
