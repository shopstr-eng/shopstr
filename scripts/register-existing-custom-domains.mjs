#!/usr/bin/env node
/**
 * Dry-run by default. Registers seller custom domains already stored in
 * Postgres onto the Vercel project at cutover.
 *
 * Env names: DATABASE_URL, VERCEL_API_TOKEN, VERCEL_PROJECT_ID, VERCEL_TEAM_ID
 * Pass --execute to call the Vercel API. CI must not pass --execute.
 */
import pg from "pg";

const execute = process.argv.includes("--execute");

console.log(`Register existing seller domains on Vercel
Mode: ${execute ? "EXECUTE" : "DRY-RUN"}
Reads custom_domains from DATABASE_URL and adds each domain, plus www for an apex.
`);

if (!execute) {
  console.log("Dry-run only. Re-run with --execute after the owner asks.");
  process.exit(0);
}

if (process.env.CI === "true") {
  console.error("Refusing to call Vercel or the database in CI.");
  process.exit(1);
}

const databaseUrl = process.env.DATABASE_URL;
const token = process.env["VERCEL_API_TOKEN"];
const projectId = process.env.VERCEL_PROJECT_ID;
const teamId = process.env.VERCEL_TEAM_ID;
if (!databaseUrl || !token || !projectId) {
  console.error(
    "DATABASE_URL, VERCEL_API_TOKEN, and VERCEL_PROJECT_ID must be set."
  );
  process.exit(1);
}

const pool = new pg.Pool({ connectionString: databaseUrl, max: 1 });
const teamQuery = teamId ? `?teamId=${encodeURIComponent(teamId)}` : "";

try {
  const result = await pool.query(
    "SELECT domain FROM custom_domains ORDER BY domain"
  );
  for (const row of result.rows) {
    const hosts = [row.domain];
    if (!row.domain.startsWith("www.") && row.domain.split(".").length === 2) {
      hosts.push(`www.${row.domain}`);
    }
    for (const host of hosts) {
      const response = await fetch(
        `https://api.vercel.com/v10/projects/${encodeURIComponent(projectId)}/domains${teamQuery}`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ name: host }),
        }
      );
      const body = await response.json().catch(() => ({}));
      console.log(
        JSON.stringify({
          domain: host,
          status: response.status,
          verified: body?.verified ?? false,
        })
      );
    }
  }
} finally {
  await pool.end();
}
