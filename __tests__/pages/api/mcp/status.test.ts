/** @jest-environment node */

import type { NextApiRequest, NextApiResponse } from "next";
import handler from "@/pages/api/mcp/status";
import {
  fetchAllProfilesFromDb,
  fetchCachedEvents,
  fetchProductStatsFromDb,
} from "@/utils/db/db-service";

jest.mock("@/utils/db/db-service", () => ({
  fetchAllProfilesFromDb: jest.fn(),
  fetchCachedEvents: jest.fn(),
  fetchProductStatsFromDb: jest.fn(),
}));

jest.mock("@/utils/mcp/metrics", () => ({
  getMetrics: () => ({ status: "operational" }),
}));

jest.mock("@/utils/rate-limit", () => ({
  applyRateLimit: () => true,
}));

const getStatus = async () => {
  const res = {
    statusCode: 0,
    body: undefined as any,
    setHeader: jest.fn(),
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(body: unknown) {
      this.body = body;
      return this;
    },
  };
  await handler(
    { method: "GET" } as NextApiRequest,
    res as unknown as NextApiResponse
  );
  return res;
};

describe("/api/mcp/status", () => {
  beforeEach(() => {
    jest.mocked(fetchAllProfilesFromDb).mockResolvedValue([]);
    jest.mocked(fetchCachedEvents).mockResolvedValue([]);
  });

  it("reports the total listing count and the newest listing time", async () => {
    jest.mocked(fetchProductStatsFromDb).mockResolvedValue({
      count: 1234,
      latestCreatedAt: 1_700_000_000,
    });

    const res = await getStatus();

    expect(res.statusCode).toBe(200);
    expect(res.body.data.products).toEqual({
      count: 1234,
      lastUpdated: "2023-11-14T22:13:20.000Z",
    });
  });

  it("reports no update time when there are no listings", async () => {
    jest.mocked(fetchProductStatsFromDb).mockResolvedValue({
      count: 0,
      latestCreatedAt: 0,
    });

    const res = await getStatus();

    expect(res.body.data.products).toEqual({ count: 0, lastUpdated: null });
  });
});
