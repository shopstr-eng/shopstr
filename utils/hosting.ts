/** True when this process is running on Vercel. */
export function isVercelRuntime(): boolean {
  return process.env.VERCEL === "1";
}

export function isVercelCustomDomainProvider(): boolean {
  return process.env.CUSTOM_DOMAIN_PROVIDER?.trim().toLowerCase() === "vercel";
}

function parseFlag(value: string | undefined): boolean | null {
  const normalized = value?.trim().toLowerCase();
  if (!normalized) return null;
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  return null;
}

/**
 * In-process HODL recovery stays on by default so Replit keeps today's
 * 30-second loop. Vercel turns it off unless HODL_RECOVERY_IN_PROCESS is set.
 */
export function shouldRunHodlRecoveryInProcess(): boolean {
  const flag = parseFlag(process.env.HODL_RECOVERY_IN_PROCESS);
  if (flag !== null) return flag;
  return !isVercelRuntime();
}

/**
 * MCP sessions stay in memory on a long-lived Replit process. Vercel uses
 * stateless Streamable HTTP so any instance can handle the next request.
 */
export function shouldUseStatelessMcpSessions(): boolean {
  const mode = process.env.MCP_SESSION_MODE?.trim().toLowerCase();
  if (mode === "stateless") return true;
  if (mode === "memory" || mode === "stateful") return false;
  return isVercelRuntime();
}

export function getDbPoolMax(): number {
  const configured = Number(process.env.PG_POOL_MAX);
  if (Number.isInteger(configured) && configured > 0) return configured;
  return isVercelRuntime() ? 2 : 10;
}

/** Hosts that serve the app itself on Vercel, never a seller custom domain. */
export function getConfiguredPlatformHosts(): string[] {
  const hosts = new Set<string>();
  const vercelUrl = process.env.VERCEL_URL?.trim().toLowerCase();
  if (vercelUrl) hosts.add(vercelUrl.replace(/:\d+$/, ""));

  const productionUrl = process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim()
    .toLowerCase()
    .replace(/:\d+$/, "");
  if (productionUrl) hosts.add(productionUrl);

  for (const raw of (process.env.STOREFRONT_PLATFORM_HOSTS ?? "").split(",")) {
    const host = raw.trim().toLowerCase().replace(/:\d+$/, "");
    if (host) hosts.add(host);
  }
  return [...hosts];
}
