import dns from "dns";
import { promisify } from "util";
import { isSameOrSubdomain, SHOPSTR_DOMAINS } from "@/utils/storefront-domains";

const resolveCname = promisify(dns.resolveCname);
const resolve4 = promisify(dns.resolve4);
const resolveTxt = promisify(dns.resolveTxt);

export const CUSTOM_DOMAIN_CNAME_TARGET = "shopstr.market";
export const CUSTOM_DOMAIN_KNOWN_IPS = ["34.111.179.208"];

export function getCustomDomainCnameTarget(): string {
  return (
    process.env.CUSTOM_DOMAIN_CNAME_TARGET?.trim() || CUSTOM_DOMAIN_CNAME_TARGET
  );
}

export function getCustomDomainKnownIps(): string[] {
  const configured = process.env.CUSTOM_DOMAIN_KNOWN_IPS?.trim();
  if (!configured) return [...CUSTOM_DOMAIN_KNOWN_IPS];
  return configured
    .split(",")
    .map((ip) => ip.trim())
    .filter(Boolean);
}

/**
 * DNS pointing at Shopstr does not say which account the domain belongs to.
 * Only someone who controls the domain's DNS can publish this record, so it
 * ties the domain to the account that claims it.
 */
export function customDomainOwnershipRecord(domain: string, pubkey: string) {
  return {
    type: "TXT" as const,
    host: `_shopstr-verify.${domain}`,
    value: `shopstr-verify=${pubkey}`,
  };
}

export async function hasCustomDomainOwnershipRecord(
  domain: string,
  pubkey: string
): Promise<boolean> {
  const { host, value } = customDomainOwnershipRecord(domain, pubkey);
  try {
    const records = await resolveTxt(host);
    // A long TXT record can come back split into several strings.
    return records.some((chunks) => chunks.join("").trim() === value);
  } catch {
    return false;
  }
}

export type CustomDomainDnsResult = {
  dnsOk: boolean;
  cnameOk: boolean;
  aOk: boolean;
  resolvedCname: string | null;
  resolvedIps: string[];
};

async function resolveShopstrIps(): Promise<string[]> {
  try {
    return await resolve4(getCustomDomainCnameTarget());
  } catch {
    return [];
  }
}

/**
 * Checks that a domain points at Shopstr, by CNAME or by A record.
 * A CNAME must be a Shopstr domain or a subdomain of one, so
 * "evilshopstr.market" does not match.
 */
export async function checkCustomDomainDns(
  domain: string
): Promise<CustomDomainDnsResult> {
  let cnames: string[] = [];
  try {
    cnames = await resolveCname(domain);
  } catch {}

  const resolvedCname = cnames[0] ?? null;
  const cnameTarget = getCustomDomainCnameTarget();
  const cnameOk = cnames.some(
    (cname) =>
      isSameOrSubdomain(cname, cnameTarget) ||
      SHOPSTR_DOMAINS.some((target) => isSameOrSubdomain(cname, target))
  );

  let resolvedIps: string[] = [];
  let aOk = false;
  if (!cnameOk) {
    try {
      resolvedIps = await resolve4(domain);
    } catch {}

    aOk = resolvedIps.some((ip) => getCustomDomainKnownIps().includes(ip));
    if (!aOk && resolvedIps.length > 0) {
      const shopstrIps = await resolveShopstrIps();
      aOk = resolvedIps.some((ip) => shopstrIps.includes(ip));
    }
  }

  return {
    dnsOk: cnameOk || aOk,
    cnameOk,
    aOk,
    resolvedCname,
    resolvedIps,
  };
}
