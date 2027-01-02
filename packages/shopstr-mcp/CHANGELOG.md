# Changelog

All notable changes to `@shopstr/mcp` are documented in this file.

## Unreleased

### Added

- Product responses now include `ageRestriction` (`18` or `21`) when a listing
  is age-restricted. The field is parsed from `["age-restriction","18"|"21"]`
  and from NIP-36 content-warning tags. A content warning without an age tag is
  reported as `18`.

### Changed

- NIP-05 verification now uses the same address check as the app's other
  server-side fetches, so more special-use IPv6 ranges (NAT64, 6to4,
  IPv4-compatible, site-local, multicast) and `198.18.0.0/15` are refused.
- `search_products` treats the currency codes `SAT`, `SATS` and `sats` as one
  currency. A pagination cursor from a search that used `SAT` before this
  change no longer matches; restart that search without the cursor. `sats`
  cursors keep working, and the spelling can now change between pages.
- Internal API: `NostrManager.fetch()` no longer rejects with `TimeoutError`
  when a relay fetch times out. It now resolves with the events received
  before the timeout. The internal `fetchWithStatus()` method distinguishes a
  complete response (EOSE) from a partial one, resolving
  `{ events, complete: false }` on timeout. (Neither method is part of the
  published package exports; the server exposes MCP tools only.)
- Relay metadata gained `relaysIncomplete`: timed-out relays no longer count
  toward `coverage`, and `degraded` is set when any relay is incomplete.
- Relay connection attempts are now bounded. Bare `NostrManager` instances
  default to a 4s connection timeout; the MCP server defaults to 5s,
  configurable via `SHOPSTR_MCP_RELAY_CONNECT_TIMEOUT_MS`.
- `subscribe()` now starts relay keep-alive in the background and returns the
  subscription handle without awaiting it, so a slow or unreachable relay does
  not delay completion of `subscribe()`.
