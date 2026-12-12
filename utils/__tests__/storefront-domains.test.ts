import {
  DEFAULT_SHOPSTR_ORIGIN,
  getShopstrBaseDomain,
  getShopstrOrigin,
  isLocalOrReplitHost,
  isSameOrSubdomain,
  normalizeCustomDomain,
} from "@/utils/storefront-domains";

describe("normalizeCustomDomain", () => {
  it.each([
    ["shop.example.com", "shop.example.com"],
    ["  Shop.Example.COM  ", "shop.example.com"],
    ["shop.example.com.", "shop.example.com"],
    ["example.co.uk", "example.co.uk"],
    ["xn--bcher-kva.example", "xn--bcher-kva.example"],
    ["my-shop.example.com", "my-shop.example.com"],
    ["myshopstr.market", "myshopstr.market"],
  ])("accepts %j", (input, expected) => {
    expect(normalizeCustomDomain(input)).toBe(expected);
  });

  it.each([
    undefined,
    null,
    42,
    {},
    ["a.com"],
    "",
    "   ",
    "localhost",
    "app.localhost",
    "example",
    "1.2.3.4",
    "a b.com",
    "a.com/path",
    "https://a.com",
    "a.com:8080",
    "-a.example.com",
    "a-.example.com",
    "a..example.com",
    ".example.com",
    "exa_mple.com",
    `${"a".repeat(64)}.com`,
    `${"a.".repeat(130)}com`,
    "shopstr.market",
    "SHOPSTR.STORE",
    "www.shopstr.market",
    "evil.shopstr.store",
  ])("rejects %j", (input) => {
    expect(normalizeCustomDomain(input)).toBeNull();
  });
});

describe("isSameOrSubdomain", () => {
  it("matches the domain itself and its subdomains only", () => {
    expect(isSameOrSubdomain("shopstr.market", "shopstr.market")).toBe(true);
    expect(isSameOrSubdomain("a.shopstr.market", "shopstr.market")).toBe(true);
    expect(isSameOrSubdomain("A.Shopstr.Market", "shopstr.market")).toBe(true);
    expect(isSameOrSubdomain("evilshopstr.market", "shopstr.market")).toBe(
      false
    );
    expect(isSameOrSubdomain("shopstr.market.evil.com", "shopstr.market")).toBe(
      false
    );
  });
});

describe("getShopstrBaseDomain", () => {
  it.each([
    ["shopstr.market", "shopstr.market"],
    ["www.shopstr.market", "shopstr.market"],
    ["farm.shopstr.store", "shopstr.store"],
    ["shopstr.market:3000", "shopstr.market"],
    ["FARM.SHOPSTR.MARKET", "shopstr.market"],
  ])("maps %s to %s", (host, expected) => {
    expect(getShopstrBaseDomain(host)).toBe(expected);
  });

  it.each([
    "myshopstr.market",
    "shopstr.market.evil.com",
    "shopstr.marketplace.com",
    "example.com",
    "",
  ])("does not treat %j as a Shopstr host", (host) => {
    expect(getShopstrBaseDomain(host)).toBeNull();
  });
});

describe("isLocalOrReplitHost", () => {
  it.each([
    "localhost",
    "localhost:3000",
    "127.0.0.1:5000",
    "app.localhost",
    "abc.picard.replit.dev",
    "abc.replit.app",
    "abc.id.repl.co",
    "replit.com",
  ])("treats %s as a dev host", (host) => {
    expect(isLocalOrReplitHost(host)).toBe(true);
  });

  it.each([
    "shop.example.com",
    "replitfans.com",
    "mylocalhost.com",
    "localhost.example.com",
  ])("does not treat %s as a dev host", (host) => {
    expect(isLocalOrReplitHost(host)).toBe(false);
  });
});

describe("getShopstrOrigin", () => {
  it("falls back to the main Shopstr domain when no base URL is set", () => {
    expect(getShopstrOrigin(undefined)).toBe("https://shopstr.market");
    expect(getShopstrOrigin("")).toBe(DEFAULT_SHOPSTR_ORIGIN);
  });

  it("uses the origin of a configured base URL", () => {
    expect(getShopstrOrigin("https://shopstr.store/some/path?x=1")).toBe(
      "https://shopstr.store"
    );
    expect(getShopstrOrigin("http://localhost:5000")).toBe(
      "http://localhost:5000"
    );
  });

  it.each(["not a url", "javascript:alert(1)", "ftp://shopstr.market"])(
    "ignores the unusable base URL %j",
    (baseUrl) => {
      expect(getShopstrOrigin(baseUrl)).toBe(DEFAULT_SHOPSTR_ORIGIN);
    }
  );

  it("reads NEXT_PUBLIC_BASE_URL by default", () => {
    const original = process.env.NEXT_PUBLIC_BASE_URL;
    try {
      process.env.NEXT_PUBLIC_BASE_URL = "https://shopstr.store";
      expect(getShopstrOrigin()).toBe("https://shopstr.store");
      delete process.env.NEXT_PUBLIC_BASE_URL;
      expect(getShopstrOrigin()).toBe(DEFAULT_SHOPSTR_ORIGIN);
    } finally {
      if (original === undefined) delete process.env.NEXT_PUBLIC_BASE_URL;
      else process.env.NEXT_PUBLIC_BASE_URL = original;
    }
  });
});
