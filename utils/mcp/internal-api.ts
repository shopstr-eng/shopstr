import type { NextApiHandler, NextApiRequest, NextApiResponse } from "next";

export type InternalApiResult = {
  ok: boolean;
  status: number;
  headers: {
    get(name: string): string | null;
  };
  json: () => Promise<any>;
};

type InvokeInit = {
  method: string;
  path: string;
  headers?: Record<string, string>;
  body?: unknown;
  /** The calling MCP key. Routes that limit by IP count each key on its own. */
  apiKeyId: number;
};

function parsePath(path: string): {
  pathname: string;
  query: Record<string, string>;
} {
  const url = new URL(path, "http://internal.shopstr");
  const query: Record<string, string> = {};
  url.searchParams.forEach((value, key) => {
    query[key] = value;
  });
  return { pathname: url.pathname, query };
}

function createMockResponse(): {
  res: NextApiResponse;
  result: Promise<InternalApiResult>;
} {
  let statusCode = 200;
  let settled = false;
  let jsonBody: unknown;
  const headers = new Map<string, string>();
  let resolveResult: (value: InternalApiResult) => void;
  const result = new Promise<InternalApiResult>((resolve) => {
    resolveResult = resolve;
  });

  const finish = (body: unknown) => {
    if (settled) return;
    settled = true;
    jsonBody = body;
    resolveResult({
      ok: statusCode >= 200 && statusCode < 300,
      status: statusCode,
      headers: {
        get(name: string) {
          return headers.get(name.toLowerCase()) ?? null;
        },
      },
      json: async () => jsonBody,
    });
  };

  const res = {
    statusCode,
    headersSent: false,
    setHeader(name: string, value: string | number | readonly string[]) {
      headers.set(String(name).toLowerCase(), String(value));
      return res;
    },
    getHeader(name: string) {
      return headers.get(name.toLowerCase());
    },
    status(code: number) {
      statusCode = code;
      res.statusCode = code;
      return res;
    },
    json(payload: unknown) {
      Object.defineProperty(res, "headersSent", { value: true });
      finish(payload);
      return res;
    },
    end(payload?: unknown) {
      Object.defineProperty(res, "headersSent", { value: true });
      if (payload === undefined || payload === null || payload === "") {
        finish(jsonBody ?? null);
        return res;
      }
      if (typeof payload === "string") {
        try {
          finish(JSON.parse(payload));
        } catch {
          finish(payload);
        }
        return res;
      }
      finish(payload);
      return res;
    },
    writeHead(code: number) {
      statusCode = code;
      res.statusCode = code;
      return res;
    },
  } as unknown as NextApiResponse;

  return { res, result };
}

/**
 * Call a Pages API handler in-process. Serverless hosts cannot rely on
 * localhost HTTP, and this keeps MCP tools on the same auth and rate limits.
 */
export async function invokeApiHandler(
  handler: NextApiHandler,
  init: InvokeInit
): Promise<InternalApiResult> {
  const { query } = parsePath(init.path);
  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(init.headers ?? {})) {
    headers[key.toLowerCase()] = value;
  }

  const req = {
    method: init.method,
    url: init.path,
    headers,
    body: init.body,
    query,
    // There is no client connection here. A fixed address would put every MCP
    // client into the same per-IP rate limit.
    socket: { remoteAddress: `mcp-key:${init.apiKeyId}` },
  } as unknown as NextApiRequest;

  const { res, result } = createMockResponse();
  await handler(req, res);
  return result;
}

export async function invokeMcpCreateOrder(
  init: Omit<InvokeInit, "path"> & { path?: string }
): Promise<InternalApiResult> {
  const { default: handler } = await import("@/pages/api/mcp/create-order");
  return invokeApiHandler(handler, {
    ...init,
    path: init.path ?? "/api/mcp/create-order",
  });
}

export async function invokeMcpVerifyPayment(
  init: Omit<InvokeInit, "path">
): Promise<InternalApiResult> {
  const { default: handler } = await import("@/pages/api/mcp/verify-payment");
  return invokeApiHandler(handler, {
    ...init,
    path: "/api/mcp/verify-payment",
  });
}

export async function invokeDiscountCodes(
  init: InvokeInit
): Promise<InternalApiResult> {
  const { default: handler } = await import("@/pages/api/db/discount-codes");
  return invokeApiHandler(handler, init);
}
