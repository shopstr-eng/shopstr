import type { NextApiRequest, NextApiResponse } from "next";

const queryMock = jest.fn();
const mockResolveCname = jest.fn();
const mockResolve4 = jest.fn();

jest.mock("@/utils/db/db-service", () => ({
  getDbPool: () => ({ query: (...args: unknown[]) => queryMock(...args) }),
}));
jest.mock("dns", () => ({
  resolveCname: (...args: unknown[]) => (mockResolveCname as any)(...args),
  resolve4: (...args: unknown[]) => (mockResolve4 as any)(...args),
}));

import handler from "@/pages/api/storefront/verify-domain";
import { __resetRateLimitBuckets } from "@/utils/rate-limit";

function createResponse() {
  return {
    statusCode: 200,
    jsonBody: undefined as any,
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

async function verify(pubkey: unknown = "p1") {
  const req = {
    method: "POST",
    body: { pubkey },
    headers: {},
    socket: { remoteAddress: "127.0.0.1" },
  } as unknown as NextApiRequest;
  const res = createResponse();
  await handler(req, res as unknown as NextApiResponse);
  return res;
}

describe("/api/storefront/verify-domain", () => {
  beforeEach(() => {
    queryMock.mockReset();
    mockResolveCname.mockReset();
    mockResolve4.mockReset();
    __resetRateLimitBuckets();
    queryMock.mockResolvedValue({ rows: [{ domain: "shop.example.com" }] });
    mockResolveCname.mockImplementation((_d: string, cb: any) =>
      cb(new Error("ENODATA"))
    );
    mockResolve4.mockImplementation((_d: string, cb: any) =>
      cb(new Error("ENOTFOUND"))
    );
  });

  it("marks the domain verified when the CNAME points at Shopstr", async () => {
    mockResolveCname.mockImplementationOnce((_d: string, cb: any) =>
      cb(null, ["edge.shopstr.market"])
    );

    const res = await verify();

    expect(res.jsonBody).toMatchObject({
      domain: "shop.example.com",
      verified: true,
    });
    expect(queryMock).toHaveBeenCalledWith(
      expect.stringContaining("SET verified = true"),
      ["p1"]
    );
  });

  it("does not verify a CNAME that only ends with the target text", async () => {
    mockResolveCname.mockImplementationOnce((_d: string, cb: any) =>
      cb(null, ["evilshopstr.market"])
    );

    const res = await verify();

    expect(res.jsonBody.verified).toBe(false);
    expect(queryMock).toHaveBeenCalledTimes(1);
  });

  it("verifies through an A record that matches Shopstr", async () => {
    mockResolve4.mockImplementationOnce((_d: string, cb: any) =>
      cb(null, ["34.111.179.208"])
    );

    const res = await verify();

    expect(res.jsonBody.verified).toBe(true);
  });

  it("does not verify when DNS is not set up", async () => {
    const res = await verify();

    expect(res.jsonBody.verified).toBe(false);
    expect(queryMock).toHaveBeenCalledTimes(1);
  });

  it("answers 404 when the pubkey has no domain", async () => {
    queryMock.mockResolvedValueOnce({ rows: [] });
    const res = await verify();
    expect(res.statusCode).toBe(404);
  });

  it("answers 400 without a pubkey", async () => {
    const res = await verify(null);
    expect(res.statusCode).toBe(400);
  });
});
