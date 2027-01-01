export type VercelDnsRecord = {
  type: string;
  name: string;
  value: string;
};

export type VercelDomainStatus =
  "pending" | "verified" | "misconfigured" | "error";

export type VercelDomainResult = {
  domain: string;
  status: VercelDomainStatus;
  records: VercelDnsRecord[];
  error?: string;
  claimedByOtherAccount?: boolean;
};

type FetchLike = typeof fetch;

const VERCEL_API = "https://api.vercel.com";
const ADD_LIMIT_PER_HOUR = 100;
const VERIFY_LIMIT_PER_HOUR = 50;

type RateWindow = { startedAt: number; count: number };

const addWindow: RateWindow = { startedAt: 0, count: 0 };
const verifyWindow: RateWindow = { startedAt: 0, count: 0 };

function vercelConfig() {
  const token = process.env["VERCEL_API_TOKEN"]?.trim();
  const projectId = process.env.VERCEL_PROJECT_ID?.trim();
  const teamId = process.env.VERCEL_TEAM_ID?.trim();
  return { token, projectId, teamId };
}

export function isVercelDomainsConfigured(): boolean {
  const { token, projectId } = vercelConfig();
  return Boolean(token && projectId);
}

function teamQuery(teamId: string | undefined): string {
  return teamId ? `?teamId=${encodeURIComponent(teamId)}` : "";
}

function takeSlot(window: RateWindow, limit: number): boolean {
  const now = Date.now();
  if (now - window.startedAt >= 60 * 60 * 1000) {
    window.startedAt = now;
    window.count = 0;
  }
  if (window.count >= limit) return false;
  window.count += 1;
  return true;
}

async function vercelFetch(
  path: string,
  init: RequestInit,
  fetchImpl: FetchLike
): Promise<{ status: number; body: any }> {
  const { token } = vercelConfig();
  const response = await fetchImpl(`${VERCEL_API}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });
  let body: any = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  return { status: response.status, body };
}

function recordsFromVercel(domain: string, body: any): VercelDnsRecord[] {
  const records: VercelDnsRecord[] = [];
  const recommended = body?.recommendedCNAME ?? body?.cnames;
  if (Array.isArray(body?.verification)) {
    for (const item of body.verification) {
      if (item?.type && item?.value) {
        records.push({
          type: String(item.type),
          name: String(item.domain ?? item.name ?? domain),
          value: String(item.value),
        });
      }
    }
  }
  if (typeof recommended === "string") {
    records.push({ type: "CNAME", name: domain, value: recommended });
  }
  if (Array.isArray(body?.recommendedIPv4)) {
    for (const item of body.recommendedIPv4) {
      const value = Array.isArray(item?.value) ? item.value[0] : item?.value;
      if (value) {
        records.push({
          type: "A",
          name: domain,
          value: String(value),
        });
      }
    }
  }
  const apex = domain.split(".").length === 2;
  const routing = apex
    ? { type: "A", name: domain, value: "76.76.21.21" }
    : { type: "CNAME", name: domain, value: "cname.vercel-dns.com" };
  if (
    !records.some(
      (record) => record.type === routing.type && record.name === routing.name
    )
  ) {
    records.push(routing);
  }
  return records;
}

function statusFromVercel(body: any, httpStatus: number): VercelDomainStatus {
  if (httpStatus >= 500) return "error";
  if (body?.verified === true && body?.configured !== false) return "verified";
  if (body?.configured === false || body?.misconfigured === true) {
    return "misconfigured";
  }
  return "pending";
}

function claimedByOtherAccount(status: number, body: any): boolean {
  const message = String(body?.error?.message ?? body?.message ?? "");
  return (
    status === 409 || /already in use|another account|owned by/i.test(message)
  );
}

export function relatedCustomDomainHosts(domain: string): string[] {
  const hosts = [domain];
  if (domain.startsWith("www.")) {
    hosts.push(domain.slice(4));
  } else if (domain.split(".").length === 2) {
    hosts.push(`www.${domain}`);
  }
  return [...new Set(hosts)];
}

export async function addDomainToVercelProject(
  domain: string,
  fetchImpl: FetchLike = fetch
): Promise<VercelDomainResult> {
  if (!isVercelDomainsConfigured()) {
    return {
      domain,
      status: "error",
      records: [],
      error: "Vercel domain credentials are not configured",
    };
  }
  if (!takeSlot(addWindow, ADD_LIMIT_PER_HOUR)) {
    return {
      domain,
      status: "pending",
      records: [],
      error: "Vercel domain add rate limit reached; retry later",
    };
  }

  const { projectId, teamId } = vercelConfig();
  const { status, body } = await vercelFetch(
    `/v10/projects/${encodeURIComponent(projectId!)}/domains${teamQuery(teamId)}`,
    { method: "POST", body: JSON.stringify({ name: domain }) },
    fetchImpl
  );

  if (claimedByOtherAccount(status, body)) {
    return {
      domain,
      status: "error",
      records: [],
      claimedByOtherAccount: true,
      error:
        "This domain is already attached to another Vercel account. Remove it there, or add a TXT record if Vercel asks you to prove ownership, then try again.",
    };
  }

  if (status >= 400) {
    return {
      domain,
      status: "error",
      records: recordsFromVercel(domain, body),
      error: String(
        body?.error?.message ?? "Could not add the domain to Vercel"
      ),
    };
  }

  return {
    domain,
    status: statusFromVercel(body, status),
    records: recordsFromVercel(domain, body),
  };
}

export async function verifyDomainOnVercelProject(
  domain: string,
  fetchImpl: FetchLike = fetch
): Promise<VercelDomainResult> {
  if (!isVercelDomainsConfigured()) {
    return {
      domain,
      status: "error",
      records: [],
      error: "Vercel domain credentials are not configured",
    };
  }
  if (!takeSlot(verifyWindow, VERIFY_LIMIT_PER_HOUR)) {
    return {
      domain,
      status: "pending",
      records: [],
      error: "Vercel domain verify rate limit reached; retry later",
    };
  }

  const { projectId, teamId } = vercelConfig();
  const verified = await vercelFetch(
    `/v9/projects/${encodeURIComponent(projectId!)}/domains/${encodeURIComponent(domain)}/verify${teamQuery(teamId)}`,
    { method: "POST" },
    fetchImpl
  );
  const config = await vercelFetch(
    `/v6/domains/${encodeURIComponent(domain)}/config${teamQuery(teamId)}`,
    { method: "GET" },
    fetchImpl
  );

  const body = { ...config.body, ...verified.body };
  if (verified.status >= 400 && verified.status !== 400) {
    return {
      domain,
      status: "error",
      records: recordsFromVercel(domain, body),
      error: String(
        verified.body?.error?.message ?? "Could not verify the domain on Vercel"
      ),
    };
  }

  const misconfigured = config.body?.misconfigured === true;
  return {
    domain,
    status: verified.body?.verified
      ? misconfigured
        ? "misconfigured"
        : "verified"
      : misconfigured
        ? "misconfigured"
        : "pending",
    records: recordsFromVercel(domain, body),
  };
}

export async function removeDomainFromVercelProject(
  domain: string,
  fetchImpl: FetchLike = fetch
): Promise<void> {
  if (!isVercelDomainsConfigured()) return;
  const { projectId, teamId } = vercelConfig();
  await vercelFetch(
    `/v9/projects/${encodeURIComponent(projectId!)}/domains/${encodeURIComponent(domain)}${teamQuery(teamId)}`,
    { method: "DELETE" },
    fetchImpl
  );
}

export function __resetVercelDomainRateLimits(): void {
  addWindow.startedAt = 0;
  addWindow.count = 0;
  verifyWindow.startedAt = 0;
  verifyWindow.count = 0;
}
