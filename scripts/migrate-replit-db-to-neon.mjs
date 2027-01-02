#!/usr/bin/env node
/**
 * Dry-run by default. Copies the Replit-managed Postgres database to the Neon
 * database injected by the Vercel Marketplace integration.
 *
 * Env names only:
 *   SOURCE_DATABASE_URL  Replit DATABASE_URL
 *   TARGET_DATABASE_URL  Vercel/Neon DATABASE_URL
 *
 * Pass --execute to run pg_dump/pg_restore. CI must not pass --execute.
 */
import { spawnSync } from "node:child_process";

const execute = process.argv.includes("--execute");
const source = process.env.SOURCE_DATABASE_URL;
const target = process.env.TARGET_DATABASE_URL;

const TABLES = [
  "product_events",
  "deleted_product_events",
  "contact_list_events",
  "review_events",
  "report_events",
  "message_events",
  "profile_events",
  "wallet_events",
  "community_events",
  "config_events",
  "discount_codes",
  "mcp_api_keys",
  "mcp_orders",
  "p2pk_escrow_orders",
  "order_participants",
  "schema_milestones",
  "hodl_escrow_orders",
  "hodl_checkout_requests",
  "hodl_escrow_payouts",
  "shop_slugs",
  "custom_domains",
  "failed_relay_publishes",
  "cron_job_locks",
  "schema_setup",
];

const SEQUENCES = [
  ["discount_codes", "id"],
  ["mcp_api_keys", "id"],
  ["mcp_orders", "id"],
];

function printPlan() {
  console.log(`Shopstr database move: Replit Neon -> Vercel Marketplace Neon
Mode: ${execute ? "EXECUTE" : "DRY-RUN"}

Write freeze
1. Set HODL_RECOVERY_IN_PROCESS=false on Replit and stop any external caller of /api/lightning/sync-hodl-orders.
2. Set SHOPSTR_READ_ONLY=true, or SHOPSTR_MAINTENANCE_MODE=true if shoppers should see the maintenance page.
3. Wait for in-flight checkouts to finish.

Dump and restore
  pg_dump --format=custom --no-owner --no-acl --dbname="$SOURCE_DATABASE_URL" --file=shopstr-replit.dump
  pg_restore --clean --if-exists --no-owner --no-acl --dbname="$TARGET_DATABASE_URL" shopstr-replit.dump

Verify
- Compare row counts for: ${TABLES.join(", ")}
- Reset sequences:
${SEQUENCES.map(
  ([table, column]) =>
    `  SELECT setval(pg_get_serial_sequence('${table}','${column}'), COALESCE((SELECT MAX(${column}) FROM ${table}), 1), true);`
).join("\n")}

Schema
- Point the Vercel app at TARGET_DATABASE_URL.
- Call GET /api/cron/schema-setup with Authorization: Bearer CRON_SECRET so schema setup runs once.

Secrets that must stay identical
- MCP_ENCRYPTION_KEY
- HODL_ESCROW_ENCRYPTION_KEY
- ARBITER_PRIVKEY
- ARBITER_NOSTR_PRIVKEY
- LND macaroon and TLS hex values
- Cashu wallet secrets already stored with MCP_ENCRYPTION_KEY

Rollback
1. Leave Vercel schedules disabled.
2. Point DNS back to Replit if it was moved.
3. Clear SHOPSTR_READ_ONLY / SHOPSTR_MAINTENANCE_MODE on Replit.
4. Re-enable the Replit HODL loop only after Vercel payment jobs are off.
`);
}

function run(command, args, env) {
  const result = spawnSync(command, args, {
    stdio: "inherit",
    env: { ...process.env, ...env },
  });
  if (result.status !== 0) {
    throw new Error(`${command} failed with status ${result.status}`);
  }
}

async function verify(url) {
  const { default: pg } = await import("pg");
  const pool = new pg.Pool({ connectionString: url, max: 1 });
  try {
    const counts = {};
    for (const table of TABLES) {
      const exists = await pool.query(`SELECT to_regclass($1) AS name`, [
        `public.${table}`,
      ]);
      if (!exists.rows[0]?.name) {
        counts[table] = null;
        continue;
      }
      const result = await pool.query(
        `SELECT COUNT(*)::int AS count FROM ${table}`
      );
      counts[table] = result.rows[0].count;
    }
    for (const [table, column] of SEQUENCES) {
      await pool.query(
        `SELECT setval(pg_get_serial_sequence($1, $2), COALESCE((SELECT MAX(${column}) FROM ${table}), 1), true)`,
        [table, column]
      );
    }
    return counts;
  } finally {
    await pool.end();
  }
}

printPlan();

if (!execute) {
  console.log(
    "Dry-run only. Re-run with --execute to dump, restore, and verify."
  );
  process.exit(0);
}

if (!source || !target) {
  console.error("SOURCE_DATABASE_URL and TARGET_DATABASE_URL must be set.");
  process.exit(1);
}

if (process.env.CI === "true") {
  console.error("Refusing to open database connections in CI.");
  process.exit(1);
}

run("pg_dump", [
  "--format=custom",
  "--no-owner",
  "--no-acl",
  `--dbname=${source}`,
  "--file=shopstr-replit.dump",
]);
run("pg_restore", [
  "--clean",
  "--if-exists",
  "--no-owner",
  "--no-acl",
  `--dbname=${target}`,
  "shopstr-replit.dump",
]);

const sourceCounts = await verify(source);
const targetCounts = await verify(target);
console.log(JSON.stringify({ sourceCounts, targetCounts }, null, 2));

const mismatches = TABLES.filter(
  (table) => sourceCounts[table] !== targetCounts[table]
);
if (mismatches.length) {
  console.error("Row-count mismatch:", mismatches.join(", "));
  process.exit(1);
}
console.log("Row counts match and sequences were reset.");
