import type { NextApiRequest, NextApiResponse } from "next";
import { applyRateLimit } from "@/utils/rate-limit";
import { resolveSafeMintUrl } from "@/utils/cashu/mint-url-safety";

const RATE_LIMIT = { limit: 120, windowMs: 60 * 1000 };
const FETCH_TIMEOUT_MS = 6000;
const MAX_JSON_BYTES = 1024 * 1024;
const BROWSER_CORS_ERROR =
  "Mint does not allow browser wallet requests; use a mint with valid CORS headers.";
const DISCOVERY_ERROR = "Could not validate mint discovery endpoints";

type ValidateMintSuccess = {
  ok: true;
  mintUrl: string;
  nuts?: Record<string, unknown>;
  keysetCount?: number;
};

type ValidateMintError = {
  error: string;
};

function mintEndpoint(mintUrl: string, path: string): string {
  const base = mintUrl.endsWith("/") ? mintUrl : `${mintUrl}/`;
  return new URL(path.replace(/^\/+/, ""), base).toString();
}

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function getRequestOrigin(req: NextApiRequest): string {
  const origin = headerValue(req.headers.origin);
  if (origin) {
    try {
      const parsed = new URL(origin);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        return parsed.origin;
      }
    } catch {
      // Fall through to reconstructing the origin from forwarded headers.
    }
  }

  const host = headerValue(req.headers.host) ?? "localhost";
  const forwardedProto = headerValue(req.headers["x-forwarded-proto"]);
  const proto =
    forwardedProto?.split(",")[0]?.trim() === "https" ? "https" : "http";
  return `${proto}://${host}`;
}

function getResponseHeader(response: Response, name: string): string | null {
  return response.headers.get(name);
}

function hasBrowserCors(response: Response, requestOrigin: string): boolean {
  const allowOrigin = getResponseHeader(
    response,
    "access-control-allow-origin"
  );
  const normalized = allowOrigin?.trim();
  if (!normalized || normalized.includes(",")) return false;
  return normalized === "*" || normalized === requestOrigin;
}

type CancelableStream = {
  cancel?: () => unknown;
};

async function cancelQuietly(
  target: CancelableStream | null | undefined
): Promise<void> {
  try {
    await target?.cancel?.();
  } catch {
    // Ignore errors from already-errored or aborted streams during cleanup.
  }
}

// Reads a body only up to the limit; null when it is larger.
async function readLimitedText(
  response: Response,
  maxBytes: number
): Promise<string | null> {
  if (Number(response.headers.get("content-length")) > maxBytes) {
    await cancelQuietly(response.body);
    return null;
  }

  const reader = response.body?.getReader?.();
  if (!reader) return "";

  const decoder = new TextDecoder();
  let text = "";
  let bytesRead = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();

      bytesRead += value.byteLength;
      if (bytesRead > maxBytes) {
        await cancelQuietly(reader);
        return null;
      }
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock?.();
  }
}

type MintFetchResult =
  { ok: true; json: unknown } | { ok: false; reason: "cors" | "request" };

async function fetchJson(
  endpoint: string,
  requestOrigin: string
): Promise<MintFetchResult> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const response = await fetch(endpoint, {
      signal: controller.signal,
      redirect: "manual",
      headers: {
        Accept: "application/json",
        Origin: requestOrigin,
        "User-Agent": "Shopstr/1.0 Cashu mint validator",
      },
    });

    if (!response.ok) {
      await cancelQuietly(response.body);
      return { ok: false, reason: "request" };
    }
    if (!hasBrowserCors(response, requestOrigin)) {
      await cancelQuietly(response.body);
      return { ok: false, reason: "cors" };
    }

    const body = await readLimitedText(response, MAX_JSON_BYTES);
    if (body === null) return { ok: false, reason: "request" };

    return { ok: true, json: JSON.parse(body) as unknown };
  } catch {
    return { ok: false, reason: "request" };
  } finally {
    clearTimeout(timeout);
  }
}

function getNuts(info: unknown): Record<string, unknown> | undefined {
  if (!info || typeof info !== "object" || Array.isArray(info)) {
    return undefined;
  }

  const nuts = (info as { nuts?: unknown }).nuts;
  return nuts && typeof nuts === "object" && !Array.isArray(nuts)
    ? (nuts as Record<string, unknown>)
    : undefined;
}

function getKeysetIdCount(keysetsResponse: unknown): number | null {
  if (
    !keysetsResponse ||
    typeof keysetsResponse !== "object" ||
    Array.isArray(keysetsResponse)
  ) {
    return null;
  }

  const keysets = (keysetsResponse as { keysets?: unknown }).keysets;
  if (!Array.isArray(keysets) || keysets.length === 0) return null;

  const hasUsableKeysetId = keysets.some((keyset) => {
    if (!keyset || typeof keyset !== "object" || Array.isArray(keyset)) {
      return false;
    }
    const id = (keyset as { id?: unknown }).id;
    return typeof id === "string" && id.length > 0;
  });

  return hasUsableKeysetId ? keysets.length : null;
}

function getV1KeysetCount(keysResponse: unknown): number | null {
  if (
    !keysResponse ||
    typeof keysResponse !== "object" ||
    Array.isArray(keysResponse)
  ) {
    return null;
  }

  const keysets = (keysResponse as { keysets?: unknown }).keysets;
  if (!Array.isArray(keysets) || keysets.length === 0) return null;

  const hasUsableKeyset = keysets.some((keyset) => {
    if (!keyset || typeof keyset !== "object" || Array.isArray(keyset)) {
      return false;
    }
    const keys = (keyset as { keys?: unknown }).keys;
    return !!keys && typeof keys === "object" && Object.keys(keys).length > 0;
  });

  return hasUsableKeyset ? keysets.length : null;
}

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<ValidateMintSuccess | ValidateMintError>
) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  if (!applyRateLimit(req, res, "validate-cashu-mint", RATE_LIMIT)) return;

  const safeMint = await resolveSafeMintUrl(req.body?.mintUrl);
  if (!safeMint.ok) {
    return res.status(400).json({ error: safeMint.error });
  }
  const { mintUrl } = safeMint;

  const requestOrigin = getRequestOrigin(req);

  const info = await fetchJson(mintEndpoint(mintUrl, "v1/info"), requestOrigin);
  if (!info.ok) {
    return res.status(400).json({
      error: info.reason === "cors" ? BROWSER_CORS_ERROR : DISCOVERY_ERROR,
    });
  }
  const nuts = getNuts(info.json);

  const keysets = await fetchJson(
    mintEndpoint(mintUrl, "v1/keysets"),
    requestOrigin
  );
  if (!keysets.ok) {
    return res.status(400).json({
      error: keysets.reason === "cors" ? BROWSER_CORS_ERROR : DISCOVERY_ERROR,
    });
  }

  const keysetCount = getKeysetIdCount(keysets.json);
  if (keysetCount === null) {
    return res.status(400).json({ error: DISCOVERY_ERROR });
  }

  const v1Keys = await fetchJson(
    mintEndpoint(mintUrl, "v1/keys"),
    requestOrigin
  );
  if (!v1Keys.ok) {
    return res.status(400).json({
      error: v1Keys.reason === "cors" ? BROWSER_CORS_ERROR : DISCOVERY_ERROR,
    });
  }

  if (getV1KeysetCount(v1Keys.json) === null) {
    return res.status(400).json({ error: "Could not validate mint keys" });
  }

  res.setHeader("Cache-Control", "no-store");
  return res.status(200).json({
    ok: true,
    mintUrl,
    ...(nuts ? { nuts } : {}),
    keysetCount,
  });
}
