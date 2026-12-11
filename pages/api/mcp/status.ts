import type { NextApiRequest, NextApiResponse } from "next";
import { getMetrics } from "@/utils/mcp/metrics";
import {
  fetchMcpStatusCountsFromDb,
  fetchProductStatsFromDb,
} from "@/utils/db/db-service";
import { applyRateLimit } from "@/utils/rate-limit";

// Status hits the DB; per-IP cap prevents an unauthenticated client from
// pinning a connection-pool slot on this endpoint.
const RATE_LIMIT = { limit: 600, windowMs: 60 * 1000 };

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  if (!applyRateLimit(req, res, "mcp-status", RATE_LIMIT)) return;

  const startTime = Date.now();

  try {
    const metrics = getMetrics();

    const [products, counts] = await Promise.all([
      fetchProductStatsFromDb(),
      fetchMcpStatusCountsFromDb(),
    ]);
    const latestProfile = counts.latestProfileCreatedAt;
    const latestReview = counts.latestReviewCreatedAt;

    const responseTimeMs = Date.now() - startTime;

    res.setHeader("X-Response-Time", `${responseTimeMs}ms`);
    res.setHeader("Cache-Control", "public, max-age=30");

    return res.status(200).json({
      ...metrics,
      data: {
        products: {
          count: products.count,
          lastUpdated: products.latestCreatedAt
            ? new Date(products.latestCreatedAt * 1000).toISOString()
            : null,
        },
        companies: {
          count: counts.shopProfiles,
          lastUpdated: latestProfile
            ? new Date(latestProfile * 1000).toISOString()
            : null,
        },
        reviews: {
          count: counts.reviews,
          lastUpdated: latestReview
            ? new Date(latestReview * 1000).toISOString()
            : null,
        },
      },
      version: "1.0.0",
      _meta: {
        responseTimeMs,
        generatedAt: new Date().toISOString(),
      },
    });
  } catch (error) {
    console.error("Failed to generate status:", error);
    return res.status(500).json({
      status: "degraded",
      error: "Failed to generate metrics",
      version: "1.0.0",
    });
  }
}
