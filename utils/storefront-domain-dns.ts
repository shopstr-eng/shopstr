import dns from "dns";
import { promisify } from "util";
import { isSameOrSubdomain, SHOPSTR_DOMAINS } from "@/utils/storefront-domains";

const resolveCname = promisify(dns.resolveCname);
const resolve4 = promisify(dns.resolve4);

export const CUSTOM_DOMAIN_CNAME_TARGET = "shopstr.market";
export const CUSTOM_DOMAIN_KNOWN_IPS = ["34.111.179.208"];

export type CustomDomainDnsResult = {
  dnsOk: boolean;
  cnameOk: boolean;
  aOk: boolean;
  resolvedCname: string | null;
  resolvedIps: string[];
};

async function resolveShopstrIps(): Promise<string[]> {
  try {
    return await resolve4(CUSTOM_DOMAIN_CNAME_TARGET);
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
  const cnameOk = cnames.some((cname) =>
    SHOPSTR_DOMAINS.some((target) => isSameOrSubdomain(cname, target))
  );

  let resolvedIps: string[] = [];
  let aOk = false;
  if (!cnameOk) {
    try {
      resolvedIps = await resolve4(domain);
    } catch {}

    aOk = resolvedIps.some((ip) => CUSTOM_DOMAIN_KNOWN_IPS.includes(ip));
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
