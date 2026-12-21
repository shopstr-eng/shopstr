// SOURCE OF TRUTH — copied into packages/shopstr-mcp/src/generated/ at build time. Do not duplicate this logic elsewhere.
import { lookup } from "node:dns/promises";
import type { IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import type { LookupFunction } from "node:net";

export const NIP05_REQUEST_TIMEOUT_MS = 10000;
export const MAX_NIP05_RESPONSE_BYTES = 64 * 1024;
export const NIP05_USER_AGENT = "Shopstr-NIP05-Verifier/1.0";

const NIP05_LOCAL_PART_PATTERN = /^[a-z0-9._-]+$/;
const DOMAIN_PATTERN =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const BLOCKED_HOSTNAMES = new Set(["localhost"]);
const BLOCKED_SUFFIXES = [
  ".internal",
  ".local",
  ".localhost",
  ".localdomain",
  ".home.arpa",
];

interface NostrJsonResponse {
  names?: Record<string, string>;
}

export interface ResolvedPublicAddress {
  address: string;
  family: 4 | 6;
}

export type Nip05Verification = {
  attempted: boolean;
  verified: boolean;
  claimed: string;
  checkedAt: string;
  error?: string;
};

export type Nip05VerificationOptions = {
  timeoutMs?: number;
  maxResponseBytes?: number;
  now?: () => Date;
  resolveHostname?: (hostname: string) => Promise<ResolvedPublicAddress[]>;
  fetchJson?: (
    url: string,
    hostname: string,
    resolvedAddress: ResolvedPublicAddress,
    signal: AbortSignal,
    maxResponseBytes: number
  ) => Promise<NostrJsonResponse | null>;
};

export function parseNip05Identifier(
  nip05: string
): { hostname: string; url: string; username: string } | null {
  if (!nip05) return null;

  const parts = nip05.split("@");
  if (parts.length !== 2) return null;

  const [username, domain] = parts;
  if (!username || !domain) return null;
  if (!NIP05_LOCAL_PART_PATTERN.test(username)) return null;

  const normalizedDomain = domain.trim().toLowerCase();
  if (
    !normalizedDomain ||
    !DOMAIN_PATTERN.test(normalizedDomain) ||
    isIP(normalizedDomain) !== 0 ||
    BLOCKED_HOSTNAMES.has(normalizedDomain) ||
    BLOCKED_SUFFIXES.some((suffix) => normalizedDomain.endsWith(suffix))
  ) {
    return null;
  }

  const url = new URL(`https://${normalizedDomain}/.well-known/nostr.json`);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    url.hostname !== normalizedDomain
  ) {
    return null;
  }

  url.searchParams.set("name", username);

  return {
    hostname: normalizedDomain,
    url: url.toString(),
    username,
  };
}

function parseIPv4Octets(
  address: string
): [number, number, number, number] | null {
  const parts = address.split(".").map((segment) => {
    if (!/^\d{1,3}$/.test(segment)) return NaN;
    return Number(segment);
  });
  if (
    parts.length !== 4 ||
    parts.some((octet) => Number.isNaN(octet) || octet < 0 || octet > 255)
  ) {
    return null;
  }

  return parts as [number, number, number, number];
}

function isPrivateIPv4Octets(first: number, second: number): boolean {
  return (
    first === 0 ||
    first === 10 ||
    first === 127 ||
    (first === 100 && second >= 64 && second <= 127) ||
    (first === 169 && second === 254) ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first === 198 && (second === 18 || second === 19)) ||
    first >= 224
  );
}

function isPrivateIPv4UpperHextet(hi: number): boolean {
  return isPrivateIPv4Octets((hi >> 8) & 0xff, hi & 0xff);
}

function parseIPv6Side(
  side: string,
  allowEmbeddedIPv4: boolean
): number[] | null {
  if (side === "") return [];
  const parts = side.split(":");
  const hextets: number[] = [];

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i] ?? "";
    const isLast = i === parts.length - 1;
    if (allowEmbeddedIPv4 && isLast && part.includes(".")) {
      const octets = parseIPv4Octets(part);
      if (!octets) return null;
      hextets.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
      continue;
    }
    if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
    hextets.push(Number.parseInt(part, 16));
  }

  return hextets;
}

function parseIPv6Hextets(address: string): number[] | null {
  const normalized = (address.trim().toLowerCase().split("%")[0] ?? "").trim();
  if (isIP(normalized) !== 6) return null;

  const doubleColonIndex = normalized.indexOf("::");
  if (doubleColonIndex === -1) {
    const hextets = parseIPv6Side(normalized, true);
    return hextets && hextets.length === 8 ? hextets : null;
  }

  if (normalized.indexOf("::", doubleColonIndex + 2) !== -1) return null;
  const left = parseIPv6Side(normalized.slice(0, doubleColonIndex), false);
  const right = parseIPv6Side(normalized.slice(doubleColonIndex + 2), true);
  if (!left || !right) return null;

  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;

  return [...left, ...Array<number>(missing).fill(0), ...right];
}

function isPrivateIPv6(address: string): boolean {
  const hextets = parseIPv6Hextets(address);
  if (!hextets) return true;

  const [h0 = 0, h1 = 0, h2 = 0, h3 = 0, h4 = 0, h5 = 0, h6 = 0, h7 = 0] =
    hextets;

  // Unspecified (::) and loopback (::1)
  if (
    h0 === 0 &&
    h1 === 0 &&
    h2 === 0 &&
    h3 === 0 &&
    h4 === 0 &&
    h5 === 0 &&
    h6 === 0 &&
    (h7 === 0 || h7 === 1)
  ) {
    return true;
  }

  // IPv4-mapped IPv6 (::ffff:0:0/96)
  if (
    h0 === 0 &&
    h1 === 0 &&
    h2 === 0 &&
    h3 === 0 &&
    h4 === 0 &&
    h5 === 0xffff
  ) {
    return isPrivateIPv4UpperHextet(h6);
  }

  // IPv4-translated SIIT (::ffff:0:0:0/96)
  if (
    h0 === 0 &&
    h1 === 0 &&
    h2 === 0 &&
    h3 === 0 &&
    h4 === 0xffff &&
    h5 === 0
  ) {
    return isPrivateIPv4UpperHextet(h6);
  }

  // Deprecated IPv4-compatible IPv6 (::/96)
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) {
    return isPrivateIPv4UpperHextet(h6);
  }

  // NAT64 well-known (64:ff9b::/96) and local-use (64:ff9b:1::/48)
  if (h0 === 0x0064 && h1 === 0xff9b) {
    if (h2 === 1) return true;
    if (h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) {
      return isPrivateIPv4UpperHextet(h6);
    }
  }

  // Discard-only (100::/64)
  if (h0 === 0x0100 && h1 === 0 && h2 === 0 && h3 === 0) return true;

  // Unique local (fc00::/7), link-local (fe80::/10), site-local (fec0::/10), multicast (ff00::/8)
  if ((h0 & 0xfe00) === 0xfc00) return true;
  if ((h0 & 0xffc0) === 0xfe80) return true;
  if ((h0 & 0xffc0) === 0xfec0) return true;
  if ((h0 & 0xff00) === 0xff00) return true;

  // 6to4 (2002::/16) embedding a private IPv4 address
  if (h0 === 0x2002) return isPrivateIPv4UpperHextet(h1);

  return false;
}

export function isPrivateOrLocalIp(address: string): boolean {
  const version = isIP(address);
  if (version === 4) {
    const octets = parseIPv4Octets(address);
    if (!octets) return true;
    return isPrivateIPv4Octets(octets[0], octets[1]);
  }

  if (version === 6) {
    return isPrivateIPv6(address);
  }

  return true;
}

export async function resolvePublicAddresses(
  hostname: string
): Promise<ResolvedPublicAddress[]> {
  try {
    const addresses = await lookup(hostname, { all: true, verbatim: true });
    const publicAddresses = addresses.filter(
      (record): record is ResolvedPublicAddress =>
        (record.family === 4 || record.family === 6) &&
        !isPrivateOrLocalIp(record.address)
    );

    return publicAddresses.length === addresses.length ? publicAddresses : [];
  } catch {
    return [];
  }
}

export function isNip05Match(
  payload: NostrJsonResponse,
  username: string,
  pubkey: string
): boolean {
  if (!payload || typeof payload !== "object") return false;

  const names = payload.names ?? {};
  const claimedPubkey = names[username];
  return (
    typeof claimedPubkey === "string" &&
    claimedPubkey.toLowerCase() === pubkey.toLowerCase()
  );
}

function getContentLength(response: IncomingMessage): number | null {
  const header = response.headers["content-length"];
  const value = Array.isArray(header) ? header[0] : header;

  if (!value) return null;

  const contentLength = Number(value);
  return Number.isFinite(contentLength) && contentLength >= 0
    ? contentLength
    : null;
}

async function readLimitedJson(
  response: IncomingMessage,
  maxResponseBytes: number
): Promise<NostrJsonResponse | null> {
  const contentLength = getContentLength(response);
  if (contentLength !== null && contentLength > maxResponseBytes) {
    response.resume();
    return null;
  }

  return new Promise((resolve, reject) => {
    let body = "";
    let bytesRead = 0;
    let settled = false;

    const finish = (payload: NostrJsonResponse | null) => {
      if (!settled) {
        settled = true;
        resolve(payload);
      }
    };

    response.on("data", (chunk: Buffer | string) => {
      if (settled) return;

      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytesRead += buffer.length;

      if (bytesRead > maxResponseBytes) {
        response.destroy();
        finish(null);
        return;
      }

      body += buffer.toString("utf8");
    });

    response.on("end", () => {
      if (settled) return;

      try {
        const parsed = JSON.parse(body);
        finish(parsed && typeof parsed === "object" ? parsed : null);
      } catch {
        finish(null);
      }
    });

    response.on("error", (error) => {
      if (!settled) {
        settled = true;
        reject(error);
      }
    });
  });
}

export async function fetchPinnedNostrJson(
  url: string,
  hostname: string,
  resolvedAddress: ResolvedPublicAddress,
  signal: AbortSignal,
  maxResponseBytes = MAX_NIP05_RESPONSE_BYTES
): Promise<NostrJsonResponse | null> {
  const targetUrl = new URL(url);

  return new Promise((resolve, reject) => {
    const pinnedLookup: LookupFunction = (
      _lookupHostname,
      lookupOptions,
      callback
    ) => {
      if ((lookupOptions as { all?: boolean }).all) {
        (
          callback as (
            error: NodeJS.ErrnoException | null,
            addresses: ResolvedPublicAddress[]
          ) => void
        )(null, [resolvedAddress]);
        return;
      }

      (
        callback as unknown as (
          error: NodeJS.ErrnoException | null,
          address: string,
          family: number
        ) => void
      )(null, resolvedAddress.address, resolvedAddress.family);
    };

    const req = httpsRequest(
      {
        protocol: "https:",
        hostname,
        servername: hostname,
        path: `${targetUrl.pathname}${targetUrl.search}`,
        method: "GET",
        headers: {
          Accept: "application/json",
          Host: hostname,
          "User-Agent": NIP05_USER_AGENT,
        },
        signal,
        lookup: pinnedLookup,
      },
      (response) => {
        const statusCode = response.statusCode ?? 0;
        if (statusCode >= 300 && statusCode < 400) {
          response.resume();
          resolve(null);
          return;
        }

        if (statusCode < 200 || statusCode >= 300) {
          response.resume();
          resolve(null);
          return;
        }

        readLimitedJson(response, maxResponseBytes).then(resolve, reject);
      }
    );

    req.on("error", reject);
    req.end();
  });
}

export async function verifyNip05Claim(
  claimed: string,
  pubkey: string,
  options: Nip05VerificationOptions = {}
): Promise<Nip05Verification> {
  const checkedAt = (options.now ?? (() => new Date()))().toISOString();
  const normalizedClaim = claimed.trim();
  const normalizedPubkey = pubkey.trim();
  const base = {
    claimed: normalizedClaim,
    checkedAt,
  };

  const parsedIdentifier = parseNip05Identifier(normalizedClaim);
  if (!parsedIdentifier || !normalizedPubkey) {
    return {
      ...base,
      attempted: false,
      verified: false,
      error: "invalid_nip05",
    };
  }

  const controller = new AbortController();
  let didTimeout = false;
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => {
      didTimeout = true;
      controller.abort();
      const error = new Error("NIP-05 verification timed out");
      error.name = "AbortError";
      reject(error);
    }, options.timeoutMs ?? NIP05_REQUEST_TIMEOUT_MS);
  });

  try {
    const resolver = options.resolveHostname ?? resolvePublicAddresses;
    const publicAddresses = await Promise.race([
      resolver(parsedIdentifier.hostname),
      timeout,
    ]);
    if (!publicAddresses.length) {
      return {
        ...base,
        attempted: true,
        verified: false,
        error: "no_public_addresses",
      };
    }

    const fetchJson = options.fetchJson ?? fetchPinnedNostrJson;
    const data = await Promise.race([
      fetchJson(
        parsedIdentifier.url,
        parsedIdentifier.hostname,
        publicAddresses[0]!,
        controller.signal,
        options.maxResponseBytes ?? MAX_NIP05_RESPONSE_BYTES
      ),
      timeout,
    ]);

    if (!data) {
      return {
        ...base,
        attempted: true,
        verified: false,
        error: "nostr_json_unavailable",
      };
    }

    const matched = isNip05Match(
      data,
      parsedIdentifier.username,
      normalizedPubkey
    );
    return {
      ...base,
      attempted: true,
      verified: matched,
      ...(matched ? {} : { error: "pubkey_mismatch" }),
    };
  } catch (error) {
    return {
      ...base,
      attempted: true,
      verified: false,
      error:
        didTimeout || (error as Error).name === "AbortError"
          ? "timeout"
          : "fetch_failed",
    };
  } finally {
    if (timeoutId !== undefined) clearTimeout(timeoutId);
    controller.abort();
  }
}
