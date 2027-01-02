jest.mock("@/utils/payments/listing-resolution", () => ({
  resolveLatestListing: jest.fn(),
}));
jest.mock("@/utils/payments/server-shipping", () => ({
  convertCartAmountToSats: jest.fn(async (amount: number) => amount),
  fetchShopFreeShippingContent: jest.fn(async () => undefined),
  convertFreeShippingThresholdsToSats: jest.fn(async () => ({})),
}));
jest.mock("@/utils/db/db-service", () => ({
  validateDiscountCode: jest.fn(),
}));

import {
  CartListingsChangedError,
  computeCartPricing,
} from "@/utils/payments/cart-pricing";
import type { NostrEvent } from "@/utils/types/types";
import { PricingValidationError } from "@/utils/payments/listing-pricing";
import { resolveLatestListing } from "@/utils/payments/listing-resolution";
import type { ProductData } from "@/utils/parsers/product-parser-functions";

const mockedResolveLatestListing = resolveLatestListing as jest.MockedFunction<
  typeof resolveLatestListing
>;

const makeProduct = (overrides: Partial<ProductData> = {}): ProductData => ({
  id: "latest-event-id",
  pubkey: "seller-pubkey",
  createdAt: 1700000000,
  title: "Test Coffee",
  summary: "Fresh roast",
  publishedAt: "1700000000",
  images: [],
  categories: [],
  location: "US",
  price: 1000,
  currency: "sats",
  totalCost: 1000,
  shippingType: "Free",
  shippingCost: 0,
  stock: 5,
  d: "coffee-d-tag",
  ...overrides,
});

describe("computeCartPricing duplicate replaceable listing guard", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("rejects distinct client event IDs that resolve to the same latest listing", async () => {
    const latest = makeProduct({ id: "latest-event-id", stock: 5 });
    mockedResolveLatestListing.mockResolvedValue(latest);

    await expect(
      computeCartPricing(
        {
          items: [
            { productId: "older-event-id", quantity: 4 },
            { productId: "latest-event-id", quantity: 4 },
          ],
          formType: "shipping",
        },
        { requireCurrentListings: false }
      )
    ).rejects.toThrow(
      new PricingValidationError("Cart contains duplicate products")
    );
  });

  it("rejects two older event IDs that both resolve to the same replaceable listing", async () => {
    const latest = makeProduct({ id: "latest-event-id", stock: 10 });
    mockedResolveLatestListing.mockResolvedValue(latest);

    await expect(
      computeCartPricing({
        items: [
          { productId: "older-event-id-1", quantity: 2 },
          { productId: "older-event-id-2", quantity: 3 },
        ],
        formType: "shipping",
      })
    ).rejects.toThrow(
      new PricingValidationError("Cart contains duplicate products")
    );
  });

  describe.each([
    {
      name: "an old copy and the latest copy",
      productIds: ["old", "latest-event-id"],
      staleIds: ["old"],
    },
    {
      name: "two old copies",
      productIds: ["old1", "old2"],
      staleIds: ["old1", "old2"],
    },
  ])("with requireCurrentListings and $name", ({ productIds, staleIds }) => {
    it("returns the listing updates so the buyer can review the cart", async () => {
      const event: NostrEvent = {
        id: "latest-event-id",
        pubkey: "seller-pubkey",
        created_at: 1700000000,
        kind: 30402,
        content: "",
        sig: "sig",
        tags: [["d", "coffee-d-tag"]],
      };
      mockedResolveLatestListing.mockResolvedValue(
        makeProduct({ rawEvent: event })
      );

      const error: unknown = await computeCartPricing(
        {
          items: productIds.map((productId) => ({ productId, quantity: 1 })),
          formType: "shipping",
        },
        { requireCurrentListings: true }
      ).then(
        () => undefined,
        (reason: unknown) => reason
      );

      expect(error).toBeInstanceOf(CartListingsChangedError);
      expect((error as CartListingsChangedError).updates).toEqual(
        staleIds.map((productId) => ({ productId, event }))
      );
    });
  });

  it("prices distinct listings normally when they resolve to different latest IDs", async () => {
    const coffee = makeProduct({ id: "coffee-latest", price: 1000 });
    const tea = makeProduct({ id: "tea-latest", d: "tea-d-tag", price: 750 });
    mockedResolveLatestListing.mockImplementation(async (id: string) =>
      id === "coffee-old" ? coffee : tea
    );

    const result = await computeCartPricing({
      items: [
        { productId: "coffee-old", quantity: 2 },
        { productId: "tea-latest", quantity: 1 },
      ],
      formType: "shipping",
    });

    expect(result).toEqual({
      amount: 2750,
      breakdown: {
        "coffee-latest": 2000,
        "tea-latest": 750,
      },
      appliedDiscounts: {},
    });
  });
});
