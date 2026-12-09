import { sanitizeUrl } from "@braintree/sanitize-url";
import {
  StorefrontConfig,
  StorefrontFooter,
  StorefrontNavLink,
  StorefrontPage,
  StorefrontSection,
  StorefrontSocialLink,
} from "@/utils/types/types";

const BLOCKED_URL = "about:blank";
const ABSOLUTE_SCHEME_RE = /^[a-zA-Z][a-zA-Z\d+.-]*:/;
const EXTERNAL_HREF_RE = /^(https?:|mailto:|tel:)/i;
const SECTION_CTA_SCHEME_RE = /^https?:/i;
const BLOCKED_SCHEME_RE = /^(javascript|vbscript|data|file|blob):/i;
const STRIP_INVISIBLE_RE =
  /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u2028\u2029\uFEFF\s]/g;

function stripInvisible(value: string): string {
  return value.replace(STRIP_INVISIBLE_RE, "");
}

function hasBlockedScheme(value: string): boolean {
  return BLOCKED_SCHEME_RE.test(stripInvisible(value));
}

function safeSegment(segment: string): string {
  if (!segment || segment === "." || segment === "..") return "";
  try {
    return encodeURIComponent(decodeURIComponent(segment));
  } catch {
    return encodeURIComponent(segment);
  }
}

function normalizeRelativeShopPath(value: string, shopSlug: string): string {
  const trimmed = value.trim();
  const [pathPart = "", ...rest] = trimmed.split(/[?#]/);
  const suffix = rest.length ? trimmed.slice(pathPart.length) : "";
  const segments = pathPart
    .replace(/^\/+/, "")
    .split("/")
    .map(safeSegment)
    .filter(Boolean);
  const safePath = segments.join("/");
  const base = shopSlug ? `/shop/${shopSlug}` : "";
  if (!safePath) return base || "/";
  return `${base}/${safePath}${suffix}`;
}

export function sanitizeStorefrontHref(
  value: string | undefined,
  fallback: string
): string {
  const trimmed = value?.trim();
  if (!trimmed) return fallback;
  if (trimmed.startsWith("#")) return trimmed;
  if (hasBlockedScheme(trimmed)) return fallback;

  const sanitized = sanitizeUrl(trimmed);
  if (!sanitized || sanitized === BLOCKED_URL) return fallback;
  if (hasBlockedScheme(sanitized)) return fallback;

  return sanitized;
}

export function sanitizeStorefrontSectionLink(
  value: string | undefined,
  fallback = "#products"
): string {
  const trimmed = value?.trim();
  if (!trimmed) return fallback;
  if (trimmed.startsWith("#")) return trimmed;
  if (trimmed.startsWith("/")) {
    const sanitized = sanitizeStorefrontHref(trimmed, fallback);
    return sanitized.startsWith("/") ? sanitized : fallback;
  }
  const cleaned = stripInvisible(trimmed);
  if (!SECTION_CTA_SCHEME_RE.test(cleaned)) return fallback;
  return sanitizeStorefrontHref(trimmed, fallback);
}

export function sanitizeStorefrontSocialLink(
  value: string | undefined,
  fallback = "#"
): string {
  return sanitizeStorefrontHref(value, fallback);
}

export function sanitizeStorefrontNavHref(
  link: StorefrontNavLink,
  shopSlug: string,
  fallback?: string
): string {
  const safeFallback = fallback || (shopSlug ? `/shop/${shopSlug}` : "/");
  const trimmed = link.href?.trim();

  if (!trimmed) return safeFallback;
  if (link.isPage) return normalizeRelativeShopPath(trimmed, shopSlug);
  if (trimmed.startsWith("#")) return trimmed;
  if (trimmed.startsWith("/")) {
    if (hasBlockedScheme(trimmed)) return safeFallback;
    return sanitizeStorefrontHref(trimmed, safeFallback);
  }
  if (ABSOLUTE_SCHEME_RE.test(stripInvisible(trimmed))) {
    return sanitizeStorefrontHref(trimmed, safeFallback);
  }

  return normalizeRelativeShopPath(trimmed, shopSlug);
}

export function isExternalStorefrontHref(href: string): boolean {
  return EXTERNAL_HREF_RE.test(href);
}

/** Query parameter that tells the Shopstr cart and listing pages which shop the shopper came from. */
export const STOREFRONT_SELLER_PARAM = "storefront";

const PUBKEY_RE = /^[0-9a-f]{64}$/;

/** App routes that only the Shopstr domain serves. */
const SHOPSTR_APP_ROUTES = new Set([
  "listing",
  "cart",
  "order-summary",
  "orders",
  "my-listings",
  "wallet",
  "communities",
  "marketplace",
  "settings",
]);

/** Built-in /shop/<slug>/<page> pages that only render on the Shopstr domain. */
const SHOPSTR_SHOP_PAGES = new Set([
  "orders",
  "order-confirmation",
  "my-listings",
  "wallet",
  "community",
]);

/** Pages that read the storefront seller from storage when they load. */
const SELLER_SCOPED_ROUTES = new Set(["listing", "cart"]);

export function isStorefrontSellerPubkey(value: unknown): value is string {
  return typeof value === "string" && PUBKEY_RE.test(value);
}

export type ShopstrHandoff = {
  origin: string;
  shopSlug: string;
  sellerPubkey: string;
};

/**
 * On a custom domain, returns the Shopstr URL for a storefront link into the
 * buying flow (product, cart, checkout, orders), or null when the link should
 * stay on the custom domain.
 */
export function getShopstrHandoffHref(
  href: string,
  handoff: ShopstrHandoff | null | undefined
): string | null {
  if (!handoff || !href.startsWith("/") || href.startsWith("//")) return null;

  let url: URL;
  try {
    url = new URL(href, handoff.origin);
  } catch {
    return null;
  }
  if (url.origin !== handoff.origin) return null;

  const [first, second, third, ...rest] = url.pathname
    .split("/")
    .filter(Boolean);
  const isAppRoute = !!first && SHOPSTR_APP_ROUTES.has(first);
  const isShopPage =
    first === "shop" &&
    !!handoff.shopSlug &&
    second === handoff.shopSlug &&
    !!third &&
    rest.length === 0 &&
    SHOPSTR_SHOP_PAGES.has(third);
  if (!isAppRoute && !isShopPage) return null;

  if (
    isAppRoute &&
    SELLER_SCOPED_ROUTES.has(first) &&
    isStorefrontSellerPubkey(handoff.sellerPubkey)
  ) {
    url.searchParams.set(STOREFRONT_SELLER_PARAM, handoff.sellerPubkey);
  }
  return url.toString();
}

function sanitizeSection(section: StorefrontSection): StorefrontSection {
  if (!section.ctaLink) return section;

  return {
    ...section,
    ctaLink: sanitizeStorefrontSectionLink(section.ctaLink),
  };
}

function sanitizePage(page: StorefrontPage): StorefrontPage {
  return {
    ...page,
    sections: page.sections.map(sanitizeSection),
  };
}

function sanitizeFooter(
  footer: StorefrontFooter,
  shopSlug: string
): StorefrontFooter {
  return {
    ...footer,
    socialLinks: footer.socialLinks?.map((link): StorefrontSocialLink => ({
      ...link,
      url: sanitizeStorefrontSocialLink(link.url),
    })),
    navLinks: footer.navLinks?.map((link): StorefrontNavLink => ({
      ...link,
      href: sanitizeStorefrontNavHref(link, shopSlug),
    })),
  };
}

export function sanitizeStorefrontConfigLinks(
  storefront: StorefrontConfig
): StorefrontConfig {
  const shopSlug = storefront.shopSlug || "";

  return {
    ...storefront,
    sections: storefront.sections?.map(sanitizeSection),
    pages: storefront.pages?.map(sanitizePage),
    navLinks: storefront.navLinks?.map((link): StorefrontNavLink => ({
      ...link,
      href: sanitizeStorefrontNavHref(link, shopSlug),
    })),
    footer: storefront.footer
      ? sanitizeFooter(storefront.footer, shopSlug)
      : storefront.footer,
  };
}
