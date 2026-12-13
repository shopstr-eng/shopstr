import type { NextApiRequest, NextApiResponse } from "next";

const queryMock = jest.fn();

jest.mock("@/utils/db/db-service", () => ({
  getDbPool: () => ({ query: (...args: unknown[]) => queryMock(...args) }),
}));

import handler from "@/pages/api/storefront/lookup";
import { __resetRateLimitBuckets } from "@/utils/rate-limit";

function createResponse() {
  return {
    statusCode: 200,
    jsonBody: undefined as unknown,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.jsonBody = payload;
      return this;
    },
    setHeader() {
      return this;
    },
  };
}

function getReq(query: Record<string, string> = {}): NextApiRequest {
  return {
    method: "GET",
    query,
    headers: {},
    socket: { remoteAddress: "127.0.0.1" },
  } as unknown as NextApiRequest;
}

describe("/api/storefront/lookup", () => {
  beforeEach(() => {
    queryMock.mockReset();
    __resetRateLimitBuckets();
  });

  it("returns 405 for non-GET requests", async () => {
    const req = {
      method: "POST",
      query: {},
      headers: {},
      socket: { remoteAddress: "127.0.0.1" },
    } as unknown as NextApiRequest;
    const res = createResponse();

    await handler(req, res as unknown as NextApiResponse);

    expect(res.statusCode).toBe(405);
    expect(queryMock).not.toHaveBeenCalled();
  });

  it("returns 400 when slug, pubkey, and domain are all omitted", async () => {
    const res = createResponse();

    await handler(getReq(), res as unknown as NextApiResponse);

    expect(res.statusCode).toBe(400);
    expect(queryMock).not.toHaveBeenCalled();
  });

  it("returns the registered slug even when no kind-30019 profile is cached", async () => {
    const pubkey = "a".repeat(64);
    queryMock.mockResolvedValue({
      rows: [
        {
          slug: "coffee-shop",
          profile_content: null,
          profile_created_at: null,
        },
      ],
    });
    const res = createResponse();

    await handler(getReq({ pubkey }), res as unknown as NextApiResponse);

    expect(res.statusCode).toBe(200);
    expect(res.jsonBody).toEqual({
      pubkey,
      slug: "coffee-shop",
      shopConfig: null,
      createdAt: null,
    });
    const [sql, params] = queryMock.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain("LEFT JOIN shop_slugs ss");
    expect(sql).toContain("LEFT JOIN profile_events pe");
    expect(params).toEqual([pubkey]);
  });

  it("returns both slug and parsed shopConfig when cached profile exists", async () => {
    const pubkey = "b".repeat(64);
    const shopConfig = { name: "Roastery" };
    queryMock.mockResolvedValue({
      rows: [
        {
          slug: "roastery",
          profile_content: JSON.stringify(shopConfig),
          profile_created_at: 1_700_000_000,
        },
      ],
    });
    const res = createResponse();

    await handler(getReq({ pubkey }), res as unknown as NextApiResponse);

    expect(res.statusCode).toBe(200);
    expect(res.jsonBody).toEqual({
      pubkey,
      slug: "roastery",
      shopConfig,
      createdAt: 1_700_000_000,
    });
  });

  it("returns null fields when neither slug nor profile exists for pubkey", async () => {
    const pubkey = "c".repeat(64);
    queryMock.mockResolvedValue({
      rows: [
        {
          slug: null,
          profile_content: null,
          profile_created_at: null,
        },
      ],
    });
    const res = createResponse();

    await handler(getReq({ pubkey }), res as unknown as NextApiResponse);

    expect(res.statusCode).toBe(200);
    expect(res.jsonBody).toEqual({
      pubkey,
      slug: null,
      shopConfig: null,
      createdAt: null,
    });
  });

  it("resolves verified custom domains and returns 404 when missing", async () => {
    queryMock.mockResolvedValueOnce({
      rows: [
        {
          pubkey: "d".repeat(64),
          profile_content: JSON.stringify({ name: "Custom" }),
          profile_created_at: 1_700_000_123,
        },
      ],
    });
    const hitRes = createResponse();
    await handler(
      getReq({ domain: "  Shop.Example.com " }),
      hitRes as unknown as NextApiResponse
    );
    expect(hitRes.statusCode).toBe(200);
    expect(hitRes.jsonBody).toEqual({
      pubkey: "d".repeat(64),
      shopConfig: { name: "Custom" },
      createdAt: 1_700_000_123,
    });
    expect(queryMock.mock.calls[0]?.[1]).toEqual(["shop.example.com"]);

    queryMock.mockResolvedValueOnce({ rows: [] });
    const missRes = createResponse();
    await handler(
      getReq({ domain: "missing.example.com" }),
      missRes as unknown as NextApiResponse
    );
    expect(missRes.statusCode).toBe(404);
  });

  it("resolves storefront slugs and returns 404 when missing", async () => {
    queryMock.mockResolvedValueOnce({
      rows: [
        {
          pubkey: "e".repeat(64),
          profile_content: JSON.stringify({ name: "Slug Shop" }),
          profile_created_at: 1_700_000_456,
        },
      ],
    });
    const hitRes = createResponse();
    await handler(
      getReq({ slug: "  My-Shop " }),
      hitRes as unknown as NextApiResponse
    );
    expect(hitRes.statusCode).toBe(200);
    expect(hitRes.jsonBody).toEqual({
      pubkey: "e".repeat(64),
      shopConfig: { name: "Slug Shop" },
      createdAt: 1_700_000_456,
    });
    expect(queryMock.mock.calls[0]?.[1]).toEqual(["my-shop"]);

    queryMock.mockResolvedValueOnce({ rows: [] });
    const missRes = createResponse();
    await handler(
      getReq({ slug: "unknown-shop" }),
      missRes as unknown as NextApiResponse
    );
    expect(missRes.statusCode).toBe(404);
  });
});
