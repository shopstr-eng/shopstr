import type { NextApiRequest, NextApiResponse } from "next";
import { lookup } from "dns/promises";
import net from "net";
import { applyRateLimit } from "@/utils/rate-limit";

// Each call performs an outbound HTTPS fetch + HTML parse; tight per-IP
// cap to prevent us from being used as an SSRF amplifier.
const RATE_LIMIT = { limit: 60, windowMs: 60 * 1000 };
const MAX_HTML_BYTES = 256 * 1024;

// Server-controlled allowlist to prevent attacker-chosen outbound targets.
// Replace entries with the domains your application is intended to preview.
const ALLOWED_PREVIEW_HOSTS = new Set<string>([
  "shopstr.store",
  "www.shopstr.store",
  "shopstr.market",
  "www.shopstr.market",
]);

const ALLOWED_PREVIEW_HOST_SUFFIXES = [".shopstr.store", ".shopstr.market"];

function isAllowedPreviewHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (ALLOWED_PREVIEW_HOSTS.has(host)) return true;
  return ALLOWED_PREVIEW_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

type OGData = {
  title?: string;
  description?: string;
  image?: string;
  url?: string;
};

const cache = new Map<string, { data: OGData; timestamp: number }>();
const CACHE_TTL = 1000 * 60 * 30;
// Every distinct path + query string on an allowed host is its own cache key,
// so without a cap a client could grow this map for the life of the process
// by varying the query string. Map iteration order is insertion order, so the
// first key is always the oldest entry.
const MAX_CACHE_ENTRIES = 500;

function setCachedPreview(key: string, data: OGData): void {
  cache.delete(key);
  const now = Date.now();
  for (const [cachedKey, entry] of cache) {
    if (cache.size < MAX_CACHE_ENTRIES && now - entry.timestamp < CACHE_TTL) {
      break;
    }
    cache.delete(cachedKey);
  }
  cache.set(key, { data, timestamp: now });
}

function isPrivateIPv4(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  if (
    parts.length !== 4 ||
    parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)
  ) {
    return true;
  }

  const [a, b] = parts as [number, number, number, number];
  if (a === 10) return true;
  if (a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 0) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;

  return false;
}

function isPrivateIPv6(ip: string): boolean {
  const normalized = (ip.toLowerCase().split("%")[0] ?? "").trim();
  if (normalized === "::1" || normalized === "::") return true;
  if (/^fe[89ab][0-9a-f]:/.test(normalized)) return true;
  if (normalized.startsWith("fc") || normalized.startsWith("fd")) return true;
  if (normalized.startsWith("ff")) return true;

  const mappedPrefix = "::ffff:";
  if (normalized.startsWith(mappedPrefix)) {
    const mapped = normalized.slice(mappedPrefix.length);
    if (net.isIP(mapped) === 4) {
      return isPrivateIPv4(mapped);
    }
    const hexParts = mapped.split(":");
    const hiHex = hexParts[0];
    const loHex = hexParts[1];
    if (
      hexParts.length === 2 &&
      hiHex !== undefined &&
      loHex !== undefined &&
      /^[0-9a-f]{1,4}$/.test(hiHex) &&
      /^[0-9a-f]{1,4}$/.test(loHex)
    ) {
      const hi = Number.parseInt(hiHex, 16);
      const lo = Number.parseInt(loHex, 16);
      const ipv4 = [
        (hi >> 8) & 0xff,
        hi & 0xff,
        (lo >> 8) & 0xff,
        lo & 0xff,
      ].join(".");
      return isPrivateIPv4(ipv4);
    }
    return true;
  }

  return false;
}

async function isSafePublicHostname(hostname: string): Promise<boolean> {
  const lowered = hostname.toLowerCase();
  if (
    lowered === "localhost" ||
    lowered.endsWith(".localhost") ||
    lowered.endsWith(".local")
  ) {
    return false;
  }

  const ipType = net.isIP(hostname);
  if (ipType === 4) return !isPrivateIPv4(hostname);
  if (ipType === 6) return !isPrivateIPv6(hostname);

  try {
    const addresses = await lookup(hostname, { all: true });
    if (addresses.length === 0) return false;

    for (const addr of addresses) {
      if (
        (addr.family === 4 && isPrivateIPv4(addr.address)) ||
        (addr.family === 6 && isPrivateIPv6(addr.address))
      ) {
        return false;
      }
    }

    return true;
  } catch {
    return false;
  }
}

function decodeHTMLEntities(str: string): string {
  return str
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .trim();
}

function extractMeta(
  html: string,
  property: string,
  attr: "property" | "name" = "property"
): string | undefined {
  const patterns = [
    new RegExp(
      `<meta[^>]+${attr}=["']${property}["'][^>]+content=["']([^"']+)["']`,
      "i"
    ),
    new RegExp(
      `<meta[^>]+content=["']([^"']+)["'][^>]+${attr}=["']${property}["']`,
      "i"
    ),
  ];
  for (const re of patterns) {
    const m = html.match(re);
    if (m?.[1]) return decodeHTMLEntities(m[1]);
  }
  return undefined;
}

function resolveHttpUrl(
  value: string | undefined,
  baseUrl: string
): string | undefined {
  if (!value) return undefined;

  try {
    const parsed = new URL(value.trim(), baseUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return undefined;
    }
    return parsed.toString();
  } catch {
    return undefined;
  }
}

function normalizeHttpUrl(value: string | undefined, baseUrl: string): string {
  return resolveHttpUrl(value, baseUrl) ?? baseUrl;
}

async function readHtmlPrefix(response: Response): Promise<string> {
  const reader = response.body?.getReader?.();
  if (!reader) {
    return (await response.text()).slice(0, MAX_HTML_BYTES);
  }

  const chunks: Uint8Array[] = [];
  let bytesRead = 0;
  let reachedEof = false;

  try {
    while (bytesRead < MAX_HTML_BYTES) {
      const { done, value } = await reader.read();
      if (done) {
        reachedEof = true;
        break;
      }
      if (!value || value.byteLength === 0) continue;

      const remaining = MAX_HTML_BYTES - bytesRead;
      const chunk =
        value.byteLength > remaining ? value.subarray(0, remaining) : value;
      chunks.push(chunk);
      bytesRead += chunk.byteLength;
    }
    if (!reachedEof) {
      await reader.cancel().catch(() => {});
    }
  } finally {
    reader.releaseLock();
  }

  return Buffer.concat(chunks, bytesRead).toString("utf8");
}

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }

  if (!applyRateLimit(req, res, "og-preview", RATE_LIMIT)) return;

  const { url } = req.query;
  if (!url || typeof url !== "string") {
    return res.status(400).json({ error: "Missing url" });
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
    if (!["http:", "https:"].includes(parsedUrl.protocol)) {
      return res.status(400).json({ error: "Invalid protocol" });
    }
    if (parsedUrl.port && !["80", "443"].includes(parsedUrl.port)) {
      return res.status(400).json({ error: "Invalid port" });
    }
  } catch {
    return res.status(400).json({ error: "Invalid URL" });
  }

  if (!isAllowedPreviewHost(parsedUrl.hostname)) {
    return res.status(400).json({ error: "URL host is not allowed" });
  }

  const isSafeHost = await isSafePublicHostname(parsedUrl.hostname);
  if (!isSafeHost) {
    return res.status(400).json({ error: "URL host is not allowed" });
  }

  const trustedOrigin = `${parsedUrl.protocol}//${parsedUrl.hostname}${
    parsedUrl.port ? `:${parsedUrl.port}` : ""
  }`;
  const normalizedUrl = new URL(
    `${parsedUrl.pathname}${parsedUrl.search}`,
    trustedOrigin
  ).toString();
  const cached = cache.get(normalizedUrl);
  if (cached && Date.now() - cached.timestamp < CACHE_TTL) {
    res.setHeader("Cache-Control", "public, max-age=1800");
    return res.status(200).json(cached.data);
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 6000);
  try {
    const response = await fetch(normalizedUrl, {
      signal: controller.signal,
      redirect: "manual",
      headers: {
        "User-Agent":
          "Mozilla/5.0 (compatible; Shopstr/1.0; +https://shopstr.store)",
        Accept: "text/html,application/xhtml+xml",
      },
    });

    if (!response.ok) {
      await response.body?.cancel?.().catch(() => {});
      return res.status(200).json({});
    }

    const contentType = (
      response.headers.get("content-type") || ""
    ).toLowerCase();
    if (
      !contentType.includes("text/html") &&
      !contentType.includes("application/xhtml+xml")
    ) {
      await response.body?.cancel?.().catch(() => {});
      return res.status(200).json({});
    }

    const html = await readHtmlPrefix(response);
    const ogData: OGData = {};

    const rawTitleTag = html.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1];
    const fallbackTitle = rawTitleTag
      ? decodeHTMLEntities(rawTitleTag) || undefined
      : undefined;
    ogData.title =
      extractMeta(html, "og:title") ??
      extractMeta(html, "twitter:title") ??
      fallbackTitle;

    ogData.description =
      extractMeta(html, "og:description") ??
      extractMeta(html, "twitter:description") ??
      extractMeta(html, "description", "name");

    const rawImage =
      extractMeta(html, "og:image") ??
      extractMeta(html, "og:image:url") ??
      extractMeta(html, "twitter:image");

    // Resolve against the fetched page like og:url: relative paths such as
    // "images/card.png" would otherwise be loaded relative to the Shopstr
    // page rendering the preview, and non-http(s) schemes are dropped.
    const image = rawImage?.startsWith("//")
      ? resolveHttpUrl(`https:${rawImage}`, normalizedUrl)
      : resolveHttpUrl(rawImage, normalizedUrl);
    if (image) {
      ogData.image = image;
    }

    ogData.url = normalizeHttpUrl(extractMeta(html, "og:url"), normalizedUrl);

    if (ogData.title) {
      setCachedPreview(normalizedUrl, ogData);
    }

    res.setHeader("Cache-Control", "public, max-age=1800");
    return res.status(200).json(ogData);
  } catch {
    return res.status(200).json({});
  } finally {
    clearTimeout(timeout);
  }
}
