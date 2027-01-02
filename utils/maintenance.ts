function isTruthyEnv(value: string | undefined): boolean {
  return ["1", "true", "yes", "on"].includes(value?.trim().toLowerCase() ?? "");
}

/** Full maintenance: pages and writes stop. Health checks stay up. */
export function isMaintenanceMode(): boolean {
  return isTruthyEnv(process.env.SHOPSTR_MAINTENANCE_MODE);
}

/**
 * Read-only freeze for a database cutover. Reads continue; writes return 503.
 * Maintenance mode implies read-only.
 */
export function isReadOnlyMode(): boolean {
  return isMaintenanceMode() || isTruthyEnv(process.env.SHOPSTR_READ_ONLY);
}

export function isSafeReadMethod(method: string | undefined): boolean {
  const normalized = (method ?? "GET").toUpperCase();
  return (
    normalized === "GET" || normalized === "HEAD" || normalized === "OPTIONS"
  );
}

export function isMaintenanceExemptPath(pathname: string): boolean {
  return (
    pathname === "/api/health" ||
    pathname === "/api/ready" ||
    pathname === "/maintenance" ||
    pathname.startsWith("/_next/") ||
    pathname === "/manifest.json" ||
    pathname === "/service-worker.js"
  );
}
