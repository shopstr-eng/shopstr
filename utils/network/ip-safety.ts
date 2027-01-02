// Also copied into packages/shopstr-mcp/src/generated/ at build time (see
// packages/shopstr-mcp/scripts/sync-canonical-parser.mjs), so keep it free of
// "@/" imports.
import { lookup } from "dns/promises";
import net from "net";

function parseIPv4Octets(ip: string): [number, number, number, number] | null {
  const parts = ip.split(".").map((segment) => {
    if (!/^\d{1,3}$/.test(segment)) return NaN;
    return Number(segment);
  });
  if (
    parts.length !== 4 ||
    parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)
  ) {
    return null;
  }
  return parts as [number, number, number, number];
}

function isPrivateIPv4Octets(a: number, b: number): boolean {
  if (a === 10) return true;
  if (a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 0) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true;
  return false;
}

function isPrivateIPv4UpperHextet(hi: number): boolean {
  return isPrivateIPv4Octets((hi >> 8) & 0xff, hi & 0xff);
}

export function isPrivateIPv4(ip: string): boolean {
  const octets = parseIPv4Octets(ip);
  if (!octets) return true;
  return isPrivateIPv4Octets(octets[0], octets[1]);
}

function parseIPv6Side(
  side: string,
  allowEmbeddedIPv4: boolean
): number[] | null {
  if (side === "") return [];
  const parts = side.split(":");
  const hextets: number[] = [];

  for (let i = 0; i < parts.length; i++) {
    const part = parts.at(i) ?? "";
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

function parseIPv6Hextets(ip: string): number[] | null {
  const noZone = (ip.trim().toLowerCase().split("%")[0] ?? "").trim();
  if (net.isIP(noZone) !== 6) return null;

  const doubleColonIndex = noZone.indexOf("::");
  if (doubleColonIndex === -1) {
    const hextets = parseIPv6Side(noZone, true);
    return hextets && hextets.length === 8 ? hextets : null;
  }

  if (noZone.indexOf("::", doubleColonIndex + 2) !== -1) return null;
  const left = parseIPv6Side(noZone.slice(0, doubleColonIndex), false);
  const right = parseIPv6Side(noZone.slice(doubleColonIndex + 2), true);
  if (!left || !right) return null;

  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;

  return [...left, ...Array<number>(missing).fill(0), ...right];
}

export function isPrivateIPv6(ip: string): boolean {
  const hextets = parseIPv6Hextets(ip);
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

export function stripTrailingDots(hostname: string): string {
  let normalized = hostname.trim().toLowerCase();
  while (normalized.endsWith(".")) {
    normalized = normalized.slice(0, -1);
  }
  return normalized;
}

export async function isSafePublicHostname(hostname: string): Promise<boolean> {
  const lowered = stripTrailingDots(hostname);
  if (
    !lowered ||
    lowered === "localhost" ||
    lowered.endsWith(".localhost") ||
    lowered.endsWith(".local")
  ) {
    return false;
  }

  if (net.isIP(lowered) === 4) return !isPrivateIPv4(lowered);

  // URL keeps brackets around IPv6 literals, which net.isIP rejects.
  const hasBrackets = lowered.startsWith("[") || lowered.endsWith("]");
  if (hasBrackets) {
    if (!lowered.startsWith("[") || !lowered.endsWith("]")) return false;
    const inner = lowered.slice(1, -1);
    const noZoneInner = (inner.split("%")[0] ?? "").trim();
    if (net.isIP(noZoneInner) !== 6) return false;
    return !isPrivateIPv6(inner);
  }

  const noZoneLiteral = (lowered.split("%")[0] ?? "").trim();
  if (net.isIP(noZoneLiteral) === 6) return !isPrivateIPv6(lowered);
  if (lowered.includes("%")) return false;

  try {
    const addresses = await lookup(lowered, { all: true });
    if (addresses.length === 0) return false;

    return addresses.every((addr) => {
      if (addr.family === 4) return !isPrivateIPv4(addr.address);
      if (addr.family === 6) return !isPrivateIPv6(addr.address);
      return false;
    });
  } catch {
    return false;
  }
}
