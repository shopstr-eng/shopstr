import {
  isExternalStorefrontHref,
  sanitizeStorefrontConfigLinks,
  sanitizeStorefrontHref,
  sanitizeStorefrontNavHref,
  sanitizeStorefrontSectionLink,
  sanitizeStorefrontSocialLink,
} from "@/utils/storefront-links";

describe("storefront link sanitization", () => {
  it("blocks javascript urls in section CTAs", () => {
    expect(sanitizeStorefrontSectionLink("javascript:alert(1)")).toBe(
      "#products"
    );
  });

  it("blocks javascript urls in social links", () => {
    expect(sanitizeStorefrontSocialLink("javascript:alert(1)")).toBe("#");
  });

  it("converts page nav links into shop-relative routes", () => {
    expect(
      sanitizeStorefrontNavHref(
        { label: "Orders", href: "orders", isPage: true },
        "securityshop"
      )
    ).toBe("/shop/securityshop/orders");
  });

  it("keeps page nav links usable after saving and resaving", () => {
    const link = {
      label: "About",
      href: "about?from=menu#story",
      isPage: true,
    };
    const saved = sanitizeStorefrontConfigLinks({
      shopSlug: "securityshop",
      navLinks: [link],
      footer: { navLinks: [link] },
    });
    const expectedHref = "/shop/securityshop/about?from=menu#story";
    const expectedLink = { ...link, href: expectedHref };

    expect(saved.navLinks).toEqual([expectedLink]);
    expect(saved.footer?.navLinks).toEqual([expectedLink]);
    expect(sanitizeStorefrontConfigLinks(saved)).toEqual(saved);
  });

  it("updates saved page links across shop renames without changing custom links", () => {
    const page = {
      label: "About",
      href: "about?from=menu#story",
      isPage: true,
    };
    const custom = { label: "Other shop", href: "/shop/coffee/about" };
    const saved = sanitizeStorefrontConfigLinks({
      shopSlug: "coffee",
      navLinks: [page, custom],
      footer: { navLinks: [page] },
    });
    const renamed = sanitizeStorefrontConfigLinks({
      ...saved,
      shopSlug: "beans",
    });
    const updated = { ...page, href: "/shop/beans/about?from=menu#story" };
    expect(renamed.navLinks).toEqual([updated, custom]);
    expect(renamed.footer?.navLinks).toEqual([updated]);
    expect(sanitizeStorefrontConfigLinks(renamed)).toEqual(renamed);
  });

  it("repairs already repeated paths from earlier shop names on rename", () => {
    expect(
      sanitizeStorefrontNavHref(
        {
          label: "About",
          href: "/shop/beans/shop/coffee/shop/coffee/about",
          isPage: true,
        },
        "roastery"
      )
    ).toBe("/shop/roastery/about");
  });

  it("repairs page links with repeated shop paths from earlier saves", () => {
    expect(
      sanitizeStorefrontNavHref(
        {
          label: "About",
          href: "/shop/securityshop/shop/securityshop/shop/securityshop/about?from=menu#story",
          isPage: true,
        },
        "securityshop"
      )
    ).toBe("/shop/securityshop/about?from=menu#story");
  });

  it("keeps the query and fragment on a saved link to the shop homepage", () => {
    expect(
      sanitizeStorefrontNavHref(
        {
          label: "Shop",
          href: "/shop/securityshop?from=menu#products",
          isPage: true,
        },
        "securityshop"
      )
    ).toBe("/shop/securityshop?from=menu#products");
  });

  it("falls back when custom nav links use blocked schemes", () => {
    expect(
      sanitizeStorefrontNavHref(
        { label: "Malicious", href: "javascript:alert(1)" },
        "securityshop"
      )
    ).toBe("/shop/securityshop");
  });

  it("preserves safe external href detection", () => {
    expect(isExternalStorefrontHref("https://shopstr.market")).toBe(true);
    expect(isExternalStorefrontHref("mailto:test@shopstr.market")).toBe(true);
    expect(isExternalStorefrontHref("/shop/securityshop")).toBe(false);
  });

  describe("scheme bypass attempts", () => {
    it.each([
      "JaVaScRiPt:alert(1)",
      " javascript:alert(1)",
      "\tjavascript:alert(1)",
      "java\tscript:alert(1)",
      "java\nscript:alert(1)",
      "java\u200Bscript:alert(1)",
      "\u00A0javascript:alert(1)",
      "VBScript:msgbox(1)",
      "data:text/html,<script>alert(1)</script>",
      "file:///etc/passwd",
      "blob:https://evil/abc",
    ])("rejects %s in section CTAs", (input) => {
      expect(sanitizeStorefrontSectionLink(input)).toBe("#products");
    });

    it.each([
      "JaVaScRiPt:alert(1)",
      " javascript:alert(1)",
      "java\tscript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
    ])("rejects %s in social links", (input) => {
      expect(sanitizeStorefrontSocialLink(input)).toBe("#");
    });

    it.each([
      "JaVaScRiPt:alert(1)",
      "java\tscript:alert(1)",
      "data:text/html,x",
    ])("rejects %s in nav hrefs", (input) => {
      expect(
        sanitizeStorefrontNavHref({ label: "x", href: input }, "securityshop")
      ).toBe("/shop/securityshop");
    });
  });

  describe("section CTA scheme allow-list", () => {
    it("allows http and https", () => {
      expect(sanitizeStorefrontSectionLink("https://shopstr.market")).toBe(
        "https://shopstr.market"
      );
      expect(sanitizeStorefrontSectionLink("http://shopstr.market")).toBe(
        "http://shopstr.market"
      );
    });

    it("allows in-page anchors", () => {
      expect(sanitizeStorefrontSectionLink("#products")).toBe("#products");
      expect(sanitizeStorefrontSectionLink("#contact")).toBe("#contact");
    });

    it("allows site-relative paths", () => {
      expect(sanitizeStorefrontSectionLink("/shop/securityshop/about")).toBe(
        "/shop/securityshop/about"
      );
    });

    it("rejects mailto and tel in section CTAs", () => {
      expect(sanitizeStorefrontSectionLink("mailto:a@b.com")).toBe("#products");
      expect(sanitizeStorefrontSectionLink("tel:+15551234")).toBe("#products");
    });
  });

  describe("isPage path traversal", () => {
    it("strips parent-segment traversal", () => {
      expect(
        sanitizeStorefrontNavHref(
          { label: "Bad", href: "../../evil", isPage: true },
          "securityshop"
        )
      ).toBe("/shop/securityshop/evil");
    });

    it("strips current-segment dots", () => {
      expect(
        sanitizeStorefrontNavHref(
          { label: "Bad", href: "./evil", isPage: true },
          "securityshop"
        )
      ).toBe("/shop/securityshop/evil");
    });

    it("URL-encodes unsafe characters in page slugs", () => {
      expect(
        sanitizeStorefrontNavHref(
          { label: "Bad", href: "evil page", isPage: true },
          "securityshop"
        )
      ).toBe("/shop/securityshop/evil%20page");
    });

    it("does not let bare-relative custom links escape via traversal", () => {
      expect(
        sanitizeStorefrontNavHref(
          { label: "Bad", href: "../../etc/passwd" },
          "securityshop"
        )
      ).toBe("/shop/securityshop/etc/passwd");
    });
  });

  describe("empty shopSlug", () => {
    it("does not produce double-slash paths for nav fallback", () => {
      expect(
        sanitizeStorefrontNavHref(
          { label: "x", href: "javascript:alert(1)" },
          ""
        )
      ).toBe("/");
    });

    it("does not produce double-slash for isPage with empty slug", () => {
      expect(
        sanitizeStorefrontNavHref(
          { label: "x", href: "orders", isPage: true },
          ""
        )
      ).toBe("/orders");
    });
  });

  it("sanitizeStorefrontHref allows safe external schemes", () => {
    expect(sanitizeStorefrontHref("https://shopstr.market", "#")).toBe(
      "https://shopstr.market"
    );
    expect(sanitizeStorefrontHref("mailto:a@b.com", "#")).toBe(
      "mailto:a@b.com"
    );
  });

  it("sanitizes stored storefront config links before publish", () => {
    const sanitized = sanitizeStorefrontConfigLinks({
      shopSlug: "securityshop",
      sections: [
        {
          id: "s1",
          type: "hero",
          ctaText: "Click",
          ctaLink: "javascript:alert(1)",
        },
      ],
      pages: [
        {
          id: "terms",
          title: "Terms",
          slug: "terms",
          sections: [
            {
              id: "p1",
              type: "about",
              ctaText: "Learn more",
              ctaLink: "java\tscript:alert(1)",
            },
          ],
        },
      ],
      navLinks: [{ label: "Docs", href: "javascript:alert(1)" }],
      footer: {
        socialLinks: [{ platform: "website", url: "javascript:alert(1)" }],
        navLinks: [{ label: "Custom", href: "javascript:alert(1)" }],
      },
    });

    expect(sanitized.sections?.[0]?.ctaLink).toBe("#products");
    expect(sanitized.pages?.[0]?.sections[0]?.ctaLink).toBe("#products");
    expect(sanitized.navLinks?.[0]?.href).toBe("/shop/securityshop");
    expect(sanitized.footer?.socialLinks?.[0]?.url).toBe("#");
    expect(sanitized.footer?.navLinks?.[0]?.href).toBe("/shop/securityshop");
  });
});
