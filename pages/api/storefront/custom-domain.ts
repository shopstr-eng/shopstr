import type { NextApiRequest, NextApiResponse } from "next";
import { getDbPool } from "@/utils/db/db-service";
import {
  buildCustomDomainCreateProof,
  buildCustomDomainDeleteProof,
  extractSignedEventFromRequest,
  verifySignedHttpRequestProof,
} from "@/utils/nostr/request-auth";
import { checkRateLimit, getRequestIp } from "@/utils/rate-limit";
import {
  customDomainOwnershipRecord,
  getCustomDomainCnameTarget,
} from "@/utils/storefront-domain-dns";
import { normalizeCustomDomain } from "@/utils/storefront-domains";
import { isVercelCustomDomainProvider } from "@/utils/hosting";
import {
  attachCustomDomainToProvider,
  detachCustomDomainFromProvider,
  readCustomDomainForPubkey,
} from "@/utils/custom-domain-service";

const pool = getDbPool();

const RATE_LIMIT = { limit: 20, windowMs: 60 * 1000 };

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  if (req.method === "POST" || req.method === "DELETE") {
    const rate = checkRateLimit("custom-domain", getRequestIp(req), RATE_LIMIT);
    if (!rate.ok) {
      res.setHeader(
        "Retry-After",
        Math.max(1, Math.ceil((rate.resetAt - Date.now()) / 1000))
      );
      return res.status(429).json({ error: "Too many requests" });
    }
  }

  if (req.method === "POST") {
    const { domain } = req.body ?? {};

    if (!domain || typeof domain !== "string") {
      return res.status(400).json({ error: "domain is required" });
    }

    // The signed proof covers the domain as the client wrote it (lowercased).
    const cleanDomain = domain.toLowerCase().trim();
    const signedEvent = extractSignedEventFromRequest(req);
    const ownerPubkey = signedEvent?.pubkey ?? "";
    const verification = verifySignedHttpRequestProof(
      signedEvent,
      buildCustomDomainCreateProof({
        pubkey: ownerPubkey,
        domain: cleanDomain,
      })
    );

    if (!verification.ok) {
      return res
        .status(verification.status)
        .json({ error: verification.error });
    }

    const storedDomain = normalizeCustomDomain(cleanDomain);
    if (!storedDomain) {
      return res.status(400).json({ error: "Invalid domain" });
    }

    const slugResult = await pool.query(
      "SELECT slug FROM shop_slugs WHERE pubkey = $1",
      [ownerPubkey]
    );
    if (slugResult.rows.length === 0) {
      return res
        .status(400)
        .json({ error: "You must set up a shop slug first" });
    }

    try {
      const previous = await pool.query(
        "SELECT domain FROM custom_domains WHERE pubkey = $1",
        [ownerPubkey]
      );
      const previousDomain: string | undefined = previous.rows[0]?.domain;
      if (previousDomain && previousDomain !== storedDomain) {
        await detachCustomDomainFromProvider(previousDomain);
      }

      await pool.query(
        `INSERT INTO custom_domains (pubkey, domain, shop_slug, verified, status) 
         VALUES ($1, $2, $3, false, 'pending') 
         ON CONFLICT (pubkey) DO UPDATE SET domain = $2, shop_slug = $3, verified = false, status = 'pending', updated_at = NOW()`,
        [ownerPubkey, storedDomain, slugResult.rows[0].slug]
      );

      if (isVercelCustomDomainProvider()) {
        const attached = await attachCustomDomainToProvider(
          ownerPubkey,
          storedDomain
        );
        return res.status(200).json({
          domain: storedDomain,
          verified: attached.verified,
          status: attached.status,
          provider: "vercel",
          records: attached.dnsRecords,
          error: attached.lastError,
          instructions: {
            records: attached.dnsRecords,
            note: "Add the DNS records Vercel returned, including any TXT verification record. SSL is issued automatically after Vercel verifies the domain.",
          },
        });
      }

      return res.status(200).json({
        domain: storedDomain,
        verified: false,
        provider: "replit",
        instructions: {
          type: "CNAME",
          host: storedDomain,
          value: getCustomDomainCnameTarget(),
          txt: customDomainOwnershipRecord(storedDomain, ownerPubkey),
          note: `Add a CNAME record pointing your domain to ${getCustomDomainCnameTarget()}, and the TXT record that confirms the domain is yours. Verification may take up to 24 hours after DNS propagation.`,
        },
      });
    } catch (error: any) {
      if (error?.code === "23505") {
        return res
          .status(409)
          .json({ error: "This domain is already registered" });
      }
      console.error("Custom domain error:", error);
      return res.status(500).json({ error: "Internal server error" });
    }
  }

  if (req.method === "GET") {
    const { pubkey } = req.query;
    if (!pubkey || typeof pubkey !== "string") {
      return res.status(400).json({ error: "pubkey parameter required" });
    }

    try {
      const stored = await readCustomDomainForPubkey(pubkey);
      if (stored) {
        return res.status(200).json(stored);
      }
      return res.status(200).json({
        provider: isVercelCustomDomainProvider() ? "vercel" : "replit",
      });
    } catch (error) {
      console.error("Custom domain lookup error:", error);
      return res.status(500).json({ error: "Internal server error" });
    }
  }

  if (req.method === "DELETE") {
    const signedEvent = extractSignedEventFromRequest(req);
    const ownerPubkey = signedEvent?.pubkey ?? "";
    const verification = verifySignedHttpRequestProof(
      signedEvent,
      buildCustomDomainDeleteProof(ownerPubkey)
    );

    if (!verification.ok) {
      return res
        .status(verification.status)
        .json({ error: verification.error });
    }

    try {
      const existing = await pool.query(
        "SELECT domain FROM custom_domains WHERE pubkey = $1",
        [ownerPubkey]
      );
      const domain: string | undefined = existing.rows[0]?.domain;
      if (domain) {
        await detachCustomDomainFromProvider(domain);
      }
      await pool.query("DELETE FROM custom_domains WHERE pubkey = $1", [
        ownerPubkey,
      ]);
      return res.status(200).json({ success: true });
    } catch (error) {
      console.error("Custom domain delete error:", error);
      return res.status(500).json({ error: "Internal server error" });
    }
  }

  return res.status(405).json({ error: "Method not allowed" });
}
