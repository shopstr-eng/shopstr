import { getDbPool } from "@/utils/db/db-service";
import { isVercelCustomDomainProvider } from "@/utils/hosting";
import {
  addDomainToVercelProject,
  relatedCustomDomainHosts,
  removeDomainFromVercelProject,
  verifyDomainOnVercelProject,
  type VercelDnsRecord,
  type VercelDomainStatus,
} from "@/utils/vercel-domains";

export type StoredCustomDomain = {
  domain: string;
  verified: boolean;
  status: VercelDomainStatus | "pending";
  dnsRecords: VercelDnsRecord[];
  lastError: string | null;
  lastCheckedAt: string | null;
  provider: "vercel" | "replit";
};

function parseRecords(value: unknown): VercelDnsRecord[] {
  if (Array.isArray(value)) return value as VercelDnsRecord[];
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

export async function readCustomDomainForPubkey(
  pubkey: string
): Promise<StoredCustomDomain | null> {
  const pool = getDbPool();
  const result = await pool.query(
    `SELECT domain, verified, status, dns_records, last_error, last_checked_at
     FROM custom_domains WHERE pubkey = $1`,
    [pubkey]
  );
  if (!result.rows[0]) return null;
  const row = result.rows[0];
  return {
    domain: row.domain,
    verified: Boolean(row.verified),
    status:
      (row.status as VercelDomainStatus) ||
      (row.verified ? "verified" : "pending"),
    dnsRecords: parseRecords(row.dns_records),
    lastError: row.last_error ?? null,
    lastCheckedAt: row.last_checked_at
      ? new Date(row.last_checked_at).toISOString()
      : null,
    provider: isVercelCustomDomainProvider() ? "vercel" : "replit",
  };
}

async function persistDomainStatus(
  pubkey: string,
  status: VercelDomainStatus,
  records: VercelDnsRecord[],
  error: string | null
): Promise<void> {
  const pool = getDbPool();
  await pool.query(
    `UPDATE custom_domains
     SET status = $2,
         dns_records = $3::jsonb,
         last_error = $4,
         last_checked_at = NOW(),
         verified = $5,
         updated_at = NOW()
     WHERE pubkey = $1`,
    [pubkey, status, JSON.stringify(records), error, status === "verified"]
  );
}

export async function attachCustomDomainToProvider(
  pubkey: string,
  domain: string
): Promise<StoredCustomDomain> {
  if (!isVercelCustomDomainProvider()) {
    return {
      domain,
      verified: false,
      status: "pending",
      dnsRecords: [],
      lastError: null,
      lastCheckedAt: null,
      provider: "replit",
    };
  }

  const hosts = relatedCustomDomainHosts(domain);
  let primary = await addDomainToVercelProject(domain);
  for (const host of hosts) {
    if (host === domain) continue;
    await addDomainToVercelProject(host);
  }

  await persistDomainStatus(
    pubkey,
    primary.status,
    primary.records,
    primary.error ?? null
  );

  return {
    domain,
    verified: primary.status === "verified",
    status: primary.status,
    dnsRecords: primary.records,
    lastError: primary.error ?? null,
    lastCheckedAt: new Date().toISOString(),
    provider: "vercel",
  };
}

export async function refreshCustomDomainStatus(
  pubkey: string,
  domain: string
): Promise<StoredCustomDomain> {
  if (!isVercelCustomDomainProvider()) {
    const current = await readCustomDomainForPubkey(pubkey);
    if (!current) {
      throw new Error("No custom domain found");
    }
    return current;
  }

  const result = await verifyDomainOnVercelProject(domain);
  for (const host of relatedCustomDomainHosts(domain)) {
    if (host === domain) continue;
    await verifyDomainOnVercelProject(host);
  }
  await persistDomainStatus(
    pubkey,
    result.status,
    result.records,
    result.error ?? null
  );
  return {
    domain,
    verified: result.status === "verified",
    status: result.status,
    dnsRecords: result.records,
    lastError: result.error ?? null,
    lastCheckedAt: new Date().toISOString(),
    provider: "vercel",
  };
}

export async function detachCustomDomainFromProvider(
  domain: string
): Promise<void> {
  if (!isVercelCustomDomainProvider()) return;
  for (const host of relatedCustomDomainHosts(domain)) {
    await removeDomainFromVercelProject(host);
  }
}

export async function refreshPendingCustomDomains(): Promise<{
  checked: number;
  verified: number;
}> {
  if (!isVercelCustomDomainProvider()) {
    return { checked: 0, verified: 0 };
  }
  const pool = getDbPool();
  const pending = await pool.query<{ pubkey: string; domain: string }>(
    `SELECT pubkey, domain FROM custom_domains
     WHERE COALESCE(status, 'pending') <> 'verified'
     ORDER BY last_checked_at NULLS FIRST
     LIMIT 20`
  );
  let verified = 0;
  for (const row of pending.rows) {
    const result = await refreshCustomDomainStatus(row.pubkey, row.domain);
    if (result.verified) verified += 1;
  }
  return { checked: pending.rows.length, verified };
}
