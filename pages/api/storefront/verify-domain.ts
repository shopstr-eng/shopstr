import type { NextApiRequest, NextApiResponse } from "next";
import { getDbPool } from "@/utils/db/db-service";
import {
  buildCustomDomainVerifyProof,
  extractSignedEventFromRequest,
  verifySignedHttpRequestProof,
} from "@/utils/nostr/request-auth";
import { applyRateLimit } from "@/utils/rate-limit";
import {
  checkCustomDomainDns,
  customDomainOwnershipRecord,
  getCustomDomainCnameTarget,
  hasCustomDomainOwnershipRecord,
} from "@/utils/storefront-domain-dns";
import { isVercelCustomDomainProvider } from "@/utils/hosting";
import { refreshCustomDomainStatus } from "@/utils/custom-domain-service";

const pool = getDbPool();

function ownershipMessage(domain: string, pubkey: string): string {
  const { host, value } = customDomainOwnershipRecord(domain, pubkey);
  return `Your domain points to Shopstr. To confirm it is yours, add a TXT record at ${host} with the value ${value}, then verify again.`;
}

// Each call performs DNS lookups + DB writes; tight per-IP cap.
const RATE_LIMIT = { limit: 30, windowMs: 60 * 1000 };

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  if (!applyRateLimit(req, res, "verify-domain", RATE_LIMIT)) return;

  const signedEvent = extractSignedEventFromRequest(req);
  const ownerPubkey = signedEvent?.pubkey ?? "";
  const verification = verifySignedHttpRequestProof(
    signedEvent,
    buildCustomDomainVerifyProof(ownerPubkey)
  );

  if (!verification.ok) {
    return res.status(verification.status).json({ error: verification.error });
  }

  try {
    const result = await pool.query(
      "SELECT domain FROM custom_domains WHERE pubkey = $1",
      [ownerPubkey]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: "No custom domain found" });
    }

    const domain = result.rows[0].domain;
    if (isVercelCustomDomainProvider()) {
      const refreshed = await refreshCustomDomainStatus(ownerPubkey, domain);
      return res.status(200).json({
        domain,
        verified: refreshed.verified,
        status: refreshed.status,
        records: refreshed.dnsRecords,
        message: refreshed.verified
          ? "Domain verified successfully!"
          : refreshed.lastError ||
            "Vercel has not verified this domain yet. Add the DNS records shown for your shop, then check again.",
      });
    }
    const { dnsOk } = await checkCustomDomainDns(domain);
    const ownershipOk =
      dnsOk && (await hasCustomDomainOwnershipRecord(domain, ownerPubkey));
    const verified = dnsOk && ownershipOk;

    if (verified) {
      await pool.query(
        "UPDATE custom_domains SET verified = true, updated_at = NOW() WHERE pubkey = $1",
        [ownerPubkey]
      );
    }

    return res.status(200).json({
      domain,
      verified,
      message: verified
        ? "Domain verified successfully!"
        : dnsOk
          ? ownershipMessage(domain, ownerPubkey)
          : `DNS records not found yet. Make sure your CNAME record points to ${getCustomDomainCnameTarget()} and wait for DNS propagation (can take up to 48 hours).`,
    });
  } catch (error) {
    console.error("Domain verification error:", error);
    return res.status(500).json({ error: "Verification failed" });
  }
}
