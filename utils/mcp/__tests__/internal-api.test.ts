import { invokeApiHandler } from "@/utils/mcp/internal-api";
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
    });

    expect(result.status).toBe(200);
    await expect(result.json()).resolves.toEqual({
      method: "POST",
      orderId: "abc",
      body: { productId: "prod-1" },
      auth: "Bearer test",
    });
  });
});
