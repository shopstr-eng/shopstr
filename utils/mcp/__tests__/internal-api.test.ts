import { invokeApiHandler } from "@/utils/mcp/internal-api";
import { __resetRateLimitBuckets, applyRateLimit } from "@/utils/rate-limit";
import type { NextApiRequest, NextApiResponse } from "next";

describe("invokeApiHandler", () => {
  it("passes method, query, and JSON body to a Pages handler", async () => {
    const handler = async (req: NextApiRequest, res: NextApiResponse) => {
      res.status(200).json({
        method: req.method,
        orderId: req.query.orderId,
        body: req.body,
        auth: req.headers.authorization,
      });
    };

    const result = await invokeApiHandler(handler, {
      method: "POST",
      path: "/api/mcp/create-order?orderId=abc",
      headers: { Authorization: "Bearer test" },
      body: { productId: "prod-1" },
      apiKeyId: 1,
    });

    expect(result.status).toBe(200);
    await expect(result.json()).resolves.toEqual({
      method: "POST",
      orderId: "abc",
      body: { productId: "prod-1" },
      auth: "Bearer test",
    });
  });

  it("counts each API key separately against a route's rate limit", async () => {
    __resetRateLimitBuckets();
    const handler = async (req: NextApiRequest, res: NextApiResponse) => {
      const limit = { limit: 1, windowMs: 60_000 };
      if (!applyRateLimit(req, res, "internal-api-test", limit)) return;
      res.status(200).json({ success: true });
    };
    const call = async (apiKeyId: number) =>
      (await invokeApiHandler(handler, { method: "GET", path: "/x", apiKeyId }))
        .status;

    expect(await call(1)).toBe(200);
    expect(await call(2)).toBe(200);
    expect(await call(1)).toBe(429);
  });
});
