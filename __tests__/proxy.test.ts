/**
 * @jest-environment node
 */
import { NextRequest } from "next/server";
import { nip19 } from "nostr-tools";
import { proxy } from "@/proxy";

function run(host: string, path = "/") {
  return proxy(new NextRequest(`http://${host}${path}`, { headers: { host } }));
}

function rewriteTarget(response: Response) {
  return response.headers.get("x-middleware-rewrite");
}

describe("proxy host routing", () => {
  const originalMaintenance = process.env.SHOPSTR_MAINTENANCE_MODE;
  const originalReadOnly = process.env.SHOPSTR_READ_ONLY;

  afterEach(() => {
    if (originalMaintenance === undefined) {
      delete process.env.SHOPSTR_MAINTENANCE_MODE;
    } else {
      process.env.SHOPSTR_MAINTENANCE_MODE = originalMaintenance;
    }
    if (originalReadOnly === undefined) delete process.env.SHOPSTR_READ_ONLY;
    else process.env.SHOPSTR_READ_ONLY = originalReadOnly;
  });

  it("rewrites pages to /maintenance when maintenance mode is on", () => {
    process.env.SHOPSTR_MAINTENANCE_MODE = "true";
    const target = rewriteTarget(run("shopstr.market", "/marketplace"));
    expect(target).toContain("/maintenance");
  });

  it("lets health checks through during maintenance", () => {
    process.env.SHOPSTR_MAINTENANCE_MODE = "true";
    const response = run("shopstr.market", "/api/health");
    expect(response.status).toBe(200);
  });

  it.each([
    ["listing", 30402, "/listing/"],
    ["community", 34550, "/communities/"],
  ])("redirects a short %s link to its page", (_name, kind, prefix) => {
    const naddr = nip19.naddrEncode({
      kind,
      pubkey: "a".repeat(64),
      identifier: "example",
    });
    const response = run("shopstr.market", `/${naddr}`);
    expect(response.status).toBe(307);
    const location = new URL(response.headers.get("location")!);
    expect(location.pathname).toBe(`${prefix}${naddr}`);
  });

  it("rewrites a Shopstr subdomain to the shop page", () => {
    const target = rewriteTarget(run("farm.shopstr.market", "/items"));
    expect(target).toContain("/shop/farm/items");
  });

  it("redirects www to the bare domain", () => {
    const response = run("www.shopstr.market", "/x");
    expect(response.status).toBe(301);
    expect(response.headers.get("location")).toContain("//shopstr.market/");
  });

  it("sends a custom domain to the custom domain page", () => {
    const target = rewriteTarget(
      run("shop.example.com", "/shop/farm/return-policy")
    );
    const url = new URL(target!);
    expect(url.pathname).toBe("/shop/_custom-domain");
    expect(url.searchParams.get("domain")).toBe("shop.example.com");
    expect(url.searchParams.get("path")).toBe("/shop/farm/return-policy");
  });

  it("treats a custom domain that merely contains the Shopstr name as a custom domain", () => {
    const target = rewriteTarget(run("myshopstr.market"));
    expect(target).toContain("/shop/_custom-domain");
    expect(target).toContain("domain=myshopstr.market");
  });

  it("treats a custom domain that contains replit as a custom domain", () => {
    const target = rewriteTarget(run("replitfans.com"));
    expect(target).toContain("/shop/_custom-domain");
  });

  it.each([
    "localhost:3000",
    "127.0.0.1:5000",
    "abc.picard.replit.dev",
    "shopstr.vercel.app",
  ])("leaves the dev host %s alone", (host) => {
    expect(rewriteTarget(run(host))).toBeNull();
  });

  // These are the API routes a storefront on a custom domain calls.
  it.each([
    "/api/storefront/custom-domain",
    "/api/db/fetch-products",
    "/api/db/fetch-profiles",
    "/api/db/fetch-reviews",
    "/api/db/fetch-communities",
    "/api/nostr/fetch",
    "/api/lightning/invoice",
    "/api/cashu/validate-mint",
  ])("lets a custom domain reach %s", (path) => {
    const response = run("shop.example.com", path);
    expect(response.status).toBe(200);
    expect(rewriteTarget(response)).toBeNull();
  });

  // There is no /api/stripe route, so nothing should be let through for it.
  it("blocks /api/stripe/checkout on a custom domain", () => {
    expect(run("shop.example.com", "/api/stripe/checkout").status).toBe(403);
  });

  // Probes reach a pod by its IP, and self-hosted sites use their own domain.
  it.each([
    ["10.0.0.5:3000", "/api/health"],
    ["10.0.0.5:3000", "/api/health/ready"],
    ["shop.selfhost.example", "/api/health"],
    ["shop.selfhost.example", "/api/health/ready"],
  ])("lets %s reach %s", (host, path) => {
    const response = run(host, path);
    expect(response.status).toBe(200);
    expect(rewriteTarget(response)).toBeNull();
  });

  it("blocks other API routes on a custom domain", async () => {
    const response = run("shop.example.com", "/api/db/fetch-messages");
    expect(response.status).toBe(403);
  });

  describe("Shopstr subdomain storefront routing", () => {
    it.each([
      "/_next/static/chunks/main.js",
      "/_next/image?url=%2Flogo.png&w=256&q=75",
      "/api/storefront/lookup?slug=farm",
      "/api/db/fetch-products",
      "/api/health",
      "/shopstr.ico",
      "/manifest.json",
      "/shopstr-2000x2000.png",
      "/robots.txt",
    ])("does not rewrite %s on a Shopstr subdomain", (path) => {
      const response = run("farm.shopstr.market", path);
      expect(response.status).toBe(200);
      expect(rewriteTarget(response)).toBeNull();
    });

    it("preserves query parameters when rewriting a Shopstr subdomain page", () => {
      const target = rewriteTarget(
        run("farm.shopstr.market", "/items?sort=price&category=honey")
      );
      const url = new URL(target!);
      expect(url.hostname).toBe("farm.shopstr.market");
      expect(url.pathname).toBe("/shop/farm/items");
      expect(url.search).toBe("?sort=price&category=honey");
    });

    it("does not double-prefix paths that already start with /shop/<subdomain>", () => {
      const rootTarget = rewriteTarget(
        run("farm.shopstr.market", "/shop/farm")
      );
      const rootUrl = new URL(rootTarget!);
      expect(rootUrl.hostname).toBe("farm.shopstr.market");
      expect(rootUrl.pathname).toBe("/shop/farm");

      const subTarget = rewriteTarget(
        run("farm.shopstr.market", "/shop/farm/return-policy?tab=details")
      );
      const subUrl = new URL(subTarget!);
      expect(subUrl.hostname).toBe("farm.shopstr.market");
      expect(subUrl.pathname).toBe("/shop/farm/return-policy");
      expect(subUrl.search).toBe("?tab=details");
    });

    it("rewrites the root path of a Shopstr subdomain to /shop/<subdomain>", () => {
      const target = rewriteTarget(run("farm.shopstr.market", "/"));
      const url = new URL(target!);
      expect(url.hostname).toBe("farm.shopstr.market");
      expect(url.pathname).toBe("/shop/farm");
    });

    it("leaves reserved api subdomain alone", () => {
      expect(rewriteTarget(run("api.shopstr.market", "/v1"))).toBeNull();
    });

    it("handles uppercase and port-qualified Shopstr subdomain and www hosts", () => {
      const subTarget = rewriteTarget(run("FARM.SHOPSTR.MARKET:443", "/about"));
      const subUrl = new URL(subTarget!);
      expect(subUrl.hostname).toBe("farm.shopstr.market");
      expect(subUrl.pathname).toBe("/shop/farm/about");

      const wwwResponse = run("WWW.SHOPSTR.MARKET:443", "/marketplace?q=btc");
      expect(wwwResponse.status).toBe(301);
      const location = new URL(wwwResponse.headers.get("location")!);
      expect(location.hostname).toBe("shopstr.market");
      expect(location.pathname).toBe("/marketplace");
      expect(location.search).toBe("?q=btc");
    });
  });
});
