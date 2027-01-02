jest.mock("node:dns/promises", () => ({
  lookup: jest.fn(),
}));

jest.mock("node:https", () => ({
  request: jest.fn(),
}));

import { EventEmitter } from "node:events";
import type { NextApiRequest, NextApiResponse } from "next";
import { lookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import handler from "@/pages/api/nostr/verify-nip05";
import {
  isPrivateOrLocalIp,
  verifyNip05Claim,
} from "@/utils/nostr/canonical-nip05";

describe("/api/nostr/verify-nip05", () => {
  const mockedLookup = lookup as unknown as jest.Mock;
  const mockedRequest = httpsRequest as unknown as jest.Mock;

  type MockApiResponse = NextApiResponse & {
    body: unknown;
    headers: Record<string, string>;
    statusCode: number;
  };

  type MockRequest = EventEmitter & {
    destroy: jest.Mock;
    end: jest.Mock;
  };

  type MockIncomingMessage = EventEmitter & {
    destroy: jest.Mock;
    headers: Record<string, string>;
    resume: jest.Mock;
    statusCode: number;
  };

  const createResponse = () => {
    const response = {
      headers: {} as Record<string, string>,
      statusCode: 200,
      body: undefined as unknown,
      setHeader(name: string, value: string) {
        this.headers[name] = value;
        return this;
      },
      status(code: number) {
        this.statusCode = code;
        return this;
      },
      json(payload: unknown) {
        this.body = payload;
        return this;
      },
    };

    return response as unknown as MockApiResponse;
  };

  const makeRequest = (
    query: NextApiRequest["query"],
    method = "GET"
  ): NextApiRequest =>
    ({
      method,
      query,
      headers: {},
      socket: { remoteAddress: "127.0.0.1" },
    }) as Partial<NextApiRequest> as NextApiRequest;

  const mockPublicDns = () => {
    mockedLookup.mockResolvedValue([
      {
        address: "93.184.216.34",
        family: 4,
      },
    ]);
  };

  const mockNip05Response = ({
    body,
    error,
    headers = {},
    statusCode = 200,
  }: {
    body?: string;
    error?: Error;
    headers?: Record<string, string>;
    statusCode?: number;
  }) => {
    const req = new EventEmitter() as MockRequest;
    req.destroy = jest.fn((destroyError?: Error) => {
      req.emit("error", destroyError ?? new Error("request destroyed"));
    });
    req.end = jest.fn(() => {
      if (error) {
        req.emit("error", error);
        return;
      }

      const response = new EventEmitter() as MockIncomingMessage;
      response.destroy = jest.fn();
      response.headers = headers;
      response.resume = jest.fn();
      response.statusCode = statusCode;

      const callback = mockedRequest.mock.calls.at(-1)?.[1] as (
        response: MockIncomingMessage
      ) => void;
      callback(response);

      process.nextTick(() => {
        if (body !== undefined) {
          response.emit("data", Buffer.from(body));
        }
        response.emit("end");
      });
    });

    mockedRequest.mockReturnValue(req);
    return req;
  };

  afterEach(() => {
    mockedLookup.mockReset();
    mockedRequest.mockReset();
    jest.restoreAllMocks();
  });

  it("verifies a matching NIP-05 identifier through the server route", async () => {
    mockPublicDns();
    mockNip05Response({
      body: JSON.stringify({
        names: {
          alice: "f".repeat(64),
        },
      }),
    });

    const res = createResponse();
    await handler(
      makeRequest({
        nip05: "alice@example.com",
        pubkey: "f".repeat(64),
      }),
      res
    );

    expect(mockedRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        headers: {
          Accept: "application/json",
          Host: "example.com",
          "User-Agent": "Shopstr-NIP05-Verifier/1.0",
        },
        hostname: "example.com",
        method: "GET",
        path: "/.well-known/nostr.json?name=alice",
        protocol: "https:",
        servername: "example.com",
        signal: expect.any(AbortSignal),
      }),
      expect.any(Function)
    );

    const requestOptions = mockedRequest.mock.calls[0]?.[0] as {
      lookup: (
        hostname: string,
        options: unknown,
        callback: (error: Error | null, address: string, family: number) => void
      ) => void;
    };
    const lookupCallback = jest.fn();
    requestOptions.lookup("example.com", {}, lookupCallback);
    expect(lookupCallback).toHaveBeenCalledWith(null, "93.184.216.34", 4);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ verified: true });
  });

  it("pins the first DNS result and does not perform a second DNS lookup during request", async () => {
    mockedLookup
      .mockResolvedValueOnce([
        {
          address: "1.2.3.4",
          family: 4,
        },
      ])
      .mockResolvedValueOnce([
        {
          address: "127.0.0.1",
          family: 4,
        },
      ]);
    mockNip05Response({
      body: JSON.stringify({
        names: {
          alice: "f".repeat(64),
        },
      }),
    });

    const res = createResponse();
    await handler(
      makeRequest({
        nip05: "alice@example.com",
        pubkey: "f".repeat(64),
      }),
      res
    );

    const requestOptions = mockedRequest.mock.calls[0]?.[0] as {
      lookup: (
        hostname: string,
        options: unknown,
        callback: (error: Error | null, address: string, family: number) => void
      ) => void;
    };
    const lookupCallback = jest.fn();
    requestOptions.lookup("example.com", {}, lookupCallback);

    expect(mockedLookup).toHaveBeenCalledTimes(1);
    expect(lookupCallback).toHaveBeenCalledWith(null, "1.2.3.4", 4);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ verified: true });
  });

  it("returns verified false when the external NIP-05 endpoint fails", async () => {
    mockPublicDns();
    mockNip05Response({ error: new Error("network error") });

    const consoleErrorSpy = jest
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const res = createResponse();

    await handler(
      makeRequest({
        nip05: "alice@example.com",
        pubkey: "f".repeat(64),
      }),
      res
    );

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ verified: false });
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      "NIP-05 verification fetch failed:",
      expect.any(Error)
    );
  });

  it("sends a User-Agent header on outbound NIP-05 requests", async () => {
    mockPublicDns();
    mockNip05Response({
      body: JSON.stringify({
        names: {
          alice: "f".repeat(64),
        },
      }),
    });

    const res = createResponse();
    await handler(
      makeRequest({
        nip05: "alice@example.com",
        pubkey: "f".repeat(64),
      }),
      res
    );

    const requestOptions = mockedRequest.mock.calls[0]?.[0] as {
      headers: Record<string, string>;
    };
    expect(requestOptions.headers["User-Agent"]).toBeTruthy();
  });

  it("rejects malformed NIP-05 identifiers before making an external request", async () => {
    const res = createResponse();

    await handler(
      makeRequest({
        nip05: "alice",
        pubkey: "f".repeat(64),
      }),
      res
    );

    expect(mockedLookup).not.toHaveBeenCalled();
    expect(mockedRequest).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({
      error: "Invalid NIP-05 identifier",
    });
  });

  it("rejects invalid NIP-05 local-parts before making an external request", async () => {
    const res = createResponse();

    await handler(
      makeRequest({
        nip05: "Alice@example.com",
        pubkey: "f".repeat(64),
      }),
      res
    );

    expect(mockedLookup).not.toHaveBeenCalled();
    expect(mockedRequest).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({
      error: "Invalid NIP-05 identifier",
    });
  });

  it("returns verified false when the upstream endpoint redirects", async () => {
    mockPublicDns();
    mockNip05Response({ statusCode: 302 });
    const res = createResponse();

    await handler(
      makeRequest({
        nip05: "alice@example.com",
        pubkey: "f".repeat(64),
      }),
      res
    );

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ verified: false });
  });

  it("returns verified false when the hostname resolves to a private address", async () => {
    mockedLookup.mockResolvedValue([
      {
        address: "127.0.0.1",
        family: 4,
      },
    ]);
    const res = createResponse();

    await handler(
      makeRequest({
        nip05: "alice@example.com",
        pubkey: "f".repeat(64),
      }),
      res
    );

    expect(mockedRequest).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ verified: false });
  });

  it("returns verified false when any resolved address is private", async () => {
    mockedLookup.mockResolvedValue([
      {
        address: "93.184.216.34",
        family: 4,
      },
      {
        address: "10.0.0.5",
        family: 4,
      },
    ]);
    const res = createResponse();

    await handler(
      makeRequest({
        nip05: "alice@example.com",
        pubkey: "f".repeat(64),
      }),
      res
    );

    expect(mockedRequest).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ verified: false });
  });

  it.each([
    "alice@example.local",
    "alice@service.internal",
    "alice@example.localhost",
    "alice@example.localdomain",
    "alice@example.home.arpa",
  ])("rejects blocked hostname suffix %s before DNS lookup", async (nip05) => {
    const res = createResponse();

    await handler(
      makeRequest({
        nip05,
        pubkey: "f".repeat(64),
      }),
      res
    );

    expect(mockedLookup).not.toHaveBeenCalled();
    expect(mockedRequest).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({
      error: "Invalid NIP-05 identifier",
    });
  });

  it("returns verified false when content-length exceeds the NIP-05 limit", async () => {
    mockPublicDns();
    mockNip05Response({
      headers: {
        "content-length": String(64 * 1024 + 1),
      },
    });
    const res = createResponse();

    await handler(
      makeRequest({
        nip05: "alice@example.com",
        pubkey: "f".repeat(64),
      }),
      res
    );

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ verified: false });
  });

  it("returns verified false when the streamed response exceeds the NIP-05 limit", async () => {
    mockPublicDns();
    mockNip05Response({
      body: "x".repeat(64 * 1024 + 1),
    });
    const res = createResponse();

    await handler(
      makeRequest({
        nip05: "alice@example.com",
        pubkey: "f".repeat(64),
      }),
      res
    );

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ verified: false });
  });

  it("returns 400 when required params are missing", async () => {
    const res = createResponse();

    await handler(
      makeRequest({
        nip05: "alice@example.com",
      }),
      res
    );

    expect(mockedRequest).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({
      error: "nip05 and pubkey are required",
    });
  });

  it("returns 405 and exposes the supported method", async () => {
    const res = createResponse();

    await handler(makeRequest({}, "POST"), res);

    expect(mockedRequest).not.toHaveBeenCalled();
    expect(res.headers.Allow).toBe("GET");
    expect(res.statusCode).toBe(405);
    expect(res.body).toEqual({
      error: "Method not allowed",
    });
  });
});

describe("canonical NIP-05 verifier", () => {
  it("classifies IPv4-mapped IPv6 private addresses as blocked", () => {
    expect(isPrivateOrLocalIp("::ffff:127.0.0.1")).toBe(true);
    expect(isPrivateOrLocalIp("::ffff:10.0.0.1")).toBe(true);
  });

  it.each([
    "0.0.0.0",
    "10.0.0.1",
    "100.64.0.1",
    "127.0.0.1",
    "169.254.0.1",
    "172.16.0.1",
    "192.168.1.1",
    "198.18.0.1",
    "224.0.0.1",
  ])("classifies private/local IPv4 range %s as blocked", (address) => {
    expect(isPrivateOrLocalIp(address)).toBe(true);
  });

  // These addresses reach a private IPv4 address or a non-public range through
  // an embedded IPv4 address or a special-use prefix.
  it.each([
    "0:0:0:0:0:ffff:7f00:1",
    "::ffff:198.18.0.1",
    "::127.0.0.1",
    "::7f00:1",
    "64:ff9b::7f00:1",
    "64:ff9b::a00:1",
    "64:ff9b:1::1",
    "2002:7f00:1::",
    "2002:a00:1::",
    "100::1",
    "fec0::1",
    "ff02::1",
    "198.19.255.254",
  ])("classifies %s as blocked", (address) => {
    expect(isPrivateOrLocalIp(address)).toBe(true);
  });

  it.each([
    "8.8.8.8",
    "93.184.216.34",
    "198.20.0.1",
    "2606:4700:4700::1111",
    "2001:4860:4860::8888",
    "::ffff:8.8.8.8",
    "64:ff9b::808:808",
  ])("classifies public address %s as allowed", (address) => {
    expect(isPrivateOrLocalIp(address)).toBe(false);
  });

  it("treats a value that is not an IP address as blocked", () => {
    expect(isPrivateOrLocalIp("example.com")).toBe(true);
  });

  it("pins a single resolved public address for the actual request", async () => {
    const resolveHostname = jest.fn().mockResolvedValue([
      {
        address: "93.184.216.34",
        family: 4,
      },
    ]);
    const fetchJson = jest.fn().mockResolvedValue({
      names: {
        alice: "f".repeat(64),
      },
    });

    const result = await verifyNip05Claim("alice@example.com", "f".repeat(64), {
      resolveHostname,
      fetchJson,
      now: () => new Date("2024-01-01T00:00:00.000Z"),
    });

    expect(resolveHostname).toHaveBeenCalledTimes(1);
    expect(resolveHostname).toHaveBeenCalledWith("example.com");
    expect(fetchJson).toHaveBeenCalledWith(
      "https://example.com/.well-known/nostr.json?name=alice",
      "example.com",
      { address: "93.184.216.34", family: 4 },
      expect.any(AbortSignal),
      64 * 1024
    );
    expect(result).toMatchObject({
      attempted: true,
      verified: true,
      claimed: "alice@example.com",
      checkedAt: "2024-01-01T00:00:00.000Z",
    });
  });

  it("times out when DNS resolution does not settle", async () => {
    const verification = verifyNip05Claim("alice@example.com", "f".repeat(64), {
      resolveHostname: () => new Promise(() => undefined),
      timeoutMs: 5,
      now: () => new Date("2024-01-01T00:00:00.000Z"),
    });

    const result = await Promise.race([
      verification,
      new Promise<"still_pending">((resolve) =>
        setTimeout(() => resolve("still_pending"), 50)
      ),
    ]);

    expect(result).toMatchObject({
      attempted: true,
      verified: false,
      error: "timeout",
    });
  });

  it("reports pubkey_mismatch when nostr.json is fetched but does not match", async () => {
    const result = await verifyNip05Claim("alice@example.com", "f".repeat(64), {
      resolveHostname: jest.fn().mockResolvedValue([
        {
          address: "93.184.216.34",
          family: 4,
        },
      ]),
      fetchJson: jest.fn().mockResolvedValue({
        names: {
          alice: "e".repeat(64),
        },
      }),
      now: () => new Date("2024-01-01T00:00:00.000Z"),
    });

    expect(result).toMatchObject({
      attempted: true,
      verified: false,
      error: "pubkey_mismatch",
    });
  });

  it("reports nostr_json_unavailable when nostr.json cannot be fetched or parsed", async () => {
    const result = await verifyNip05Claim("alice@example.com", "f".repeat(64), {
      resolveHostname: jest.fn().mockResolvedValue([
        {
          address: "93.184.216.34",
          family: 4,
        },
      ]),
      fetchJson: jest.fn().mockResolvedValue(null),
      now: () => new Date("2024-01-01T00:00:00.000Z"),
    });

    expect(result).toMatchObject({
      attempted: true,
      verified: false,
      error: "nostr_json_unavailable",
    });
  });

  it("matches nostr.json pubkeys case-insensitively", async () => {
    const result = await verifyNip05Claim("alice@example.com", "f".repeat(64), {
      resolveHostname: jest.fn().mockResolvedValue([
        {
          address: "93.184.216.34",
          family: 4,
        },
      ]),
      fetchJson: jest.fn().mockResolvedValue({
        names: {
          alice: "F".repeat(64),
        },
      }),
      now: () => new Date("2024-01-01T00:00:00.000Z"),
    });

    expect(result).toMatchObject({
      attempted: true,
      verified: true,
    });
  });
});
