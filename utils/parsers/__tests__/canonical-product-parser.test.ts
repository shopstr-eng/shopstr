import {
  buildPricingBlock,
  getEffectiveShippingCost,
  isAgeRelatedContentWarningTag,
  parseProductEvent,
  parseProductEventWithLimits,
  parseProfileEvent,
  parseReviewEvent,
  parseShippingFromTags,
  parseShippingTag,
  type NostrEvent,
  type ProductResponse,
} from "../canonical-product-parser";
import parseTags from "../product-parser-functions";
import {
  compareReplaceableEvents,
  pickPreferredReplaceableEvent,
} from "@/utils/nostr/replaceable-events";

const SELLER_A_PUBKEY = "a".repeat(64);
const SELLER_B_PUBKEY = "b".repeat(64);
const DEFAULT_SIG = "c".repeat(128);

function createNip99Event(overrides: Partial<NostrEvent> = {}): NostrEvent {
  return {
    id: "1".repeat(64),
    pubkey: SELLER_A_PUBKEY,
    created_at: 1710000000,
    kind: 30402,
    tags: [],
    content: "Hand-stitched vegetable-tanned leather wallet.",
    sig: DEFAULT_SIG,
    ...overrides,
  };
}

describe("canonical-product-parser", () => {
  describe("re-exported shipping and pricing helpers", () => {
    it("re-exports shipping and pricing helpers from product-tag-helpers", () => {
      expect(parseShippingTag(["shipping", "Added Cost", "8", "USD"])).toEqual({
        shippingType: "Added Cost",
        shippingCost: 8,
      });
      expect(
        parseShippingFromTags([
          ["shipping", "Free"],
          ["shipping", "Free", "0", "USD"],
        ])
      ).toEqual({
        shippingType: "Free",
        shippingCost: 0,
      });
      expect(getEffectiveShippingCost("Free", 25)).toBe(0);
      expect(buildPricingBlock(40, "", "Added Cost", 5, 2, ["cashu"])).toEqual({
        amount: 40,
        currency: "sats",
        unit: "per item",
        shippingCost: 5,
        shippingType: "Added Cost",
        totalEstimate: 85,
        paymentMethods: ["cashu"],
      });
    });
  });

  describe("parseProductEvent — NIP-99 happy paths", () => {
    it("parses a complete NIP-99 kind 30402 classified listing into a JSON-safe response", () => {
      const shippingRef = `30406:${SELLER_A_PUBKEY}:priority-mail`;
      const event = createNip99Event({
        id: "f".repeat(64),
        created_at: 1710500000,
        content: "Full markdown listing body in event.content",
        tags: [
          ["d", "leather-bifold-wallet"],
          ["title", "Handmade Leather Wallet"],
          ["summary", "Compact bifold wallet in vegetable-tanned leather"],
          ["published_at", "1710400000"],
          ["image", "https://images.example.com/front.jpg", "1200x900", "0"],
          ["image", "https://images.example.com/inside.jpg", "1200x900", "1"],
          ["t", "accessories"],
          ["t", "bitcoin"],
          ["location", "Austin, TX"],
          ["price", "45.50", "USD"],
          ["shipping", "Added Cost", "6.50", "USD"],
          ["shipping_option", shippingRef, "3.25"],
          ["type", "variable", "physical"],
          ["visibility", "pre-order"],
          ["stock", "12"],
          ["quantity", "10"],
          ["condition", "new"],
          ["status", "active"],
          ["size", "Standard", "8"],
          ["size", "Slim", "4"],
          ["volume", "100ml", "48"],
          ["weight", "120g", "46.5"],
          ["bulk", "5", "200"],
          ["pickup_location", "101 Congress Ave, Austin, TX"],
          ["required", "phone"],
          ["required_customer_info", "shipping_address"],
          ["restrictions", "US domestic shipping only"],
          ["valid_until", "1893456000"],
          ["content-warning", "leather-goods"],
          ["subscription", "true"],
          ["subscription_discount", "10"],
          ["subscription_frequency", "monthly", "quarterly"],
        ],
      });

      const result = parseProductEvent(event);

      expect(result).toEqual({
        id: "f".repeat(64),
        pubkey: SELLER_A_PUBKEY,
        d: "leather-bifold-wallet",
        title: "Handmade Leather Wallet",
        summary: "Compact bifold wallet in vegetable-tanned leather",
        publishedAt: "1710400000",
        images: [
          {
            url: "https://images.example.com/front.jpg",
            dimensions: "1200x900",
            order: 0,
          },
          {
            url: "https://images.example.com/inside.jpg",
            dimensions: "1200x900",
            order: 1,
          },
        ],
        categories: ["accessories", "bitcoin"],
        location: "Austin, TX",
        price: 45.5,
        currency: "USD",
        priceStatus: "known",
        productType: "variable",
        productFormat: "physical",
        visibility: "pre-order",
        shippingType: "Added Cost",
        shippingCost: 6.5,
        shippingOptions: [{ reference: shippingRef, extraCost: 3.25 }],
        stock: 12,
        quantity: 10,
        condition: "new",
        status: "active",
        sizes: [
          { size: "Standard", quantity: 8 },
          { size: "Slim", quantity: 4 },
        ],
        volumes: [{ volume: "100ml", price: 48 }],
        weights: [{ weight: "120g", price: 46.5 }],
        bulk: [{ units: 5, price: 200 }],
        pickupLocations: ["101 Congress Ave, Austin, TX"],
        required: "phone",
        requiredCustomerInfo: "shipping_address",
        restrictions: "US domestic shipping only",
        expiration: 1893456000,
        contentWarning: true,
        createdAt: 1710500000,
        pricing: {
          amount: 45.5,
          currency: "USD",
          unit: "per item",
          shippingCost: 6.5,
          shippingType: "Added Cost",
          totalEstimate: 52,
          paymentMethods: ["lightning", "cashu"],
        },
        subscription: {
          enabled: true,
          discount: 10,
          frequencies: ["monthly", "quarterly"],
        },
      });
      expect(() => JSON.stringify(result)).not.toThrow();
    });

    it("returns clean defaults and omits optional fields for a bare kind 30402 event", () => {
      const event = createNip99Event({ tags: [], content: "" });

      const result = parseProductEvent(event);

      expect(result).toEqual({
        id: "1".repeat(64),
        pubkey: SELLER_A_PUBKEY,
        title: "",
        summary: "",
        images: [],
        categories: [],
        location: "",
        priceStatus: "missing",
        productType: "simple",
        productFormat: "digital",
        visibility: "on-sale",
        createdAt: 1710000000,
        subscription: {
          enabled: false,
          frequencies: [],
        },
      });
      expect(result).not.toHaveProperty("d");
      expect(result).not.toHaveProperty("price");
      expect(result).not.toHaveProperty("currency");
      expect(result).not.toHaveProperty("pricing");
      expect(result).not.toHaveProperty("sizes");
      expect(result).not.toHaveProperty("volumes");
      expect(result).not.toHaveProperty("weights");
      expect(result).not.toHaveProperty("bulk");
      expect(result).not.toHaveProperty("shippingOptions");
      expect(result).not.toHaveProperty("pickupLocations");
      expect(result).not.toHaveProperty("contentWarning");
    });
  });

  describe("price, currency, and shipping tag edge cases", () => {
    it.each([
      [["price", "21000", "sats"], 21000, "sats", "sats"],
      [["price", "19.99", "USD"], 19.99, "USD", "USD"],
      [["price", "0.0005", "BTC"], 0.0005, "BTC", "BTC"],
      [["price", "15", "  EUR  "], 15, "EUR", "EUR"],
      [["price", "0", "USD"], 0, "USD", "USD"],
    ])(
      "parses valid price tag %j",
      (priceTag, expectedPrice, expectedCurrency, expectedPricingCurrency) => {
        const result = parseProductEvent(
          createNip99Event({ tags: [priceTag] })
        );

        expect(result.price).toBe(expectedPrice);
        expect(result.currency).toBe(expectedCurrency);
        expect(result.priceStatus).toBe("known");
        expect(result.pricing).toMatchObject({
          amount: expectedPrice,
          currency: expectedPricingCurrency,
          totalEstimate: expectedPrice,
        });
      }
    );

    it("normalizes '-0' numeric tags to positive 0", () => {
      const result = parseProductEvent(
        createNip99Event({
          tags: [
            ["price", "-0", "USD"],
            ["quantity", "-0"],
            ["image", "https://images.example.com/a.jpg", "100x100", "-0"],
          ],
        })
      );

      expect(Object.is(result.price, 0)).toBe(true);
      expect(Object.is(result.quantity, 0)).toBe(true);
      expect(Object.is(result.stock, 0)).toBe(true);
      expect(Object.is(result.images[0]?.order, 0)).toBe(true);
    });

    it("omits top-level currency when missing or blank, while defaulting pricing.currency to 'sats'", () => {
      const withoutCurrency = parseProductEvent(
        createNip99Event({ tags: [["price", "500"]] })
      );
      const blankCurrency = parseProductEvent(
        createNip99Event({ tags: [["price", "500", "   "]] })
      );

      expect(withoutCurrency.price).toBe(500);
      expect(withoutCurrency.currency).toBeUndefined();
      expect(withoutCurrency.pricing?.currency).toBe("sats");

      expect(blankCurrency.price).toBe(500);
      expect(blankCurrency.currency).toBeUndefined();
      expect(blankCurrency.pricing?.currency).toBe("sats");
    });

    it("uses the first price tag when multiple currency price tags appear on an event", () => {
      const result = parseProductEvent(
        createNip99Event({
          tags: [
            ["price", "25", "USD"],
            ["price", "23", "EUR"],
          ],
        })
      );

      expect(result.price).toBe(25);
      expect(result.currency).toBe("USD");
      expect(result.priceStatus).toBe("known");
    });

    it.each([
      [["price"], undefined],
      [["price", ""], undefined],
      [["price", "   ", "USD"], "USD"],
      [["price", "not-a-number", "USD"], "USD"],
      [["price", "NaN", "sats"], "sats"],
      [["price", "Infinity", "USD"], "USD"],
      [["price", "-Infinity", "USD"], "USD"],
      [["price", "-0.01", "USD"], "USD"],
      [["price", "12usd", "USD"], "USD"],
    ])(
      "marks malformed or negative price tag %j as invalid without coercing to 0",
      (priceTag, expectedCurrency) => {
        const result = parseProductEvent(
          createNip99Event({ tags: [priceTag] })
        );

        expect(result.price).toBeUndefined();
        expect(result.priceStatus).toBe("invalid");
        expect(result.currency).toBe(expectedCurrency);
        expect(result.pricing).toBeUndefined();
      }
    );

    it.each(["Free", "Free/Pickup", "Pickup", "N/A"] as const)(
      "normalizes shippingCost to 0 on %s listings even when the tag stores a nonzero cost",
      (shippingType) => {
        const result = parseProductEvent(
          createNip99Event({
            tags: [
              ["price", "50", "USD"],
              ["shipping", shippingType, "500", "USD"],
            ],
          })
        );

        expect(result.shippingType).toBe(shippingType);
        expect(result.shippingCost).toBe(0);
        expect(result.pricing).toMatchObject({
          shippingType,
          shippingCost: 0,
          totalEstimate: 50,
        });
      }
    );

    it("keeps the last valid 4-element shipping tag and ignores legacy or malformed shipping tags", () => {
      const result = parseProductEvent(
        createNip99Event({
          tags: [
            ["price", "100", "USD"],
            ["shipping", "Free"],
            ["shipping", "10", "USD"],
            ["shipping", "Added Cost", "12", "USD"],
            ["shipping", "Added Cost", "-5", "USD"],
            ["shipping", "Express", "20", "USD"],
            ["shipping", "Added Cost", "15", "USD"],
            ["shipping", "Added Cost", "NaN", "USD"],
          ],
        })
      );

      expect(result.shippingType).toBe("Added Cost");
      expect(result.shippingCost).toBe(15);
      expect(result.pricing?.shippingCost).toBe(15);
      expect(result.pricing?.totalEstimate).toBe(115);
    });

    it("parses structured shipping_option tags and drops invalid extraCost or blank references", () => {
      const result = parseProductEvent(
        createNip99Event({
          tags: [
            ["shipping_option"],
            ["shipping_option", ""],
            ["shipping_option", "   ", "5"],
            ["shipping_option", `30406:${SELLER_A_PUBKEY}:standard`, "0"],
            ["shipping_option", `30406:${SELLER_A_PUBKEY}:express`, "12.5"],
            ["shipping_option", `30406:${SELLER_A_PUBKEY}:pickup`],
            ["shipping_option", `30406:${SELLER_A_PUBKEY}:neg`, "-4"],
            ["shipping_option", `30406:${SELLER_A_PUBKEY}:nan`, "free"],
          ],
        })
      );

      expect(result.shippingOptions).toEqual([
        { reference: `30406:${SELLER_A_PUBKEY}:standard`, extraCost: 0 },
        { reference: `30406:${SELLER_A_PUBKEY}:express`, extraCost: 12.5 },
        { reference: `30406:${SELLER_A_PUBKEY}:pickup` },
        { reference: `30406:${SELLER_A_PUBKEY}:neg` },
        { reference: `30406:${SELLER_A_PUBKEY}:nan` },
      ]);
    });
  });

  describe("variant, stock, type, visibility, and subscription tags", () => {
    it("parses valid size, volume, weight, and bulk variants while rejecting negative, fractional, or non-numeric values", () => {
      const event = createNip99Event({
        tags: [
          ["price", "20", "USD"],
          // size variants
          ["size"],
          ["size", "   ", "3"],
          ["size", "S", "0"],
          ["size", "M", "5"],
          ["size", "L"],
          ["size", "XL", "-2"],
          ["size", "XXL", "1.5"],
          ["size", "XXXL", "many"],
          // volume variants
          ["volume"],
          ["volume", "   ", "10"],
          ["volume", "250ml", "0"],
          ["volume", "500ml", "18.5"],
          ["volume", "1L"],
          ["volume", "2L", "-10"],
          ["volume", "5L", "market"],
          // weight variants
          ["weight"],
          ["weight", "   ", "10"],
          ["weight", "100g", "0"],
          ["weight", "500g", "22.75"],
          ["weight", "1kg"],
          ["weight", "2kg", "-5"],
          ["weight", "5kg", "NaN"],
          // bulk tiers
          ["bulk"],
          ["bulk", "10"],
          ["bulk", "0", "50"],
          ["bulk", "-3", "50"],
          ["bulk", "2.5", "40"],
          ["bulk", "not-an-int", "40"],
          ["bulk", "10", "not-a-number"],
          ["bulk", "10", "   "],
          ["bulk", "10", "Infinity"],
          ["bulk", "10", "-5"],
          ["bulk", "3", "0"],
          ["bulk", "10", "150.5"],
        ],
      });

      const result = parseProductEvent(event);

      expect(result.sizes).toEqual([
        { size: "S", quantity: 0 },
        { size: "M", quantity: 5 },
        { size: "L" },
        { size: "XL", quantity: 0 },
        { size: "XXL", quantity: 0 },
        { size: "XXXL", quantity: 0 },
      ]);
      expect(result.volumes).toEqual([
        { volume: "250ml", price: 0 },
        { volume: "500ml", price: 18.5 },
        { volume: "1L" },
        { volume: "2L" },
        { volume: "5L" },
      ]);
      expect(result.weights).toEqual([
        { weight: "100g", price: 0 },
        { weight: "500g", price: 22.75 },
        { weight: "1kg" },
        { weight: "2kg" },
        { weight: "5kg" },
      ]);
      expect(result.bulk).toEqual([
        { units: 3, price: 0 },
        { units: 10, price: 150.5 },
      ]);

      // Verify UI adapter maps stay consistent with canonical variant output
      const uiParsed = parseTags(event)!;
      expect(uiParsed.bulkPrices?.has(10)).toBe(true);
      expect(uiParsed.bulkPrices?.get(10)).toBe(150.5);
      expect(uiParsed.volumePrices?.get("2L")).toBeUndefined();
      expect(uiParsed.weightPrices?.get("2kg")).toBeUndefined();
      expect(uiParsed.sizeQuantities?.get("L")).toBeUndefined();
      expect(uiParsed.sizeQuantities?.get("XL")).toBe(0);
      expect(uiParsed.sizeQuantities?.get("XXL")).toBe(0);
      expect(uiParsed.sizeQuantities?.get("XXXL")).toBe(0);

      const untrackedSize = parseProductEvent(
        createNip99Event({ tags: [["size", "M"]] })
      );
      expect(untrackedSize.sizes).toEqual([{ size: "M" }]);
      expect(untrackedSize.sizes?.[0]?.quantity).toBeUndefined();
    });

    it("prefers Gamma stock over legacy quantity and rejects negative, fractional, or non-numeric stock", () => {
      const bothValid = parseProductEvent(
        createNip99Event({
          tags: [
            ["stock", "0"],
            ["quantity", "7"],
          ],
        })
      );
      expect(bothValid.stock).toBe(0);
      expect(bothValid.quantity).toBe(7);

      const fallbackToQuantity = parseProductEvent(
        createNip99Event({
          tags: [
            ["stock", "2.5"],
            ["quantity", "4"],
          ],
        })
      );
      expect(fallbackToQuantity.stock).toBe(4);
      expect(fallbackToQuantity.quantity).toBe(4);

      const invalidBoth = parseProductEvent(
        createNip99Event({
          tags: [
            ["stock", "-1"],
            ["quantity", "unlimited"],
          ],
        })
      );
      expect(invalidBoth.stock).toBeUndefined();
      expect(invalidBoth.quantity).toBeUndefined();
    });

    it("normalizes product type, format, and visibility case-insensitively with safe defaults", () => {
      const variationDigital = parseProductEvent(
        createNip99Event({
          tags: [
            ["type", "VARIATION", "DIGITAL"],
            ["visibility", "HIDDEN"],
          ],
        })
      );
      expect(variationDigital.productType).toBe("variation");
      expect(variationDigital.productFormat).toBe("digital");
      expect(variationDigital.visibility).toBe("hidden");

      const fallbackUnknowns = parseProductEvent(
        createNip99Event({
          tags: [
            ["type", "bundle", "service"],
            ["visibility", "draft"],
          ],
        })
      );
      expect(fallbackUnknowns.productType).toBe("simple");
      expect(fallbackUnknowns.productFormat).toBe("digital");
      expect(fallbackUnknowns.visibility).toBe("on-sale");
    });

    it("combines Gamma price frequency with deduplicated legacy subscription frequencies and bounds discount to 0..100", () => {
      const gammaAndLegacy = parseProductEvent(
        createNip99Event({
          tags: [
            ["price", "30", "USD", " monthly "],
            ["subscription_frequency", "weekly", "monthly", "", "  ", "yearly"],
            ["subscription_discount", "100"],
          ],
        })
      );

      expect(gammaAndLegacy.subscription).toEqual({
        enabled: true,
        discount: 100,
        frequencies: ["monthly", "weekly", "yearly"],
      });

      const outOfRangeDiscounts = [
        createNip99Event({
          tags: [
            ["subscription", "true"],
            ["subscription_discount", "-5"],
          ],
        }),
        createNip99Event({
          tags: [
            ["subscription", "true"],
            ["subscription_discount", "101"],
          ],
        }),
        createNip99Event({
          tags: [
            ["subscription", "false"],
            ["subscription_discount", "ten"],
          ],
        }),
      ].map(parseProductEvent);

      expect(outOfRangeDiscounts[0]?.subscription).toEqual({
        enabled: true,
        frequencies: [],
      });
      expect(outOfRangeDiscounts[1]?.subscription).toEqual({
        enabled: true,
        frequencies: [],
      });
      expect(outOfRangeDiscounts[2]?.subscription).toEqual({
        enabled: false,
        frequencies: [],
      });
    });

    it("parses age-restriction tags and treats a bare content warning as 18+", () => {
      expect(
        parseProductEvent(
          createNip99Event({
            tags: [
              ["content-warning", "age-restricted"],
              ["age-restriction", "21"],
            ],
          })
        )
      ).toMatchObject({ contentWarning: true, ageRestriction: 21 });
      expect(
        parseProductEvent(
          createNip99Event({ tags: [["age-restriction", "18"]] })
        )
      ).toMatchObject({ contentWarning: true, ageRestriction: 18 });
      expect(
        parseProductEvent(createNip99Event({ tags: [["content-warning"]] }))
          .ageRestriction
      ).toBe(18);
      expect(
        parseProductEvent(createNip99Event({ tags: [["title", "Mug"]] }))
          .ageRestriction
      ).toBeUndefined();
      expect(
        parseProductEvent(
          createNip99Event({ tags: [["content-warning", "weapons"]] })
        ).ageRestriction
      ).toBeUndefined();
      expect(
        isAgeRelatedContentWarningTag(["l", "21", "content-warning"])
      ).toBe(true);
      expect(
        isAgeRelatedContentWarningTag(["l", "weapons", "content-warning"])
      ).toBe(false);
      expect(
        isAgeRelatedContentWarningTag(["content-warning", "weapons"])
      ).toBe(false);
    });

    it("detects direct and NIP-32 content-warning tags while ignoring unrelated labels", () => {
      expect(
        parseProductEvent(createNip99Event({ tags: [["content-warning"]] }))
          .contentWarning
      ).toBe(true);
      expect(
        parseProductEvent(
          createNip99Event({ tags: [["L", "content-warning"]] })
        ).contentWarning
      ).toBe(true);
      expect(
        parseProductEvent(
          createNip99Event({ tags: [["l", "18+", "content-warning"]] })
        ).contentWarning
      ).toBe(true);
      expect(
        parseProductEvent(
          createNip99Event({
            tags: [
              ["L", "ISO-4217"],
              ["l", "USD", "ISO-4217"],
            ],
          })
        ).contentWarning
      ).toBeUndefined();
    });
  });

  describe("malformed, duplicate, empty tags and collection limits", () => {
    it("handles empty, missing, and duplicate single-value metadata tags predictably", () => {
      const emptyMetadata = parseProductEvent(
        createNip99Event({
          tags: [
            ["d", ""],
            ["title", ""],
            ["summary", ""],
            ["location", ""],
            ["status", ""],
            ["condition", ""],
            ["restrictions", ""],
            ["published_at", ""],
            ["valid_until", "not-a-timestamp"],
            ["required", ""],
            ["required_customer_info", ""],
          ],
        })
      );

      expect(emptyMetadata.d).toBeUndefined();
      expect(emptyMetadata.title).toBe("");
      expect(emptyMetadata.summary).toBe("");
      expect(emptyMetadata.location).toBe("");
      expect(emptyMetadata.status).toBeUndefined();
      expect(emptyMetadata.condition).toBeUndefined();
      expect(emptyMetadata.restrictions).toBeUndefined();
      expect(emptyMetadata.publishedAt).toBeUndefined();
      expect(emptyMetadata.expiration).toBeUndefined();
      expect(emptyMetadata.required).toBeUndefined();
      expect(emptyMetadata.requiredCustomerInfo).toBeUndefined();

      const duplicateMetadata = parseProductEvent(
        createNip99Event({
          tags: [
            ["d", "first-d"],
            ["d", "second-d"],
            ["title", "First Title"],
            ["title", "Second Title"],
            ["summary", "First Summary"],
            ["summary", "Second Summary"],
            ["location", "First Location"],
            ["location", "Second Location"],
            ["status", "sold"],
            ["status", "active"],
            ["quantity", "2"],
            ["quantity", "9"],
          ],
        })
      );

      expect(duplicateMetadata.d).toBe("first-d");
      expect(duplicateMetadata.title).toBe("First Title");
      expect(duplicateMetadata.summary).toBe("First Summary");
      expect(duplicateMetadata.location).toBe("First Location");
      expect(duplicateMetadata.status).toBe("sold");
      expect(duplicateMetadata.quantity).toBe(2);
      expect(duplicateMetadata.stock).toBe(2);
    });

    it("filters blank image URLs, blank pickup locations, oversized categories, and control-character categories", () => {
      const result = parseProductEvent(
        createNip99Event({
          tags: [
            ["image"],
            ["image", ""],
            ["image", "   "],
            ["image", "  https://images.example.com/1.jpg  ", "", "bad"],
            ["image", "https://images.example.com/2.jpg", "   ", "2"],
            ["image", "https://images.example.com/3.jpg", "640x480", "1"],
            ["pickup_location"],
            ["pickup_location", "   "],
            ["pickup_location", "Downtown Booth"],
            ["t"],
            ["t", ""],
            ["t", "   "],
            ["t", "  crafts  "],
            ["t", "x".repeat(100)],
            ["t", "x".repeat(101)],
            ["t", "bad\u0000tag"],
            ["t", "bad\u001ftag"],
            ["t", "bad\u007ftag"],
          ],
        })
      );

      expect(result.images).toEqual([
        { url: "https://images.example.com/1.jpg" },
        { url: "https://images.example.com/2.jpg", order: 2 },
        {
          url: "https://images.example.com/3.jpg",
          dimensions: "640x480",
          order: 1,
        },
      ]);
      expect(result.pickupLocations).toEqual(["Downtown Booth"]);
      expect(result.categories).toEqual(["crafts", "x".repeat(100)]);
    });

    it("does not throw when runtime event.tags or individual tag entries are malformed", () => {
      const nonArrayTags = parseProductEvent({
        ...createNip99Event(),
        tags: null as unknown as string[][],
      });
      expect(nonArrayTags.images).toEqual([]);
      expect(nonArrayTags.priceStatus).toBe("missing");

      const malformedEntries = parseProductEvent(
        createNip99Event({
          tags: [
            null as unknown as string[],
            "not-a-tag" as unknown as string[],
            [],
            ["d", 123 as unknown as string],
            ["price", null as unknown as string, 999 as unknown as string],
            ["type", 42 as unknown as string, {} as unknown as string],
            ["image", 42 as unknown as string],
            ["t", 42 as unknown as string],
            ["title", "Resilient Listing"],
          ],
        })
      );

      expect(malformedEntries.title).toBe("Resilient Listing");
      expect(malformedEntries.d).toBeUndefined();
      expect(malformedEntries.priceStatus).toBe("invalid");
      expect(malformedEntries.currency).toBeUndefined();
      expect(malformedEntries.productType).toBe("simple");
      expect(malformedEntries.productFormat).toBe("digital");
    });

    it("enforces positive and zero collection limits across every bounded tag type", () => {
      const event = createNip99Event({
        tags: [
          ["image", "https://images.example.com/1.jpg"],
          ["image", "https://images.example.com/2.jpg"],
          ["t", "cat-1"],
          ["t", "cat-2"],
          ["size", "S", "1"],
          ["size", "M", "2"],
          ["volume", "100ml", "5"],
          ["volume", "200ml", "9"],
          ["weight", "100g", "5"],
          ["weight", "200g", "9"],
          ["bulk", "5", "20"],
          ["bulk", "10", "35"],
          ["pickup_location", "Loc 1"],
          ["pickup_location", "Loc 2"],
          ["shipping_option", `30406:${SELLER_A_PUBKEY}:s1`, "1"],
          ["shipping_option", `30406:${SELLER_A_PUBKEY}:s2`, "2"],
        ],
      });

      const cappedToOne = parseProductEventWithLimits(event, {
        images: 1,
        categories: 1,
        sizes: 1,
        volumes: 1,
        weights: 1,
        bulk: 1,
        pickupLocations: 1,
        shippingOptions: 1,
      });

      expect(cappedToOne.images).toHaveLength(1);
      expect(cappedToOne.categories).toEqual(["cat-1"]);
      expect(cappedToOne.sizes).toEqual([{ size: "S", quantity: 1 }]);
      expect(cappedToOne.volumes).toEqual([{ volume: "100ml", price: 5 }]);
      expect(cappedToOne.weights).toEqual([{ weight: "100g", price: 5 }]);
      expect(cappedToOne.bulk).toEqual([{ units: 5, price: 20 }]);
      expect(cappedToOne.pickupLocations).toEqual(["Loc 1"]);
      expect(cappedToOne.shippingOptions).toEqual([
        { reference: `30406:${SELLER_A_PUBKEY}:s1`, extraCost: 1 },
      ]);

      const cappedToZero = parseProductEventWithLimits(event, {
        images: 0,
        categories: 0,
        sizes: 0,
        volumes: 0,
        weights: 0,
        bulk: 0,
        pickupLocations: 0,
        shippingOptions: 0,
      });

      expect(cappedToZero.images).toEqual([]);
      expect(cappedToZero.categories).toEqual([]);
      expect(cappedToZero.sizes).toBeUndefined();
      expect(cappedToZero.volumes).toBeUndefined();
      expect(cappedToZero.weights).toBeUndefined();
      expect(cappedToZero.bulk).toBeUndefined();
      expect(cappedToZero.pickupLocations).toBeUndefined();
      expect(cappedToZero.shippingOptions).toBeUndefined();
    });
  });

  describe("canonical NIP-99 addressable resolution and deduplication semantics", () => {
    function deduplicateCanonicalListings(
      events: readonly NostrEvent[]
    ): ProductResponse[] {
      const grouped = new Map<string, NostrEvent[]>();
      for (const event of events) {
        const parsed = parseProductEvent(event);
        const key = parsed.d ? `${parsed.pubkey}:${parsed.d}` : parsed.id;
        const bucket = grouped.get(key);
        if (bucket) {
          bucket.push(event);
        } else {
          grouped.set(key, [event]);
        }
      }

      const winners: NostrEvent[] = [];
      for (const revisions of grouped.values()) {
        const winner = pickPreferredReplaceableEvent(revisions);
        if (winner) winners.push(winner);
      }

      return winners.sort(compareReplaceableEvents).map(parseProductEvent);
    }

    it("replaces older revisions sharing (pubkey, d) and keeps distinct sellers isolated", () => {
      const olderRevision = createNip99Event({
        id: "2".repeat(64),
        pubkey: SELLER_A_PUBKEY,
        created_at: 1710000100,
        tags: [
          ["d", "roast-coffee"],
          ["title", "Coffee Beans"],
          ["price", "15", "USD"],
        ],
      });
      const newerRevision = createNip99Event({
        id: "9".repeat(64),
        pubkey: SELLER_A_PUBKEY,
        created_at: 1710000200,
        tags: [
          ["d", "roast-coffee"],
          ["title", "Coffee Beans (Updated Price)"],
          ["price", "18", "USD"],
        ],
      });
      const otherSellerSameDTag = createNip99Event({
        id: "3".repeat(64),
        pubkey: SELLER_B_PUBKEY,
        created_at: 1710000150,
        tags: [
          ["d", "roast-coffee"],
          ["title", "Seller B Coffee"],
          ["price", "14", "USD"],
        ],
      });

      const resolved = deduplicateCanonicalListings([
        olderRevision,
        otherSellerSameDTag,
        newerRevision,
      ]);

      expect(resolved).toHaveLength(2);
      expect(resolved[0]).toMatchObject({
        id: "9".repeat(64),
        pubkey: SELLER_A_PUBKEY,
        d: "roast-coffee",
        title: "Coffee Beans (Updated Price)",
        price: 18,
      });
      expect(resolved[1]).toMatchObject({
        id: "3".repeat(64),
        pubkey: SELLER_B_PUBKEY,
        d: "roast-coffee",
        title: "Seller B Coffee",
        price: 14,
      });
    });

    it("breaks created_at ties deterministically by lowest lexical event id regardless of input order", () => {
      const higherId = createNip99Event({
        id: "b".repeat(64),
        created_at: 1710000500,
        tags: [
          ["d", "tie-listing"],
          ["title", "Higher ID Revision"],
          ["price", "30", "USD"],
        ],
      });
      const lowerId = createNip99Event({
        id: "a".repeat(64),
        created_at: 1710000500,
        tags: [
          ["d", "tie-listing"],
          ["title", "Lower ID Revision"],
          ["price", "25", "USD"],
        ],
      });

      const forward = deduplicateCanonicalListings([higherId, lowerId]);
      const reverse = deduplicateCanonicalListings([lowerId, higherId]);

      expect(forward).toHaveLength(1);
      expect(forward[0]?.id).toBe("a".repeat(64));
      expect(forward[0]?.price).toBe(25);
      expect(reverse).toEqual(forward);
    });

    it("does not collapse d-less or empty-d listings under a shared blank coordinate and preserves non-hex ids/pubkeys", () => {
      const missingD1 = createNip99Event({
        id: "non-hex-id-1",
        pubkey: "invalid-pubkey",
        created_at: 1710000100,
        tags: [
          ["title", "No D Tag 1"],
          ["price", "10", "USD"],
        ],
      });
      const missingD2 = createNip99Event({
        id: "non-hex-id-2",
        pubkey: "invalid-pubkey",
        created_at: 1710000200,
        tags: [
          ["d", ""],
          ["title", "Empty D Tag 2"],
          ["price", "20", "USD"],
        ],
      });

      const resolved = deduplicateCanonicalListings([missingD1, missingD2]);

      expect(resolved).toHaveLength(2);
      expect(resolved.map((p) => p.id)).toEqual([
        "non-hex-id-2",
        "non-hex-id-1",
      ]);
      expect(resolved[0]?.d).toBeUndefined();
      expect(resolved[1]?.d).toBeUndefined();
      expect(resolved[0]?.pubkey).toBe("invalid-pubkey");
    });
  });

  describe("parseProfileEvent", () => {
    it("parses kind 0 user profiles and ignores kind 30019 shop-only fields", () => {
      const profile = parseProfileEvent(
        createNip99Event({
          kind: 0,
          content: JSON.stringify({
            name: "satoshi",
            display_name: "Satoshi Nakamoto",
            about: "Peer-to-peer electronic cash",
            picture: "https://images.example.com/avatar.png",
            banner: "https://images.example.com/banner.png",
            lud16: "satoshi@example.com",
            nip05: "satoshi@example.com",
            website: "https://bitcoin.org",
            fiat_options: ["USD", "EUR"],
            payment_preference: "lightning",
            storefront: { shopSlug: "should-be-ignored-on-kind-0" },
          }),
        })
      );

      expect(profile).toEqual({
        pubkey: SELLER_A_PUBKEY,
        kind: 0,
        name: "satoshi",
        displayName: "Satoshi Nakamoto",
        about: "Peer-to-peer electronic cash",
        picture: "https://images.example.com/avatar.png",
        banner: "https://images.example.com/banner.png",
        lud16: "satoshi@example.com",
        nip05: "satoshi@example.com",
        createdAt: 1710000000,
        website: "https://bitcoin.org",
        fiat_options: ["USD", "EUR"],
        payment_preference: "lightning",
      });
      expect(profile.storefront).toBeUndefined();
      expect(profile.storefrontUrl).toBeUndefined();
    });

    it("parses kind 30019 shop profiles and derives storefrontUrl only for non-empty string shopSlug", () => {
      const validShop = parseProfileEvent(
        createNip99Event({
          kind: 30019,
          content: JSON.stringify({
            name: "Austin Leatherworks",
            paymentMethodDiscounts: { cashu: 5 },
            freeShippingThreshold: 0,
            freeShippingCurrency: "USD",
            storefront: { shopSlug: " austin-leather " },
          }),
        })
      );

      expect(validShop.paymentMethodDiscounts).toEqual({ cashu: 5 });
      expect(validShop.freeShippingThreshold).toBe(0);
      expect(validShop.freeShippingCurrency).toBe("USD");
      expect(validShop.storefrontUrl).toBe("/shop/austin-leather");

      const shopWithoutStorefront = parseProfileEvent(
        createNip99Event({
          kind: 30019,
          content: JSON.stringify({ name: "Minimal Shop" }),
        })
      );
      expect(shopWithoutStorefront.storefront).toBeUndefined();
      expect(shopWithoutStorefront.storefrontUrl).toBeUndefined();

      for (const storefront of [
        { shopSlug: "" },
        { shopSlug: "   " },
        { shopSlug: 42 },
        ["not-an-object"],
        null,
      ]) {
        const parsed = parseProfileEvent(
          createNip99Event({
            kind: 30019,
            content: JSON.stringify({ storefront }),
          })
        );
        expect(parsed.storefront).toEqual(storefront);
        expect(parsed.storefrontUrl).toBeUndefined();
      }
    });

    it.each(["{malformed-json", "[]", '"just-a-string"', "null"])(
      "falls back to empty string fields when profile content is %s",
      (content) => {
        const profile = parseProfileEvent(
          createNip99Event({ kind: 0, content })
        );

        expect(profile).toEqual({
          pubkey: SELLER_A_PUBKEY,
          kind: 0,
          name: "",
          displayName: "",
          about: "",
          picture: "",
          banner: "",
          lud16: "",
          nip05: "",
          createdAt: 1710000000,
        });
      }
    );
  });

  describe("parseReviewEvent", () => {
    it("parses kind 31555 review ratings, optional d tag, and matchConfidence while rejecting malformed or unsafe rating keys", () => {
      const review = parseReviewEvent(
        createNip99Event({
          kind: 31555,
          content: "Fast shipping and sturdy stitching!",
          tags: [
            ["d", `a:30402:${SELLER_A_PUBKEY}:leather-bifold-wallet`],
            ["rating", "1", "thumb"],
            ["rating", "0.8", "quality"],
            ["rating", "0.95", "quality"],
            ["rating", "not-a-number", "delivery"],
            ["rating", "1"],
            ["rating", "1", "   "],
            ["rating", "1", "__proto__"],
            ["rating", "1", "constructor"],
            ["rating", "1", "prototype"],
          ],
        }),
        "legacy_fallback"
      );

      expect(review).toEqual({
        id: "1".repeat(64),
        pubkey: SELLER_A_PUBKEY,
        d: `a:30402:${SELLER_A_PUBKEY}:leather-bifold-wallet`,
        content: "Fast shipping and sturdy stitching!",
        ratings: {
          thumb: 1,
          quality: 0.95,
        },
        createdAt: 1710000000,
        matchConfidence: "legacy_fallback",
      });
      expect(
        Object.prototype.hasOwnProperty.call(review.ratings, "__proto__")
      ).toBe(false);
      expect(
        Object.prototype.hasOwnProperty.call(review.ratings, "constructor")
      ).toBe(false);
    });

    it("handles reviews without d tag, ratings, or string content", () => {
      const review = parseReviewEvent({
        ...createNip99Event({ kind: 31555, tags: [] }),
        content: undefined as unknown as string,
      });

      expect(review).toEqual({
        id: "1".repeat(64),
        pubkey: SELLER_A_PUBKEY,
        content: "",
        ratings: {},
        createdAt: 1710000000,
      });
      expect(review).not.toHaveProperty("d");
      expect(review).not.toHaveProperty("matchConfidence");
    });
  });
});
