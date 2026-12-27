// Shared by the shop settings form and /api/storefront/register-slug so the
// form never reports a name as available that the server would reject.

export const STOREFRONT_SLUG_MIN_LENGTH = 2;

export const RESERVED_STOREFRONT_SLUGS = [
  "www",
  "api",
  "app",
  "admin",
  "mail",
  "ftp",
  "shop",
  "marketplace",
  "settings",
  "orders",
  "cart",
  "listing",
  "auth",
  "onboarding",
  "wallet",
  "communities",
  "help",
  "support",
  "blog",
  "docs",
  "status",
  "my-listings",
  "about",
  "contact",
  "faq",
  "privacy",
  "terms",
  "order-summary",
];

export function sanitizeStorefrontSlug(input: string): string {
  const slug = input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .substring(0, 63);
  // the cut can land right after a hyphen, and a DNS label cannot end on one
  return slug.replace(/-+$/, "");
}

// Light cleanup while the seller types. It keeps a trailing hyphen so
// "my-shop" can be typed one key at a time; sanitizeStorefrontSlug runs
// before the value is checked or saved.
export function normalizeStorefrontSlugInput(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-/, "")
    .substring(0, 63);
}

export type StorefrontSlugProblem = "too-short" | "reserved";

// Checks that need no server round trip. Expects an already sanitized slug.
export function getStorefrontSlugProblem(
  slug: string
): StorefrontSlugProblem | null {
  if (slug.length < STOREFRONT_SLUG_MIN_LENGTH) return "too-short";
  if (RESERVED_STOREFRONT_SLUGS.includes(slug)) return "reserved";
  return null;
}
