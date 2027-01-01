#!/usr/bin/env node
/**
 * Dry-run by default. Schema setup itself runs inside the app the first time
 * it connects, guarded by a transaction advisory lock and schema_setup.version.
 *
 * After DATABASE_URL points at the new Neon database, either start the app or
 * call GET /api/cron/schema-setup with Authorization: Bearer CRON_SECRET.
 */
const execute = process.argv.includes("--execute");
const baseUrl = process.env.NEXT_PUBLIC_BASE_URL;
const cronSecret = process.env["CRON_SECRET"];

console.log(`Schema setup
Mode: ${execute ? "EXECUTE" : "DRY-RUN"}
The app records the applied version in schema_setup and skips DDL on later cold starts.
`);

if (!execute) {
  console.log(
    "Dry-run only. Re-run with --execute to call /api/cron/schema-setup."
  );
  process.exit(0);
}

if (process.env.CI === "true") {
  console.error("Refusing to call a live deployment from CI.");
  process.exit(1);
}

if (!baseUrl || !cronSecret) {
  console.error("NEXT_PUBLIC_BASE_URL and CRON_SECRET must be set.");
  process.exit(1);
}

const response = await fetch(
  `${baseUrl.replace(/\/$/, "")}/api/cron/schema-setup`,
  {
    headers: { Authorization: `Bearer ${cronSecret}` },
  }
);
const body = await response.json().catch(() => ({}));
console.log(JSON.stringify({ status: response.status, body }, null, 2));
if (!response.ok) process.exit(1);
