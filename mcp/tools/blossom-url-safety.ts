import { isSafePublicHostname } from "@/utils/network/ip-safety";

export const DEFAULT_BLOSSOM_SERVER_URL = "https://cdn.nostrcheck.me";
const MAX_BLOSSOM_SERVER_URL_LENGTH = 500;

export type SafeBlossomServerResult =
  | { ok: true; serverUrl: string; uploadUrl: string }
  | { ok: false; error: string };

/**
 * Normalizes a caller-supplied Blossom server URL and rejects non-HTTPS
 * schemes, embedded credentials, custom ports, paths, query strings, and
 * fragments.
 */
export function normalizeBlossomServerUrl(
  rawServerUrl: unknown
): string | null {
  if (typeof rawServerUrl !== "string") return null;

  const trimmed = rawServerUrl.trim();
  if (!trimmed || trimmed.length > MAX_BLOSSOM_SERVER_URL_LENGTH) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password) return null;
  if (parsed.search || parsed.hash) return null;
  if (parsed.port && parsed.port !== "443") return null;
  if (parsed.pathname && parsed.pathname !== "/") return null;

  return parsed.origin;
}

/**
 * Validates that a Blossom server URL uses a public HTTPS origin and does not
 * target or resolve to loopback, link-local, or private network addresses.
 */
export async function resolveSafeBlossomServerUrl(
  rawServerUrl: unknown
): Promise<SafeBlossomServerResult> {
  const serverUrl = normalizeBlossomServerUrl(rawServerUrl);
  if (!serverUrl) {
    return {
      ok: false,
      error:
        "Invalid Blossom server URL. Only public https:// origins without credentials, custom ports, paths, query strings, or fragments are allowed.",
    };
  }

  let hostname: string;
  try {
    hostname = new URL(serverUrl).hostname;
  } catch {
    return {
      ok: false,
      error: "Invalid Blossom server URL.",
    };
  }

  if (!(await isSafePublicHostname(hostname))) {
    return {
      ok: false,
      error: "Blossom server host is not allowed",
    };
  }

  return {
    ok: true,
    serverUrl,
    uploadUrl: new URL("/upload", serverUrl).toString(),
  };
}

/**
 * Reads UTF-8 response text up to `maxBytes`, cancelling any remaining stream
 * body so oversized upstream responses cannot exhaust memory.
 */
export async function readBoundedResponseText(
  response: Response,
  maxBytes: number
): Promise<{ text: string; truncated: boolean }> {
  const reader = response.body?.getReader?.();
  if (!reader) {
    const rawText = await response.text();
    const buf = Buffer.from(rawText, "utf8");
    if (buf.byteLength > maxBytes) {
      return {
        text: buf.subarray(0, maxBytes).toString("utf8"),
        truncated: true,
      };
    }
    return { text: rawText, truncated: false };
  }

  const chunks: Uint8Array[] = [];
  let bytesRead = 0;
  let truncated = false;
  let reachedEof = false;

  try {
    while (bytesRead <= maxBytes) {
      const { done, value } = await reader.read();
      if (done) {
        reachedEof = true;
        break;
      }
      if (!value || value.byteLength === 0) continue;

      const remaining = maxBytes - bytesRead;
      if (value.byteLength > remaining) {
        if (remaining > 0) {
          chunks.push(value.subarray(0, remaining));
          bytesRead += remaining;
        }
        truncated = true;
        break;
      }

      chunks.push(value);
      bytesRead += value.byteLength;
    }
  } finally {
    if (!reachedEof) {
      await reader.cancel().catch(() => {});
    }
    reader.releaseLock();
  }

  return {
    text: Buffer.concat(chunks, bytesRead).toString("utf8"),
    truncated,
  };
}
