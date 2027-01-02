import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { nip19 } from "nostr-tools";
import {
  getShopstrBaseDomain,
  isLocalOrReplitHost,
} from "@/utils/storefront-domains";
import {
  isMaintenanceExemptPath,
  isMaintenanceMode,
  isReadOnlyMode,
  isSafeReadMethod,
} from "@/utils/maintenance";

const STATIC_ASSET_RE =
  /\.(?:ico|png|jpe?g|gif|webp|svg|css|js|map|json|txt|xml|woff2?|webmanifest)$/i;

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const hostname = request.headers.get("host") || "";
  const normalizedHost = hostname.trim().toLowerCase().replace(/:\d+$/, "");

  if (isMaintenanceMode() && !isMaintenanceExemptPath(pathname)) {
    if (pathname.startsWith("/api/")) {
      return NextResponse.json(
        { error: "Shopstr is in maintenance mode" },
        { status: 503 }
      );
    }
    return NextResponse.rewrite(new URL("/maintenance", request.url));
  }

  if (
    isReadOnlyMode() &&
    pathname.startsWith("/api/") &&
    !isSafeReadMethod(request.method) &&
    !isMaintenanceExemptPath(pathname)
  ) {
    return NextResponse.json(
      { error: "Shopstr is read-only during a planned database move" },
      { status: 503 }
    );
  }

  if (pathname === "/.well-known/agent.json") {
    return NextResponse.rewrite(
      new URL("/api/.well-known/agent.json", request.url)
    );
  }

  const baseDomain = getShopstrBaseDomain(hostname);

  if (baseDomain) {
    if (normalizedHost === `www.${baseDomain}`) {
      const url = new URL(request.url);
      url.hostname = baseDomain;
      return NextResponse.redirect(url, 301);
    }

    if (
      normalizedHost !== baseDomain &&
      normalizedHost.endsWith(`.${baseDomain}`)
    ) {
      const subdomain = normalizedHost.slice(0, -(baseDomain.length + 1));
      if (subdomain && subdomain !== "www" && subdomain !== "api") {
        if (
          pathname.startsWith("/_next/") ||
          pathname.startsWith("/api/") ||
          STATIC_ASSET_RE.test(pathname)
        ) {
          return NextResponse.next();
        }

        const shopPrefix = `/shop/${subdomain}`;
        const targetPathname =
          pathname === "/"
            ? shopPrefix
            : pathname === shopPrefix || pathname.startsWith(`${shopPrefix}/`)
              ? pathname
              : `${shopPrefix}${pathname}`;

        const url = new URL(request.url);
        url.pathname = targetPathname;
        return NextResponse.rewrite(url);
      }
    }
  }

  if (hostname && !baseDomain && !isLocalOrReplitHost(hostname)) {
    if (pathname.startsWith("/_next/")) {
      return NextResponse.next();
    }

    if (pathname.startsWith("/api/")) {
      const allowedApiPrefixes = [
        "/api/storefront/",
        "/api/health",
        "/api/db/fetch-products",
        "/api/db/fetch-profiles",
        "/api/db/fetch-reviews",
        "/api/db/fetch-communities",
        "/api/nostr/",
        "/api/lightning/",
        "/api/cashu/",
      ];
      const isAllowed = allowedApiPrefixes.some((prefix) =>
        pathname.startsWith(prefix)
      );
      if (!isAllowed) {
        return NextResponse.json(
          { error: "Not available on this domain" },
          { status: 403 }
        );
      }
      return NextResponse.next();
    }

    if (STATIC_ASSET_RE.test(pathname)) {
      return NextResponse.next();
    }

    return NextResponse.rewrite(
      new URL(
        `/shop/_custom-domain?domain=${encodeURIComponent(
          hostname
        )}&path=${encodeURIComponent(pathname)}`,
        request.url
      )
    );
  }

  if (
    pathname.match(/^\/npub[a-zA-Z0-9]+$/) &&
    !pathname.startsWith("/marketplace/")
  ) {
    const url = new URL(`/marketplace${pathname}`, request.url);
    return NextResponse.redirect(url);
  }

  if (
    pathname.match(/^\/naddr[a-zA-Z0-9]+$/) &&
    !pathname.startsWith("/listing/")
  ) {
    const url = new URL(`/listing${pathname}`, request.url);
    return NextResponse.redirect(url);
  }

  if (pathname.startsWith("/naddr") && !pathname.startsWith("/communities/")) {
    try {
      const decoded = nip19.decode(pathname.substring(1));
      if (decoded.type === "naddr" && decoded.data.kind === 34550) {
        return NextResponse.redirect(
          new URL(`/communities${pathname}`, request.url)
        );
      }
    } catch {
      /* ignore */
    }
  }

  return NextResponse.next();
}
