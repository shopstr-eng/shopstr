/**
 * @jest-environment node
 */
import type { NextApiRequest, NextApiResponse } from "next";

const lookupMock = jest.fn();

jest.mock("dns/promises", () => ({
  lookup: (...args: unknown[]) => lookupMock(...args),
}));

import handler from "@/pages/api/cashu/validate-mint";
import { __resetRateLimitBuckets } from "@/utils/rate-limit";

function createResponse() {
  return {
    statusCode: 200,
    jsonBody: undefined as unknown,
    headers: {} as Record<string, string>,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.jsonBody = payload;
      return this;
    },
    setHeader(key: string, value: string) {
      this.headers[key] = value;
      return this;
    },
  };
}

function createRequest(
  body: unknown,
  headers: Record<string, string> = { origin: "http://localhost:3000" }
): NextApiRequest {
  return {
    method: "POST",
    body,
    headers,
    socket: { remoteAddress: "203.0.113.10" },
  } as unknown as NextApiRequest;
}

function jsonResponse(payload: unknown, allowOrigin = "*") {
  return new Response(JSON.stringify(payload), {
    headers: { "access-control-allow-origin": allowOrigin },
  });
}

function failedResponse(allowOrigin = "*") {
  return new Response("", {
    status: 500,
    headers: { "access-control-allow-origin": allowOrigin },
  });
}

// A body that hands out one chunk per read, to see how much was read.
function chunkedResponse(
  chunks: Uint8Array[],
  headers: Record<string, string> = {},
  status = 200
) {
  const seen = { reads: 0, cancelled: false };
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        const chunk = chunks[seen.reads];
        if (!chunk) return controller.close();
        seen.reads += 1;
        controller.enqueue(chunk);
      },
      cancel() {
        seen.cancelled = true;
      },
    },
    { highWaterMark: 0 }
  );
  const response = new Response(body, {
    status,
    headers: { "access-control-allow-origin": "*", ...headers },
  });
  return { response, seen };
}

describe("/api/cashu/validate-mint", () => {
  const envBackup = process.env;

  beforeEach(() => {
    process.env = { ...envBackup };
    __resetRateLimitBuckets();
    lookupMock.mockReset();
    lookupMock.mockResolvedValue([{ family: 4, address: "93.184.216.34" }]);
    global.fetch = jest.fn();
  });

  afterAll(() => {
    process.env = envBackup;
  });

  it("validates a v1 Cashu mint through browser-compatible discovery endpoints", async () => {
    (global.fetch as jest.Mock)
      .mockResolvedValueOnce(
        jsonResponse({
          nuts: {
            "10": { supported: true },
            "11": { supported: true },
          },
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          keysets: [{ id: "00deadbeef", unit: "sat", active: true }],
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          keysets: [
            {
              id: "00deadbeef",
              unit: "sat",
              keys: { "1": "02".padEnd(66, "a") },
            },
          ],
        })
      );

    const res = createResponse();
    await handler(
      createRequest({ mintUrl: " https://cashu.example.com/// " }),
      res as unknown as NextApiResponse
    );

    expect(res.statusCode).toBe(200);
    expect(res.jsonBody).toEqual({
      ok: true,
      mintUrl: "https://cashu.example.com",
      nuts: {
        "10": { supported: true },
        "11": { supported: true },
      },
      keysetCount: 1,
    });
    expect(global.fetch).toHaveBeenNthCalledWith(
      1,
      "https://cashu.example.com/v1/info",
      expect.objectContaining({
        redirect: "manual",
        headers: expect.objectContaining({ Origin: "http://localhost:3000" }),
      })
    );
    expect(global.fetch).toHaveBeenNthCalledWith(
      2,
      "https://cashu.example.com/v1/keysets",
      expect.objectContaining({
        redirect: "manual",
        headers: expect.objectContaining({ Origin: "http://localhost:3000" }),
      })
    );
    expect(global.fetch).toHaveBeenNthCalledWith(
      3,
      "https://cashu.example.com/v1/keys",
      expect.objectContaining({
        redirect: "manual",
        headers: expect.objectContaining({ Origin: "http://localhost:3000" }),
      })
    );
  });

  it("accepts exact request-origin CORS headers", async () => {
    const origin = "https://shopstr.example.com";
    (global.fetch as jest.Mock)
      .mockResolvedValueOnce(jsonResponse({ nuts: {} }, origin))
      .mockResolvedValueOnce(
        jsonResponse({ keysets: [{ id: "00deadbeef", unit: "sat" }] }, origin)
      )
      .mockResolvedValueOnce(
        jsonResponse(
          {
            keysets: [
              {
                id: "00deadbeef",
                unit: "sat",
                keys: { "1": "02".padEnd(66, "a") },
              },
            ],
          },
          origin
        )
      );

    const res = createResponse();
    await handler(
      createRequest(
        { mintUrl: "https://cashu.example.com" },
        { origin, host: "shopstr.example.com", "x-forwarded-proto": "https" }
      ),
      res as unknown as NextApiResponse
    );

    expect(res.statusCode).toBe(200);
  });

  it("rejects duplicate access-control-allow-origin headers that browsers reject", async () => {
    (global.fetch as jest.Mock).mockResolvedValueOnce(
      jsonResponse({ nuts: {} }, "*, *")
    );

    const res = createResponse();
    await handler(
      createRequest({ mintUrl: "https://cashu.mutinynet.com" }),
      res as unknown as NextApiResponse
    );

    expect(res.statusCode).toBe(400);
    expect(res.jsonBody).toEqual({
      error:
        "Mint does not allow browser wallet requests; use a mint with valid CORS headers.",
    });
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it("rejects mints without v1 browser discovery endpoints", async () => {
    (global.fetch as jest.Mock)
      .mockResolvedValueOnce(jsonResponse({ nuts: {} }))
      .mockResolvedValueOnce(failedResponse());

    const res = createResponse();
    await handler(
      createRequest({ mintUrl: "https://legacy.example.com/cashu" }),
      res as unknown as NextApiResponse
    );

    expect(res.statusCode).toBe(400);
    expect(res.jsonBody).toEqual({
      error: "Could not validate mint discovery endpoints",
    });
    expect(global.fetch).toHaveBeenCalledTimes(2);
  });

  it("rejects private or localhost mint hosts before fetching", async () => {
    const res = createResponse();
    await handler(
      createRequest({ mintUrl: "http://127.0.0.1" }),
      res as unknown as NextApiResponse
    );

    expect(res.statusCode).toBe(400);
    expect(res.jsonBody).toEqual({ error: "Mint host is not allowed" });
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("allows any safe public mint when no server allowlist is configured", async () => {
    (global.fetch as jest.Mock)
      .mockResolvedValueOnce(jsonResponse({ nuts: {} }))
      .mockResolvedValueOnce(
        jsonResponse({
          keysets: [{ id: "00deadbeef", unit: "sat", active: true }],
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          keysets: [
            {
              id: "00deadbeef",
              unit: "sat",
              keys: { "1": "02".padEnd(66, "a") },
            },
          ],
        })
      );

    const res = createResponse();
    await handler(
      createRequest({ mintUrl: "https://cashu.example.com" }),
      res as unknown as NextApiResponse
    );

    expect(res.statusCode).toBe(200);
  });

  it("rejects mints outside the optional server allowlist before fetching", async () => {
    process.env.CASHU_MINT_VALIDATION_ALLOWED_MINTS =
      "https://cashu.example.com, https://mint.example/path/";

    const res = createResponse();
    await handler(
      createRequest({ mintUrl: "https://other.example.com" }),
      res as unknown as NextApiResponse
    );

    expect(res.statusCode).toBe(400);
    expect(res.jsonBody).toEqual({ error: "Mint is not allowed" });
    expect(lookupMock).not.toHaveBeenCalled();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("fails closed when the optional server allowlist is configured but invalid", async () => {
    process.env.CASHU_MINT_VALIDATION_ALLOWED_MINTS = "not-a-url";

    const res = createResponse();
    await handler(
      createRequest({ mintUrl: "https://cashu.example.com" }),
      res as unknown as NextApiResponse
    );

    expect(res.statusCode).toBe(400);
    expect(res.jsonBody).toEqual({ error: "Mint is not allowed" });
    expect(lookupMock).not.toHaveBeenCalled();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("normalizes optional server allowlist entries before matching", async () => {
    process.env.CASHU_MINT_VALIDATION_ALLOWED_MINTS =
      "https://cashu.example.com/";
    (global.fetch as jest.Mock)
      .mockResolvedValueOnce(jsonResponse({ nuts: {} }))
      .mockResolvedValueOnce(
        jsonResponse({
          keysets: [{ id: "00deadbeef", unit: "sat", active: true }],
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          keysets: [
            {
              id: "00deadbeef",
              unit: "sat",
              keys: { "1": "02".padEnd(66, "a") },
            },
          ],
        })
      );

    const res = createResponse();
    await handler(
      createRequest({ mintUrl: "https://cashu.example.com///" }),
      res as unknown as NextApiResponse
    );

    expect(res.statusCode).toBe(200);
  });

  it("rejects hosts that resolve to private addresses", async () => {
    lookupMock.mockResolvedValue([{ family: 4, address: "10.0.0.5" }]);

    const res = createResponse();
    await handler(
      createRequest({ mintUrl: "https://mint.example.com" }),
      res as unknown as NextApiResponse
    );

    expect(res.statusCode).toBe(400);
    expect(res.jsonBody).toEqual({ error: "Mint host is not allowed" });
    expect(global.fetch).not.toHaveBeenCalled();
  });

  // 40 chunks of 256 KiB, well past the 1 MiB limit.
  const oversized = Array.from({ length: 40 }, () =>
    new Uint8Array(256 * 1024).fill(32)
  );

  async function validate() {
    const res = createResponse();
    await handler(
      createRequest({ mintUrl: "https://cashu.example.com" }),
      res as unknown as NextApiResponse
    );
    return res;
  }

  it("stops reading a mint response once it passes the size limit", async () => {
    const { response, seen } = chunkedResponse(oversized);
    (global.fetch as jest.Mock).mockResolvedValueOnce(response);

    const res = await validate();

    expect(res.statusCode).toBe(400);
    expect(seen).toEqual({ reads: 5, cancelled: true });
  });

  it("does not read a response that declares itself too large", async () => {
    const { response, seen } = chunkedResponse(oversized, {
      "content-length": String(10 * 1024 * 1024),
    });
    (global.fetch as jest.Mock).mockResolvedValueOnce(response);

    const res = await validate();

    expect(res.statusCode).toBe(400);
    expect(seen).toEqual({ reads: 0, cancelled: true });
  });

  it("joins a response that arrives in several chunks", async () => {
    const encode = (payload: unknown) =>
      new TextEncoder().encode(JSON.stringify(payload));
    // Split inside the two bytes of the accented letter.
    const info = encode({ name: "café", nuts: { "10": { note: "é" } } });
    const split = info.lastIndexOf(0xa9);
    (global.fetch as jest.Mock)
      .mockResolvedValueOnce(
        chunkedResponse([info.slice(0, split), info.slice(split)]).response
      )
      .mockResolvedValueOnce(jsonResponse({ keysets: [{ id: "00deadbeef" }] }))
      .mockResolvedValueOnce(
        jsonResponse({ keysets: [{ id: "00deadbeef", keys: { "1": "02aa" } }] })
      );

    const res = await validate();

    expect(res.statusCode).toBe(200);
    expect(res.jsonBody).toMatchObject({
      nuts: { "10": { note: "é" } },
    });
  });

  it("cancels the unread response body when the mint returns a non-OK status", async () => {
    const { response, seen } = chunkedResponse(oversized, {}, 500);
    (global.fetch as jest.Mock).mockResolvedValueOnce(response);

    const res = await validate();

    expect(res.statusCode).toBe(400);
    expect(seen).toEqual({ reads: 0, cancelled: true });
  });

  it("cancels the unread response body when CORS headers are missing or disallowed", async () => {
    const { response, seen } = chunkedResponse(oversized, {
      "access-control-allow-origin": "https://other.example.com",
    });
    (global.fetch as jest.Mock).mockResolvedValueOnce(response);

    const res = await validate();

    expect(res.statusCode).toBe(400);
    expect(seen).toEqual({ reads: 0, cancelled: true });
  });

  it("preserves the CORS error when cancelling an already-errored response body rejects", async () => {
    const erroredBody = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(new Error("connection dropped"));
      },
    });
    const response = new Response(erroredBody, {
      status: 200,
      headers: { "access-control-allow-origin": "https://other.example.com" },
    });
    (global.fetch as jest.Mock).mockResolvedValueOnce(response);

    const res = await validate();

    expect(res.statusCode).toBe(400);
    expect(res.jsonBody).toEqual({
      error:
        "Mint does not allow browser wallet requests; use a mint with valid CORS headers.",
    });
  });

  it("handles an already-errored response body on oversized responses without failing unexpectedly", async () => {
    const erroredBody = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(new Error("connection dropped"));
      },
    });
    const response = new Response(erroredBody, {
      status: 200,
      headers: {
        "access-control-allow-origin": "*",
        "content-length": String(10 * 1024 * 1024),
      },
    });
    (global.fetch as jest.Mock).mockResolvedValueOnce(response);

    const res = await validate();

    expect(res.statusCode).toBe(400);
    expect(res.jsonBody).toEqual({
      error: "Could not validate mint discovery endpoints",
    });
  });

  it("handles an already-errored response body on non-OK responses cleanly", async () => {
    const erroredBody = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(new Error("connection dropped"));
      },
    });
    const response = new Response(erroredBody, {
      status: 500,
      headers: { "access-control-allow-origin": "*" },
    });
    (global.fetch as jest.Mock).mockResolvedValueOnce(response);

    const res = await validate();

    expect(res.statusCode).toBe(400);
    expect(res.jsonBody).toEqual({
      error: "Could not validate mint discovery endpoints",
    });
  });

  it("releases the reader lock when cancelling an oversized stream rejects", async () => {
    const cancel = jest.fn().mockRejectedValue(new Error("cancel failed"));
    const releaseLock = jest.fn();
    let reads = 0;
    const response = {
      ok: true,
      headers: {
        get: (name: string) =>
          name.toLowerCase() === "access-control-allow-origin" ? "*" : null,
      },
      body: {
        getReader: () => ({
          read: jest.fn(async () => {
            reads += 1;
            if (reads <= 5) {
              return { done: false, value: new Uint8Array(256 * 1024) };
            }
            return { done: true, value: undefined };
          }),
          cancel,
          releaseLock,
        }),
      },
    };
    (global.fetch as jest.Mock).mockResolvedValueOnce(response);

    const res = await validate();

    expect(res.statusCode).toBe(400);
    expect(res.jsonBody).toEqual({
      error: "Could not validate mint discovery endpoints",
    });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(releaseLock).toHaveBeenCalledTimes(1);
  });
});
