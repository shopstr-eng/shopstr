import {
  getStorefrontSlugProblem,
  normalizeStorefrontSlugInput,
  RESERVED_STOREFRONT_SLUGS,
  sanitizeStorefrontSlug,
} from "@/utils/storefront-slug";

describe("storefront slug helpers", () => {
  it("sanitizes to a DNS-safe label", () => {
    expect(sanitizeStorefrontSlug("  My Shop!! ")).toBe("my-shop");
    expect(sanitizeStorefrontSlug("--a--b--")).toBe("a-b");
    expect(sanitizeStorefrontSlug(`${"a".repeat(62)}-b`)).toBe("a".repeat(62));
  });

  it("keeps a trailing hyphen while typing so hyphenated names can be typed", () => {
    let value = "";
    for (const key of "my-shop") {
      value = normalizeStorefrontSlugInput(value + key);
    }
    expect(value).toBe("my-shop");
    expect(normalizeStorefrontSlugInput("-My Shop")).toBe("my-shop");
  });

  it("flags short and reserved names", () => {
    expect(getStorefrontSlugProblem("a")).toBe("too-short");
    expect(getStorefrontSlugProblem("")).toBe("too-short");
    expect(getStorefrontSlugProblem("privacy")).toBe("reserved");
    expect(getStorefrontSlugProblem("coffee")).toBeNull();
  });

  it("reserves every app route the server rejects", () => {
    expect(RESERVED_STOREFRONT_SLUGS).toEqual(
      expect.arrayContaining([
        "my-listings",
        "order-summary",
        "about",
        "terms",
        "marketplace",
      ])
    );
  });
});
