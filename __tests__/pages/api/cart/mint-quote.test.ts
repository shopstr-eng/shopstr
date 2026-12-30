import type { NextApiRequest, NextApiResponse } from "next";

const fetchProductByIdFromDbMock = jest.fn();
const fetchProductByDTagAndPubkeyMock = jest.fn();
const fetchShopProfileByPubkeyFromDbMock = jest.fn();
const validateDiscountCodeMock = jest.fn();
const createMintQuoteBolt11Mock = jest.fn();
const loadMintMock = jest.fn();
const getSatoshiValueMock = jest.fn();
var mockCashuMint: jest.Mock;

jest.mock("@/utils/db/db-service", () => {
  class DatabaseUnavailableError extends Error {
    constructor(message = "Database unavailable") {
      super(message);
      this.name = "DatabaseUnavailableError";
    }
  }
  return {
    DatabaseUnavailableError,
    fetchProductByDTagAndPubkey: (...args: unknown[]) =>
      fetchProductByDTagAndPubkeyMock(...args),
    fetchProductByIdFromDb: (...args: unknown[]) =>
      fetchProductByIdFromDbMock(...args),
    fetchShopProfileByPubkeyFromDb: (...args: unknown[]) =>
      fetchShopProfileByPubkeyFromDbMock(...args),
    validateDiscountCode: (...args: unknown[]) =>
      validateDiscountCodeMock(...args),
  };
});

jest.mock("@getalby/lightning-tools", () => ({
  getSatoshiValue: (...args: unknown[]) => getSatoshiValueMock(...args),
}));

jest.mock("@cashu/cashu-ts", () => {
  mockCashuMint = jest.fn().mockImplementation((url: string) => ({ url }));
  class HttpResponseError extends Error {}
  class RateLimitError extends Error {}
  return {
    Mint: mockCashuMint,
    Wallet: jest.fn().mockImplementation(() => ({
      loadMint: (...args: unknown[]) => loadMintMock(...args),
      createMintQuoteBolt11: (...args: unknown[]) =>
        createMintQuoteBolt11Mock(...args),
    })),
    HttpResponseError,
    RateLimitError,
  };
});

import handler from "@/pages/api/cart/mint-quote";
import { DatabaseUnavailableError } from "@/utils/db/db-service";
import { __resetRateLimitBuckets } from "@/utils/rate-limit";

function createResponse() {
  return {
    statusCode: 200,
    jsonBody: undefined as any,
    headers: {} as Record<string, string>,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.jsonBody = payload;
      return this;
    },
    setHeader(name: string, value: string) {
      this.headers[name] = value;
      return this;
    },
  };
}

function createRequest(body: unknown): NextApiRequest {
  return {
    method: "POST",
    headers: {},
    socket: { remoteAddress: "8.8.8.8" },
    body,
  } as NextApiRequest;
}

function makeProductEvent({
  id,
  pubkey,
  dTag,
  price,
  shippingType,
  shippingCost,
  extraTags = [],
}: {
  id: string;
  pubkey: string;
  dTag: string;
  price: number;
  shippingType: string;
  shippingCost?: number;
  extraTags?: string[][];
}) {
  const shippingTag =
    shippingCost !== undefined
      ? ["shipping", shippingType, String(shippingCost), "sats"]
      : ["shipping", shippingType, "0", "sats"];
  return {
    id,
    pubkey,
    created_at: 1,
    kind: 30402,
    content: "",
    sig: "sig",
    tags: [
      ["title", `Product ${id}`],
      ["d", dTag],
      ["price", String(price), "sats"],
      shippingTag,
      ...extraTags,
    ],
  };
}

const productA = makeProductEvent({
  id: "prod-a",
  pubkey: "seller-1",
  dTag: "d-a",
  price: 100,
  shippingType: "Added Cost",
  shippingCost: 10,
});
const productB = makeProductEvent({
  id: "prod-b",
  pubkey: "seller-1",
  dTag: "d-b",
  price: 200,
  shippingType: "Free",
});
const productC = makeProductEvent({
  id: "prod-c",
  pubkey: "seller-2",
  dTag: "d-c",
  price: 50,
  shippingType: "Free/Pickup",
});

// A "Free" listing whose shipping tag still carries a cost.
const productD = makeProductEvent({
  id: "prod-d",
  pubkey: "seller-2",
  dTag: "d-d",
  price: 70,
  shippingType: "Free",
  shippingCost: 30,
});

const eventsById: Record<string, unknown> = {
  "prod-a": productA,
  "prod-b": productB,
  "prod-c": productC,
  "prod-d": productD,
};
const eventsByDTag: Record<string, unknown> = {
  "d-a": productA,
  "d-b": productB,
  "d-c": productC,
  "d-d": productD,
};

describe("/api/cart/mint-quote", () => {
  beforeEach(() => {
    fetchProductByIdFromDbMock.mockReset();
    fetchProductByDTagAndPubkeyMock.mockReset();
    fetchShopProfileByPubkeyFromDbMock.mockReset();
    validateDiscountCodeMock.mockReset();
    createMintQuoteBolt11Mock.mockReset();
    loadMintMock.mockReset();
    getSatoshiValueMock.mockReset();
    mockCashuMint.mockClear();
    __resetRateLimitBuckets();

    fetchProductByIdFromDbMock.mockImplementation(async (id: string) =>
      eventsById[id] ? eventsById[id] : null
    );
    fetchProductByDTagAndPubkeyMock.mockImplementation(
      async (dTag: string) => eventsByDTag[dTag] ?? null
    );
    fetchShopProfileByPubkeyFromDbMock.mockResolvedValue(null);
    validateDiscountCodeMock.mockResolvedValue({ valid: false });
    createMintQuoteBolt11Mock.mockResolvedValue({
      request: "lnbc-cart",
      quote: "quote-cart",
    });
    loadMintMock.mockResolvedValue(undefined);
  });

  describe("stock limits", () => {
    async function quoteLimitedListing(
      stockTags: string[][],
      item: Record<string, unknown>
    ) {
      const listing = makeProductEvent({
        id: "prod-q",
        pubkey: "seller-1",
        dTag: "d-q",
        price: 100,
        shippingType: "Free",
        extraTags: stockTags,
      });
      fetchProductByIdFromDbMock.mockResolvedValue(listing);
      fetchProductByDTagAndPubkeyMock.mockResolvedValue(listing);
      const res = createResponse();
      await handler(
        createRequest({
          items: [{ productId: "prod-q", ...item }],
          formType: "shipping",
        }),
        res as unknown as NextApiResponse
      );
      return res;
    }

    it.each([
      ["the listing quantity", [["quantity", "2"]], { quantity: 3 }],
      [
        "the selected size's stock",
        [["size", "M", "2"]],
        { quantity: 3, selectedSize: "M" },
      ],
      [
        "the selected size's stock even when the listing quantity is higher",
        [
          ["quantity", "10"],
          ["size", "M", "2"],
        ],
        { quantity: 3, selectedSize: "M" },
      ],
      [
        "the listing quantity when counting bulk bundles",
        [
          ["quantity", "2"],
          ["bulk", "5", "400"],
        ],
        { quantity: 3, selectedBulkOption: 5 },
      ],
      [
        "the listing quantity when the bundles hold more units than the stock",
        [
          ["quantity", "10"],
          ["bulk", "5", "400"],
        ],
        { quantity: 3, selectedBulkOption: 5 },
      ],
      [
        "the selected size's stock when the bundles hold more units than it",
        [
          ["size", "M", "4"],
          ["bulk", "5", "400"],
        ],
        { quantity: 1, selectedSize: "M", selectedBulkOption: 5 },
      ],
    ])("rejects a quantity above %s", async (_name, tags, item) => {
      const res = await quoteLimitedListing(tags, item);

      expect(res.statusCode).toBe(400);
      expect(res.jsonBody).toEqual({
        error: 'Insufficient stock for "Product prod-q"',
      });
      expect(createMintQuoteBolt11Mock).not.toHaveBeenCalled();
    });

    it.each([
      [
        "equal to the listing quantity",
        [["quantity", "3"]],
        { quantity: 3 },
        300,
      ],
      [
        "equal to the selected size's stock",
        [["size", "M", "3"]],
        { quantity: 3, selectedSize: "M" },
        300,
      ],
      ["on a listing without a stock value", [], { quantity: 3 }, 300],
      [
        "on a size without a stock value",
        [
          ["size", "M"],
          ["size", "L", "1"],
        ],
        { quantity: 3, selectedSize: "M" },
        300,
      ],
      [
        "of bulk bundles whose units fit the listing quantity",
        [
          ["quantity", "15"],
          ["bulk", "5", "400"],
        ],
        { quantity: 3, selectedBulkOption: 5 },
        1200,
      ],
    ])("quotes a quantity %s", async (_name, tags, item, amount) => {
      const res = await quoteLimitedListing(tags, item);

      expect(res.statusCode).toBe(200);
      expect(createMintQuoteBolt11Mock).toHaveBeenCalledWith(amount);
    });
  });

  it("prices a multi-item cart server-side with shipping and a per-product breakdown", async () => {
    const res = createResponse();

    await handler(
      createRequest({
        items: [
          { productId: "prod-a", quantity: 2 },
          { productId: "prod-b", quantity: 1 },
        ],
        formType: "shipping",
      }),
      res as unknown as NextApiResponse
    );

    // prod-a: 100*2 + ceil(10*2) = 220; prod-b: 200 + 0 = 200
    expect(res.statusCode).toBe(200);
    expect(createMintQuoteBolt11Mock).toHaveBeenCalledWith(420);
    expect(res.jsonBody).toMatchObject({
      request: "lnbc-cart",
      quote: "quote-cart",
      amount: 420,
      mintUrl: "https://mint.minibits.cash/Bitcoin",
      breakdown: { "prod-a": 220, "prod-b": 200 },
    });
    const breakdownSum = Object.values(
      res.jsonBody.breakdown as Record<string, number>
    ).reduce((a, b) => a + b, 0);
    expect(breakdownSum).toBe(res.jsonBody.amount);
  });

  it("waives shipping when a seller's free-shipping threshold is met", async () => {
    fetchShopProfileByPubkeyFromDbMock.mockImplementation(
      async (pubkey: string) =>
        pubkey === "seller-1"
          ? {
              id: "profile-1",
              pubkey,
              created_at: 1,
              kind: 30019,
              tags: [],
              sig: "sig",
              content: JSON.stringify({
                name: "Seller One",
                freeShippingThreshold: 250,
                freeShippingCurrency: "SATS",
              }),
            }
          : null
    );
    const res = createResponse();

    await handler(
      createRequest({
        items: [
          { productId: "prod-a", quantity: 2 },
          { productId: "prod-b", quantity: 1 },
        ],
        formType: "shipping",
      }),
      res as unknown as NextApiResponse
    );

    // seller-1 subtotal 400 >= 250, so prod-a shipping is waived
    expect(res.statusCode).toBe(200);
    expect(createMintQuoteBolt11Mock).toHaveBeenCalledWith(400);
    expect(res.jsonBody.breakdown).toEqual({ "prod-a": 200, "prod-b": 200 });
  });

  it("compares a fiat free-shipping threshold in sats for sats-priced products", async () => {
    fetchShopProfileByPubkeyFromDbMock.mockImplementation(
      async (pubkey: string) =>
        pubkey === "seller-1"
          ? {
              id: "profile-1",
              pubkey,
              created_at: 1,
              kind: 30019,
              tags: [],
              sig: "sig",
              content: JSON.stringify({
                name: "Seller One",
                freeShippingThreshold: 50,
                freeShippingCurrency: "USD",
              }),
            }
          : null
    );
    // 50 USD -> 50,000 sats, far above the 400-sat seller subtotal
    getSatoshiValueMock.mockResolvedValue(50000);
    const res = createResponse();

    await handler(
      createRequest({
        items: [
          { productId: "prod-a", quantity: 2 },
          { productId: "prod-b", quantity: 1 },
        ],
        formType: "shipping",
      }),
      res as unknown as NextApiResponse
    );

    // 400 >= 50 by raw number, but 400 sats < 50 USD, so shipping is charged
    expect(res.statusCode).toBe(200);
    expect(getSatoshiValueMock).toHaveBeenCalledWith({
      amount: 50,
      currency: "USD",
    });
    expect(createMintQuoteBolt11Mock).toHaveBeenCalledWith(420);
    expect(res.jsonBody.breakdown).toEqual({ "prod-a": 220, "prod-b": 200 });
  });

  it("charges shipping instead of failing when a threshold currency cannot be converted", async () => {
    fetchShopProfileByPubkeyFromDbMock.mockImplementation(
      async (pubkey: string) =>
        pubkey === "seller-1"
          ? {
              id: "profile-1",
              pubkey,
              created_at: 1,
              kind: 30019,
              tags: [],
              sig: "sig",
              content: JSON.stringify({
                freeShippingThreshold: 1,
                freeShippingCurrency: "NOTACURRENCY",
              }),
            }
          : null
    );
    const res = createResponse();

    await handler(
      createRequest({
        items: [{ productId: "prod-a", quantity: 2 }],
        formType: "shipping",
      }),
      res as unknown as NextApiResponse
    );

    expect(res.statusCode).toBe(200);
    expect(createMintQuoteBolt11Mock).toHaveBeenCalledWith(220);
  });

  it("never charges the tagged shipping cost of a Free listing", async () => {
    const res = createResponse();

    await handler(
      createRequest({
        items: [{ productId: "prod-d", quantity: 2 }],
        formType: "shipping",
      }),
      res as unknown as NextApiResponse
    );

    // 70 * 2, and the 30-sat cost on the "Free" tag is ignored
    expect(res.statusCode).toBe(200);
    expect(createMintQuoteBolt11Mock).toHaveBeenCalledWith(140);
    expect(res.jsonBody.breakdown).toEqual({ "prod-d": 140 });
  });

  it("applies validated discount codes per seller with cart rounding", async () => {
    validateDiscountCodeMock.mockResolvedValue({
      valid: true,
      discount_percentage: 10,
    });
    const res = createResponse();

    await handler(
      createRequest({
        items: [{ productId: "prod-a", quantity: 1 }],
        formType: "shipping",
        discountCodes: { "seller-1": "SAVE10" },
      }),
      res as unknown as NextApiResponse
    );

    // ceil(100 * 0.9) = 90 + shipping 10 = 100
    expect(res.statusCode).toBe(200);
    expect(validateDiscountCodeMock).toHaveBeenCalledWith(
      "SAVE10",
      "seller-1",
      { rethrow: true }
    );
    expect(createMintQuoteBolt11Mock).toHaveBeenCalledWith(100);
    expect(res.jsonBody.appliedDiscounts).toEqual({ "seller-1": 10 });
  });

  it("rejects invalid discount codes", async () => {
    validateDiscountCodeMock.mockResolvedValue({ valid: false });
    const res = createResponse();

    await handler(
      createRequest({
        items: [{ productId: "prod-a", quantity: 1 }],
        formType: "shipping",
        discountCodes: { "seller-1": "BOGUS" },
      }),
      res as unknown as NextApiResponse
    );

    expect(res.statusCode).toBe(400);
    expect(createMintQuoteBolt11Mock).not.toHaveBeenCalled();
  });

  it.each(["Free/Pickup", "Pickup", "N/A"] as const)(
    "adds no shipping for contact orders on %s listings even with a tagged cost",
    async (shippingType) => {
      const nonShippingProduct = makeProductEvent({
        id: "prod-contact",
        pubkey: "seller-2",
        dTag: "d-contact",
        price: 50,
        shippingType,
        shippingCost: 15,
      });
      fetchProductByIdFromDbMock.mockResolvedValueOnce(nonShippingProduct);
      fetchProductByDTagAndPubkeyMock.mockResolvedValueOnce(nonShippingProduct);
      const res = createResponse();

      await handler(
        createRequest({
          items: [{ productId: "prod-contact", quantity: 2 }],
          formType: "contact",
        }),
        res as unknown as NextApiResponse
      );

      expect(res.statusCode).toBe(200);
      expect(createMintQuoteBolt11Mock).toHaveBeenCalledWith(100);
    }
  );

  it("allows contact and rejects shipping for untagged listings", async () => {
    const baseEvent = makeProductEvent({
      id: "prod-untagged",
      pubkey: "seller-2",
      dTag: "d-untagged",
      price: 50,
      shippingType: "N/A",
    });
    const untaggedListing = {
      ...baseEvent,
      tags: baseEvent.tags.filter((tag) => tag[0] !== "shipping"),
    };

    fetchProductByIdFromDbMock.mockResolvedValueOnce(untaggedListing);
    fetchProductByDTagAndPubkeyMock.mockResolvedValueOnce(untaggedListing);
    const contactRes = createResponse();

    await handler(
      createRequest({
        items: [{ productId: "prod-untagged", quantity: 2 }],
        formType: "contact",
      }),
      contactRes as unknown as NextApiResponse
    );

    expect(contactRes.statusCode).toBe(200);
    expect(createMintQuoteBolt11Mock).toHaveBeenCalledWith(100);

    fetchProductByIdFromDbMock.mockResolvedValueOnce(untaggedListing);
    fetchProductByDTagAndPubkeyMock.mockResolvedValueOnce(untaggedListing);
    const shippingRes = createResponse();

    await handler(
      createRequest({
        items: [{ productId: "prod-untagged", quantity: 2 }],
        formType: "shipping",
      }),
      shippingRes as unknown as NextApiResponse
    );

    expect(shippingRes.statusCode).toBe(400);
    expect(shippingRes.jsonBody).toEqual({
      error: "Invalid order type for cart",
    });
    expect(createMintQuoteBolt11Mock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["an Added Cost listing", [{ productId: "prod-a", quantity: 2 }], false],
    ["a Free shipping listing", [{ productId: "prod-b", quantity: 1 }], false],
    [
      "a mixed cart containing an Added Cost listing",
      [
        { productId: "prod-a", quantity: 1 },
        { productId: "prod-c", quantity: 1 },
      ],
      false,
    ],
    [
      "a mixed cart containing a Free shipping listing",
      [
        { productId: "prod-b", quantity: 1 },
        { productId: "prod-c", quantity: 1 },
      ],
      false,
    ],
    [
      "an Added Cost listing in priceOnly mode",
      [{ productId: "prod-a", quantity: 1 }],
      true,
    ],
  ])(
    "rejects contact formType when the cart includes %s",
    async (_label, items, priceOnly) => {
      const res = createResponse();

      await handler(
        createRequest({
          items,
          formType: "contact",
          ...(priceOnly ? { priceOnly: true } : {}),
        }),
        res as unknown as NextApiResponse
      );

      expect(res.statusCode).toBe(400);
      expect(res.jsonBody).toEqual({
        error: "Invalid order type for cart",
      });
      expect(mockCashuMint).not.toHaveBeenCalled();
      expect(createMintQuoteBolt11Mock).not.toHaveBeenCalled();
    }
  );

  it("rejects contact before profile/discount DB lookups even with a met threshold", async () => {
    fetchShopProfileByPubkeyFromDbMock.mockResolvedValueOnce({
      id: "profile-1",
      pubkey: "seller-1",
      created_at: 1,
      kind: 30019,
      tags: [],
      sig: "sig",
      content: JSON.stringify({
        name: "Seller One",
        freeShippingThreshold: 100,
        freeShippingCurrency: "SATS",
      }),
    });
    const res = createResponse();

    await handler(
      createRequest({
        items: [{ productId: "prod-a", quantity: 2 }],
        formType: "contact",
        discountCodes: { "seller-1": "SAVE10" },
      }),
      res as unknown as NextApiResponse
    );

    expect(res.statusCode).toBe(400);
    expect(res.jsonBody).toEqual({
      error: "Invalid order type for cart",
    });
    expect(validateDiscountCodeMock).not.toHaveBeenCalled();
    expect(fetchShopProfileByPubkeyFromDbMock).not.toHaveBeenCalled();
    expect(mockCashuMint).not.toHaveBeenCalled();
    expect(createMintQuoteBolt11Mock).not.toHaveBeenCalled();
  });

  it.each(["Pickup", "N/A"] as const)(
    "rejects shipping formType when the cart only contains a %s listing",
    async (shippingType) => {
      const nonShippable = makeProductEvent({
        id: "prod-non-ship",
        pubkey: "seller-2",
        dTag: "d-non-ship",
        price: 50,
        shippingType,
      });
      fetchProductByIdFromDbMock.mockResolvedValueOnce(nonShippable);
      fetchProductByDTagAndPubkeyMock.mockResolvedValueOnce(nonShippable);
      const res = createResponse();

      await handler(
        createRequest({
          items: [{ productId: "prod-non-ship", quantity: 1 }],
          formType: "shipping",
        }),
        res as unknown as NextApiResponse
      );

      expect(res.statusCode).toBe(400);
      expect(res.jsonBody).toEqual({
        error: "Invalid order type for cart",
      });
      expect(mockCashuMint).not.toHaveBeenCalled();
      expect(createMintQuoteBolt11Mock).not.toHaveBeenCalled();
    }
  );

  it("still charges Added Cost shipping for combined orders when pickup is preferred", async () => {
    const res = createResponse();

    await handler(
      createRequest({
        items: [
          { productId: "prod-a", quantity: 1 },
          { productId: "prod-c", quantity: 1 },
        ],
        formType: "combined",
        shippingPickupPreference: "contact",
      }),
      res as unknown as NextApiResponse
    );

    expect(res.statusCode).toBe(200);
    expect(createMintQuoteBolt11Mock).toHaveBeenCalledWith(160);
    expect(res.jsonBody.breakdown).toEqual({ "prod-a": 110, "prod-c": 50 });
  });

  it("still charges shipping when combined is sent for a single Added Cost item", async () => {
    const res = createResponse();

    await handler(
      createRequest({
        items: [{ productId: "prod-a", quantity: 1 }],
        formType: "combined",
      }),
      res as unknown as NextApiResponse
    );

    expect(res.statusCode).toBe(200);
    expect(createMintQuoteBolt11Mock).toHaveBeenCalledWith(110);
    expect(res.jsonBody.breakdown).toEqual({ "prod-a": 110 });
  });

  it("returns 409 before order-type validation when Free/Pickup changed to Added Cost", async () => {
    const updated = {
      ...productC,
      id: "prod-c-v2",
      created_at: 2,
      tags: productC.tags.map((tag) =>
        tag[0] === "shipping" ? ["shipping", "Added Cost", "25", "sats"] : tag
      ),
    };
    fetchProductByDTagAndPubkeyMock.mockImplementation(async (dTag: string) =>
      dTag === "d-c" ? updated : (eventsByDTag[dTag] ?? null)
    );
    const res = createResponse();

    await handler(
      createRequest({
        items: [{ productId: "prod-c", quantity: 1 }],
        formType: "contact",
      }),
      res as unknown as NextApiResponse
    );

    expect(res.statusCode).toBe(409);
    expect(res.jsonBody).toMatchObject({
      code: "cart_listings_changed",
      updates: [{ productId: "prod-c", event: updated }],
    });
    expect(mockCashuMint).not.toHaveBeenCalled();
    expect(createMintQuoteBolt11Mock).not.toHaveBeenCalled();
  });

  it("ships Free/Pickup products when the buyer prefers shipping in a mixed cart", async () => {
    const res = createResponse();

    await handler(
      createRequest({
        items: [
          { productId: "prod-a", quantity: 1 },
          { productId: "prod-c", quantity: 1 },
        ],
        formType: "combined",
        shippingPickupPreference: "shipping",
      }),
      res as unknown as NextApiResponse
    );

    // prod-a ships (110), prod-c Free/Pickup ships with 0 cost (50)
    expect(res.statusCode).toBe(200);
    expect(createMintQuoteBolt11Mock).toHaveBeenCalledWith(160);
    expect(res.jsonBody.breakdown).toEqual({ "prod-a": 110, "prod-c": 50 });
  });

  it.each([false, true])(
    "returns the changed listing before pricing or minting (priceOnly: %s)",
    async (priceOnly) => {
      const updated = {
        ...productA,
        id: "prod-a-v2",
        created_at: 2,
        content: "New description",
      };
      fetchProductByDTagAndPubkeyMock.mockImplementation(
        async (dTag: string) =>
          dTag === "d-a" ? updated : (eventsByDTag[dTag] ?? null)
      );
      const res = createResponse();
      await handler(
        createRequest({
          items: [
            {
              productId: "prod-a",
              quantity: 1,
              selectedSize: priceOnly ? "Removed size" : undefined,
            },
            { productId: "prod-b", quantity: 1 },
          ],
          formType: "shipping",
          priceOnly,
        }),
        res as unknown as NextApiResponse
      );
      expect(res.statusCode).toBe(409);
      expect(res.jsonBody).toMatchObject({
        code: "cart_listings_changed",
        updates: [{ productId: "prod-a", event: updated }],
      });
      expect(mockCashuMint).not.toHaveBeenCalled();
      expect(createMintQuoteBolt11Mock).not.toHaveBeenCalled();
    }
  );

  it("quotes the reviewed event with its current price and delivery terms", async () => {
    const updated = {
      ...productA,
      id: "prod-a-v2",
      created_at: 2,
      tags: productA.tags.map((tag) => {
        if (tag[0] === "price") return ["price", "150", "sats"];
        if (tag[0] === "shipping") return ["shipping", "Free", "0", "sats"];
        return tag;
      }),
    };
    fetchProductByIdFromDbMock.mockResolvedValue(updated);
    fetchProductByDTagAndPubkeyMock.mockImplementation(async (dTag: string) =>
      dTag === "d-a" ? updated : (eventsByDTag[dTag] ?? null)
    );
    const res = createResponse();

    await handler(
      createRequest({
        items: [{ productId: updated.id, quantity: 1 }],
        formType: "shipping",
      }),
      res as unknown as NextApiResponse
    );

    expect(res.statusCode).toBe(200);
    expect(res.jsonBody.breakdown).toEqual({ [updated.id]: 150 });
    expect(createMintQuoteBolt11Mock).toHaveBeenCalledWith(150);
  });

  it("allows a cart quantity up to the listing stock", async () => {
    const stockedProduct = {
      ...productA,
      tags: [...productA.tags, ["quantity", "2"]],
    };
    fetchProductByIdFromDbMock.mockResolvedValue(stockedProduct);
    fetchProductByDTagAndPubkeyMock.mockResolvedValue(stockedProduct);
    const res = createResponse();

    await handler(
      createRequest({
        items: [{ productId: "prod-a", quantity: 2 }],
        formType: "shipping",
      }),
      res as unknown as NextApiResponse
    );

    expect(res.statusCode).toBe(200);
    expect(createMintQuoteBolt11Mock).toHaveBeenCalledWith(220);
  });

  it("rejects a cart quantity above the listing stock before creating a quote", async () => {
    const stockedProduct = {
      ...productA,
      tags: [...productA.tags, ["quantity", "1"]],
    };
    fetchProductByIdFromDbMock.mockResolvedValue(stockedProduct);
    fetchProductByDTagAndPubkeyMock.mockResolvedValue(stockedProduct);
    const res = createResponse();

    await handler(
      createRequest({
        items: [{ productId: "prod-a", quantity: 2 }],
        formType: "shipping",
      }),
      res as unknown as NextApiResponse
    );

    expect(res.statusCode).toBe(400);
    expect(res.jsonBody).toEqual({
      error: "Insufficient stock: 1 available, 2 requested",
    });
    expect(createMintQuoteBolt11Mock).not.toHaveBeenCalled();
  });

  it("checks stock for the selected size", async () => {
    const sizedProduct = {
      ...productA,
      tags: [...productA.tags, ["size", "Small", "1"]],
    };
    fetchProductByIdFromDbMock.mockResolvedValue(sizedProduct);
    fetchProductByDTagAndPubkeyMock.mockResolvedValue(sizedProduct);
    const res = createResponse();

    await handler(
      createRequest({
        items: [{ productId: "prod-a", quantity: 2, selectedSize: "Small" }],
        formType: "shipping",
      }),
      res as unknown as NextApiResponse
    );

    expect(res.statusCode).toBe(400);
    expect(res.jsonBody).toEqual({
      error: 'Insufficient stock for size "Small": 1 available, 2 requested',
    });
    expect(createMintQuoteBolt11Mock).not.toHaveBeenCalled();
  });

  it("rejects empty carts, bad quantities, and duplicates", async () => {
    for (const body of [
      { items: [], formType: "shipping" },
      {
        items: [{ productId: "prod-a", quantity: 0 }],
        formType: "shipping",
      },
      {
        items: [{ productId: "prod-a", quantity: 1.5 }],
        formType: "shipping",
      },
      {
        items: [
          { productId: "prod-a", quantity: 1 },
          { productId: "prod-a", quantity: 2 },
        ],
        formType: "shipping",
      },
      {
        items: [{ productId: "prod-a", quantity: 1 }],
        formType: "not-a-form-type",
      },
    ]) {
      const res = createResponse();
      await handler(createRequest(body), res as unknown as NextApiResponse);
      expect(res.statusCode).toBe(400);
    }
    expect(createMintQuoteBolt11Mock).not.toHaveBeenCalled();
  });

  it("returns 404 for unknown products and 503 when the database is down", async () => {
    const notFound = createResponse();
    await handler(
      createRequest({
        items: [{ productId: "missing", quantity: 1 }],
        formType: "shipping",
      }),
      notFound as unknown as NextApiResponse
    );
    expect(notFound.statusCode).toBe(404);

    fetchProductByIdFromDbMock.mockRejectedValue(
      new DatabaseUnavailableError()
    );
    const dbDown = createResponse();
    await handler(
      createRequest({
        items: [{ productId: "prod-a", quantity: 1 }],
        formType: "shipping",
      }),
      dbDown as unknown as NextApiResponse
    );
    expect(dbDown.statusCode).toBe(503);
  });

  it("returns price and breakdown without creating a quote in priceOnly mode", async () => {
    const res = createResponse();

    await handler(
      createRequest({
        items: [{ productId: "prod-a", quantity: 1 }],
        formType: "shipping",
        priceOnly: true,
      }),
      res as unknown as NextApiResponse
    );

    expect(res.statusCode).toBe(200);
    expect(res.jsonBody).toMatchObject({
      amount: 110,
      mintUrl: "https://mint.minibits.cash/Bitcoin",
      breakdown: { "prod-a": 110 },
    });
    expect(loadMintMock).not.toHaveBeenCalled();
    expect(createMintQuoteBolt11Mock).not.toHaveBeenCalled();
  });

  it("rejects cart items that are sold out or over stock via Gamma stock tags", async () => {
    const soldOutProduct = makeProductEvent({
      id: "prod-stock-zero",
      pubkey: "seller-1",
      dTag: "d-stock-zero",
      price: 100,
      shippingType: "Free",
      extraTags: [
        ["stock", "0"],
        ["quantity", "5"],
      ],
    });
    fetchProductByIdFromDbMock.mockResolvedValue(soldOutProduct);
    fetchProductByDTagAndPubkeyMock.mockResolvedValue(soldOutProduct);

    const soldOutRes = createResponse();
    await handler(
      createRequest({
        items: [{ productId: "prod-stock-zero", quantity: 1 }],
        formType: "shipping",
      }),
      soldOutRes as unknown as NextApiResponse
    );
    expect(soldOutRes.statusCode).toBe(400);
    expect(soldOutRes.jsonBody).toEqual({ error: "Listing is sold out" });

    const limitedProduct = makeProductEvent({
      id: "prod-stock-limited",
      pubkey: "seller-1",
      dTag: "d-stock-limited",
      price: 100,
      shippingType: "Free",
      extraTags: [
        ["stock", "2"],
        ["quantity", "10"],
      ],
    });
    fetchProductByIdFromDbMock.mockResolvedValue(limitedProduct);
    fetchProductByDTagAndPubkeyMock.mockResolvedValue(limitedProduct);

    const overStockRes = createResponse();
    await handler(
      createRequest({
        items: [{ productId: "prod-stock-limited", quantity: 3 }],
        formType: "shipping",
      }),
      overStockRes as unknown as NextApiResponse
    );
    expect(overStockRes.statusCode).toBe(400);
    expect(overStockRes.jsonBody.error).toMatch(/Insufficient stock/i);
    expect(createMintQuoteBolt11Mock).not.toHaveBeenCalled();
  });
});
