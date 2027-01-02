# Vercel migration

This document is the cutover plan for moving Shopstr from Replit to Vercel
(Pro, Fluid compute). Production at `shopstr.market` stays on Replit until the
owner approves a cutover. Do not create a Vercel project, change DNS, or copy
secret values until the owner asks.

Shopstr is a Next.js 16 Pages Router PWA. There is no native mobile app. The
manifest, service worker, and in-app links keep working after a host move
because they use root-relative URLs (`/manifest.json`, `/service-worker.js`).
`packages/shopstr-mcp` talks to Nostr relays, not to the web host, so a host
move does not break that package.

## What stays the same on Replit

Today's Replit env needs no new required variables:

- The in-process HODL loop stays on unless `HODL_RECOVERY_IN_PROCESS=false`.
- MCP sessions stay in memory.
- Custom domains keep the current CNAME/A + `_shopstr-verify` TXT flow unless
  `CUSTOM_DOMAIN_PROVIDER=vercel`.
- `CUSTOM_DOMAIN_CNAME_TARGET` defaults to `shopstr.market`.
- `CUSTOM_DOMAIN_KNOWN_IPS` defaults to `34.111.179.208`.
- The Postgres pool stays at 10 unless `PG_POOL_MAX` is set.

`replit.nix` still lists `nodejs-18_x`. The Replit deploy uses `.replit`
`nodejs-22` and `npm run build:deploy`, so that nix pin is unused by the
current deploy path. Leave it unless a later Replit change starts reading it.

## Owner-side setup before a Vercel preview can run

The owner must do these steps. This repository change does not create them.

1. Create a Vercel Pro project from this GitHub repo. Enable Fluid compute.
2. Set the Node.js version to 22.x. Install with `npm ci`. Build with
   `npm run build` (not `build:deploy`).
3. Add a Neon database from the Vercel Marketplace. The integration injects
   `DATABASE_URL`. Do not reuse the Replit-managed Neon URL after cutover:
   that database is not reachable once Shopstr leaves Replit.
4. Copy the env vars below. Use names only in tickets and docs.
5. Set `CRON_SECRET` so Vercel Cron can call the scheduled routes.
6. If Lightning escrow is on, make the LND gRPC listener reachable from
   Vercel (`LND_HOST`, `LND_TLS_CERT_HEX`, `LND_INVOICE_MACAROON_HEX`,
   `LND_PAYMENT_MACAROON_HEX`).
7. For seller custom domains on Vercel, set `CUSTOM_DOMAIN_PROVIDER=vercel`,
   `VERCEL_API_TOKEN`, `VERCEL_PROJECT_ID`, and `VERCEL_TEAM_ID` if the
   project is on a team.

Preview deployments use `*.vercel.app`. Those hosts are treated as the app
itself, not as seller custom domains.

## Environment variables

Carry these over **unchanged**. Changing them loses encrypted MCP keys, HODL
preimages, or arbiter signatures:

- `DATABASE_URL` — after the data move this is the **new** Neon URL injected
  by Vercel, not the Replit URL. The value changes because the database
  moves; the data and encryption keys do not.
- `MCP_ENCRYPTION_KEY`
- `HODL_ESCROW_ENCRYPTION_KEY`
- `ARBITER_PRIVKEY`
- `ARBITER_NOSTR_PRIVKEY`
- `NEXT_PUBLIC_ARBITER_PUBKEY`
- `NEXT_PUBLIC_ARBITER_NOSTR_PUBKEY`
- `ARBITER_NOSTR_PUBKEY`
- `LND_HOST`
- `LND_TLS_CERT_HEX`
- `LND_INVOICE_MACAROON_HEX`
- `LND_PAYMENT_MACAROON_HEX`
- Cashu / wallet secrets already encrypted with `MCP_ENCRYPTION_KEY`

Also copy the rest of the current production env, including:

- `HODL_INVOICE_PROVIDER`
- `NEXT_PUBLIC_HODL_ESCROW_ENABLED`
- `NEXT_PUBLIC_BASE_URL`
- `MCP_ALLOWED_HOSTS`
- `NEXT_PUBLIC_P2PK_ESCROW_ALLOWED_MINTS`
- `CASHU_MINT_VALIDATION_ALLOWED_MINTS`
- `SHOPSTR_TRUSTED_MINT_URL`

Vercel-only or newly optional names:

- `CRON_SECRET` — required on Vercel for cron routes
- `HODL_RECOVERY_IN_PROCESS` — default on for Replit, off on Vercel
- `MCP_SESSION_MODE` — `stateless` on Vercel, `memory` on Replit
- `PG_POOL_MAX` — default 2 on Vercel, 10 elsewhere
- `STOREFRONT_PLATFORM_HOSTS` — extra deployment hosts that are not custom domains
- `CUSTOM_DOMAIN_CNAME_TARGET`
- `CUSTOM_DOMAIN_KNOWN_IPS`
- `CUSTOM_DOMAIN_PROVIDER` — set to `vercel` only after the Vercel project exists
- `VERCEL_API_TOKEN`
- `VERCEL_PROJECT_ID`
- `VERCEL_TEAM_ID`
- `SHOPSTR_MAINTENANCE_MODE`
- `SHOPSTR_READ_ONLY`

Never put secret values in git, docs, or pull requests.

## Schedules

Replit keeps the in-process loop: HODL recovery runs at startup and every 30
seconds while `HODL_INVOICE_PROVIDER=lnd`.

Vercel Cron (Pro) calls:

- `GET /api/lightning/sync-hodl-orders` every minute
- `GET /api/cron/custom-domain-verify` every five minutes

Both require `Authorization: Bearer CRON_SECRET`. A Postgres row lock stops
overlapping runs. Never run the Replit loop and the Vercel HODL schedule
against the same live payment state at the same time.

## Database move: Replit Neon to Vercel Neon

Production Postgres is Replit-managed Neon. It will not stay reachable after
Shopstr leaves Replit. Cutover copies that data into the Neon database added
through the Vercel Marketplace.

Use `scripts/migrate-replit-db-to-neon.mjs`. It is dry-run by default and
refuses real connections in CI.

1. Add the Vercel Marketplace Neon database. Leave production traffic on
   Replit.
2. Take a practice dump/restore into the new database and run verification.
3. Start the write freeze:
   - Set `HODL_RECOVERY_IN_PROCESS=false` on Replit.
   - Stop any external caller of `/api/lightning/sync-hodl-orders`.
   - Set `SHOPSTR_READ_ONLY=true`, or `SHOPSTR_MAINTENANCE_MODE=true` if
     shoppers should see the maintenance page.
4. Take the final `pg_dump` from `SOURCE_DATABASE_URL` (the Replit
   `DATABASE_URL`).
5. `pg_restore` into `TARGET_DATABASE_URL` (the Vercel-injected Neon URL).
6. Verify row counts per table and reset sequences for `discount_codes`,
   `mcp_api_keys`, and `mcp_orders`.
7. Keep `MCP_ENCRYPTION_KEY` and the other secrets listed above identical.
8. Point the Vercel preview or production app at the new `DATABASE_URL` and
   run schema setup once (`scripts/run-schema-setup.mjs` or
   `GET /api/cron/schema-setup`).
9. Only after the owner approves, move DNS.

`pg_dump` / `pg_restore` commands:

```bash
pg_dump --format=custom --no-owner --no-acl \
  --dbname="$SOURCE_DATABASE_URL" --file=shopstr-replit.dump
pg_restore --clean --if-exists --no-owner --no-acl \
  --dbname="$TARGET_DATABASE_URL" shopstr-replit.dump
```

## Custom domains

Until `CUSTOM_DOMAIN_PROVIDER=vercel`, sellers still use the current Replit
DNS check.

When the provider is `vercel`:

- Saving a domain adds it to the Vercel project, plus `www` for an apex.
- The seller UI shows the CNAME/A and TXT records Vercel returns.
- Status is stored as `pending`, `verified`, `misconfigured`, or `error`.
- **Check now** and the five-minute schedule re-check Vercel.
- Removing or changing a domain removes it from Vercel.
- If another Vercel account already holds the domain, the seller is told to
  remove it there or complete Vercel's ownership TXT, then try again.
- Adds are limited to 100/hour and verifies to 50/hour, with a pending retry
  instead of a hard failure.

At cutover, run `scripts/register-existing-custom-domains.mjs` (dry-run by
default) to attach domains already stored in Postgres.

### Wildcard shop hosts

`*.shopstr.market` and `*.shopstr.store` need one of:

1. **Vercel DNS.** Move the zone to Vercel and add the wildcard domain on the
   project. Vercel can then issue the wildcard certificate.
2. **Delegated validation.** Keep DNS at the current registrar, add the
   wildcard on the Vercel project, and publish the `_vercel` TXT / CNAME
   records Vercel shows for wildcard verification.

Apex `shopstr.market` / `shopstr.store` and `www` are ordinary project
domains. Seller custom domains are added one by one through the Domains API.

## DNS cutover

Do this only after the owner approves.

1. Confirm the Vercel deployment serves the app on its `*.vercel.app` host.
2. Confirm the new Neon database has matching row counts.
3. Lower TTLs on `shopstr.market` and `shopstr.store` ahead of time.
4. Point apex/`www` at Vercel using the records Vercel shows for the project.
5. Point `*.shopstr.market` and `*.shopstr.store` using one of the wildcard
   options above.
6. Ask sellers with custom domains to publish the Vercel records, or do it
   for domains Shopstr controls.
7. Keep Replit running until traffic and escrow recovery look healthy.

## Rollback

1. Disable Vercel Cron schedules first. Never run HODL recovery on Vercel and
   Replit together.
2. Point `shopstr.market` and `shopstr.store` DNS back to Replit
   (`CUSTOM_DOMAIN_KNOWN_IPS` / the Replit deployment).
3. Clear `SHOPSTR_READ_ONLY` and `SHOPSTR_MAINTENANCE_MODE` on Replit.
4. Re-enable `HODL_RECOVERY_IN_PROCESS` on Replit only after Vercel payment
   jobs are off.
5. If writes landed on the new Neon database after cutover, dump that
   database back before reopening Replit writes. Do not reopen both sides.

## PWA and MCP after the host move

- `public/manifest.json` uses `"start_url": "/"` and `"scope": "/"`.
- The service worker is registered at `/service-worker.js`.
- There are no Apple App Site Association or Digital Asset Links files.
- The standalone MCP package reads relays from `SHOPSTR_MCP_RELAYS` and does
  not call `shopstr.market`.
