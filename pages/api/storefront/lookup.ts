import type { NextApiRequest, NextApiResponse } from "next";
import { getDbPool } from "@/utils/db/db-service";
import { applyRateLimit } from "@/utils/rate-limit";

const pool = getDbPool();

// Hit on every storefront page render (slug + custom-domain resolution).
// Generous to cover normal browsing; tight enough to bound a crawler.
const RATE_LIMIT = { limit: 600, windowMs: 60 * 1000 };

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  if (!applyRateLimit(req, res, "storefront-lookup", RATE_LIMIT)) return;

  const { slug, pubkey, domain } = req.query;

  try {
    // Lookup by pubkey — used by the settings form to pre-load existing config
    if (pubkey && typeof pubkey === "string") {
      const result = await pool.query(
        `SELECT ss.slug, pe.content AS profile_content, pe.created_at AS profile_created_at
         FROM (SELECT $1::text AS pubkey) target
         LEFT JOIN shop_slugs ss ON ss.pubkey = target.pubkey
         LEFT JOIN profile_events pe
           ON pe.pubkey = target.pubkey AND pe.kind = 30019
         ORDER BY pe.created_at DESC NULLS LAST
         LIMIT 1`,
        [pubkey]
      );

      if (result.rows.length > 0) {
        const {
          slug: foundSlug,
          profile_content,
          profile_created_at,
        } = result.rows[0];
        let shopConfig = null;
        if (profile_content) {
          try {
            shopConfig = JSON.parse(profile_content);
          } catch {}
        }
        return res.status(200).json({
          pubkey,
          slug: foundSlug ?? null,
          shopConfig,
          createdAt: profile_created_at ?? null,
        });
      }

      return res
        .status(200)
        .json({ pubkey, slug: null, shopConfig: null, createdAt: null });
    }

    // Lookup by custom domain — used by _custom-domain.tsx
    if (domain && typeof domain === "string") {
      const domainResult = await pool.query(
        `SELECT cd.pubkey, pe.content AS profile_content, pe.created_at AS profile_created_at
         FROM custom_domains cd
         LEFT JOIN profile_events pe
           ON pe.pubkey = cd.pubkey AND pe.kind = 30019
         WHERE cd.domain = $1 AND cd.verified = true
         ORDER BY pe.created_at DESC NULLS LAST
         LIMIT 1`,
        [domain.toLowerCase().trim()]
      );

      if (domainResult.rows.length > 0) {
        const {
          pubkey: foundPubkey,
          profile_content,
          profile_created_at,
        } = domainResult.rows[0];
        let shopConfig = null;
        if (profile_content) {
          try {
            shopConfig = JSON.parse(profile_content);
          } catch {}
        }
        return res.status(200).json({
          pubkey: foundPubkey,
          shopConfig,
          createdAt: profile_created_at ?? null,
        });
      }

      return res.status(404).json({ pubkey: null, shopConfig: null });
    }

    // Lookup by slug — used by the storefront page
    if (!slug || typeof slug !== "string") {
      return res
        .status(400)
        .json({ error: "slug, pubkey, or domain parameter required" });
    }

    const result = await pool.query(
      `SELECT ss.pubkey, pe.content AS profile_content, pe.created_at AS profile_created_at
       FROM shop_slugs ss
       LEFT JOIN profile_events pe
         ON pe.pubkey = ss.pubkey AND pe.kind = 30019
       WHERE ss.slug = $1
       ORDER BY pe.created_at DESC NULLS LAST
       LIMIT 1`,
      [slug.toLowerCase().trim()]
    );

    if (result.rows.length > 0) {
      const {
        pubkey: foundPubkey,
        profile_content,
        profile_created_at,
      } = result.rows[0];
      let shopConfig = null;
      if (profile_content) {
        try {
          shopConfig = JSON.parse(profile_content);
        } catch {}
      }
      return res.status(200).json({
        pubkey: foundPubkey,
        shopConfig,
        createdAt: profile_created_at ?? null,
      });
    }

    return res.status(404).json({ pubkey: null, shopConfig: null });
  } catch (error) {
    console.error("Slug lookup error:", error);
    return res.status(500).json({ error: "Internal server error" });
  }
}
