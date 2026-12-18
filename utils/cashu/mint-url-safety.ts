import { isSafePublicHostname } from "@/utils/network/ip-safety";

const MAX_MINT_URL_LENGTH = 500;

export type SafeMintUrlResult =
  | { ok: true; mintUrl: string }
  | {
      ok: false;
      error:
        "Invalid mint URL" | "Mint is not allowed" | "Mint host is not allowed";
    };

// Local/private mints (e.g. a fake mint for E2E tests) are only accepted
// outside production and only when explicitly enabled. In production the flag
// is ignored and the SSRF controls below always apply.
export function isLocalMintValidationAllowed(): boolean {
  return (
    process.env.NODE_ENV !== "production" &&
    process.env.CASHU_MINT_VALIDATION_ALLOW_LOCAL === "true"
  );
}

export function normalizeMintUrl(rawMintUrl: unknown): string | null {
  if (typeof rawMintUrl !== "string") return null;

  const trimmed = rawMintUrl.trim();
  if (!trimmed || trimmed.length > MAX_MINT_URL_LENGTH) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (!["https:", "http:"].includes(parsed.protocol)) return null;
  if (parsed.username || parsed.password) return null;
  if (parsed.search || parsed.hash) return null;
  if (
    parsed.port &&
    !["80", "443"].includes(parsed.port) &&
    !isLocalMintValidationAllowed()
  ) {
    return null;
  }

  const normalizedPath = parsed.pathname.replace(/\/+$/, "");
  return normalizedPath && normalizedPath !== "/"
    ? `${parsed.origin}${normalizedPath}`
    : parsed.origin;
}

function getServerMintAllowlist(): Set<string> | null {
  const configured = process.env.CASHU_MINT_VALIDATION_ALLOWED_MINTS;
  if (!configured?.trim()) return null;

  const allowedMints = configured
    .split(",")
    .map((entry) => normalizeMintUrl(entry))
    .filter((entry): entry is string => Boolean(entry));

  return new Set(allowedMints);
}

function isMintAllowedByServerConfig(mintUrl: string): boolean {
  const allowlist = getServerMintAllowlist();
  return !allowlist || allowlist.has(mintUrl);
}

/**
 * Normalizes a caller-supplied mint URL and rejects anything the server
 * should not contact: malformed URLs, mints outside the optional server
 * allowlist, and hosts that are (or resolve to) loopback, private or
 * link-local addresses. Call this before handing a URL to cashu-ts.
 *
 * Known gaps shared with `/api/cashu/validate-mint`: the check resolves DNS
 * once and cashu-ts resolves again when it connects, and cashu-ts follows
 * redirects.
 */
export async function resolveSafeMintUrl(
  rawMintUrl: unknown
): Promise<SafeMintUrlResult> {
  const mintUrl = normalizeMintUrl(rawMintUrl);
  if (!mintUrl) return { ok: false, error: "Invalid mint URL" };

  if (!isMintAllowedByServerConfig(mintUrl)) {
    return { ok: false, error: "Mint is not allowed" };
  }

  let hostname: string;
  try {
    hostname = new URL(mintUrl).hostname;
  } catch {
    return { ok: false, error: "Invalid mint URL" };
  }

  if (
    !isLocalMintValidationAllowed() &&
    !(await isSafePublicHostname(hostname))
  ) {
    return { ok: false, error: "Mint host is not allowed" };
  }

  return { ok: true, mintUrl };
}
