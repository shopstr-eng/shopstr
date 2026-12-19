// Pure helpers (no Node imports) so proxy.ts can use them too.

export const SHOPSTR_DOMAINS = ["shopstr.market", "shopstr.store"];

const LABEL_REGEX = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

function stripPort(host: string): string {
  return host.trim().toLowerCase().replace(/:\d+$/, "");
}

/** True when `name` is `domain` itself or a subdomain of it. */
export function isSameOrSubdomain(name: string, domain: string): boolean {
  const lowered = name.toLowerCase();
  const target = domain.toLowerCase();
  return lowered === target || lowered.endsWith(`.${target}`);
}

/** Returns the Shopstr domain a host belongs to, or null. */
export function getShopstrBaseDomain(host: string): string | null {
  const hostname = stripPort(host);
  for (const domain of SHOPSTR_DOMAINS) {
    if (isSameOrSubdomain(hostname, domain)) return domain;
  }
  return null;
}

/** Hosts that serve the app itself during development, never a custom domain. */
export function isLocalOrReplitHost(host: string): boolean {
  const hostname = stripPort(host);
  return (
    hostname === "127.0.0.1" ||
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    ["replit.com", "replit.dev", "replit.app", "repl.co"].some((domain) =>
      isSameOrSubdomain(hostname, domain)
    )
  );
}

/**
 * Cleans up a custom domain and returns it, or null when it is not a valid
 * public hostname we are willing to store.
 */
export function normalizeCustomDomain(input: unknown): string | null {
  if (typeof input !== "string") return null;

  const domain = input.trim().toLowerCase().replace(/\.$/, "");
  if (!domain || domain.length > 253) return null;

  const labels = domain.split(".");
  if (labels.length < 2) return null;
  if (!labels.every((label) => LABEL_REGEX.test(label))) return null;

  // A numeric last label means an IP address, not a domain name.
  if (/^\d+$/.test(labels[labels.length - 1]!)) return null;

  if (domain === "localhost" || domain.endsWith(".localhost")) return null;
  if (getShopstrBaseDomain(domain)) return null;

  return domain;
}

/** Used when NEXT_PUBLIC_BASE_URL is unset; custom domains CNAME to it. */
export const DEFAULT_SHOPSTR_ORIGIN = "https://shopstr.market";

/**
 * The Shopstr origin that serves the cart, checkout and orders. Reads
 * NEXT_PUBLIC_BASE_URL like the MCP handler does and falls back to the main
 * Shopstr domain when it is unset or not an http(s) URL.
 */
export function getShopstrOrigin(
  baseUrl: string | undefined = process.env.NEXT_PUBLIC_BASE_URL
): string {
  if (baseUrl) {
    try {
      const url = new URL(baseUrl);
      if (url.protocol === "https:" || url.protocol === "http:") {
        return url.origin;
      }
    } catch {}
  }
  return DEFAULT_SHOPSTR_ORIGIN;
}
