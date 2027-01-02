import type { NostrManager } from "@/utils/nostr/nostr-manager";
import type { NostrEvent } from "@/utils/types/types";
import { getDefaultRelays } from "./relay-config";
import { pickPreferredReplaceableEvent } from "./replaceable-events";

const MESSAGE_RELAY_LIST_KIND = 10050;
const RELAY_LIST_KIND = 10002;
// Checkout waits for this, and one silent relay uses all of it.
const LOOKUP_TIMEOUT_MS = 2000;
const CACHE_MS = 5 * 60 * 1000;
// Both NIPs ask for short lists. The list is written by someone else, so cap
// how many connections it can open.
const MAX_MESSAGE_RELAYS = 5;

const lookups = new Map<
  string,
  { expiresAt: number; relays: Promise<string[]> }
>();

function toRelayUrl(value: string | undefined): string | null {
  try {
    const url = new URL(value ?? "");
    return url.protocol === "wss:" ? url.href.replace(/\/+$/, "") : null;
  } catch {
    return null;
  }
}

function uniqueRelayUrls(values: (string | undefined)[]): string[] {
  const urls = values.map(toRelayUrl).filter((url) => url !== null);
  return [...new Set(urls)];
}

/** Drops the relays that are already in `known`. */
export function excludeRelays(relays: string[], known: string[]): string[] {
  const knownUrls = new Set(uniqueRelayUrls(known));
  return relays.filter((relay) => !knownUrls.has(relay));
}

/**
 * Where a user reads private messages: their kind 10050 list (NIP-17), or the
 * read relays of their kind 10002 list (NIP-65) if they have none.
 */
export function parseMessageRelays(events: NostrEvent[]): string[] {
  const latestTags = (kind: number) =>
    pickPreferredReplaceableEvent(events.filter((event) => event.kind === kind))
      ?.tags ?? [];

  const messageRelays = uniqueRelayUrls(
    latestTags(MESSAGE_RELAY_LIST_KIND)
      .filter(([name]) => name === "relay")
      .map(([, url]) => url)
  );
  const relays =
    messageRelays.length > 0
      ? messageRelays
      : uniqueRelayUrls(
          latestTags(RELAY_LIST_KIND)
            .filter(([name, , use]) => name === "r" && (!use || use === "read"))
            .map(([, url]) => url)
        );
  return relays.slice(0, MAX_MESSAGE_RELAYS);
}

async function fetchSavedRelayLists(pubkey: string): Promise<NostrEvent[]> {
  const response = await fetch(`/api/db/fetch-relays?pubkey=${pubkey}`);
  return response.ok ? await response.json() : [];
}

async function fetchPublishedRelayLists(
  nostr: NostrManager,
  pubkey: string,
  relays: string[]
): Promise<NostrEvent[]> {
  const { events } = await nostr.fetchTransientWithStatus(
    [{ kinds: [MESSAGE_RELAY_LIST_KIND, RELAY_LIST_KIND], authors: [pubkey] }],
    {},
    [...new Set([...relays, ...getDefaultRelays()])],
    LOOKUP_TIMEOUT_MS
  );
  return events;
}

async function lookUpMessageRelays(
  nostr: NostrManager,
  pubkey: string,
  relays: string[]
): Promise<string[]> {
  const results = await Promise.allSettled([
    fetchSavedRelayLists(pubkey),
    fetchPublishedRelayLists(nostr, pubkey, relays),
  ]);
  return parseMessageRelays(
    results.flatMap((result) =>
      result.status === "fulfilled" ? result.value : []
    )
  );
}

/**
 * Finds the relays where `pubkey` reads private messages. Never rejects:
 * resolves with an empty list when the user has no list or it can't be found.
 */
export async function getMessageRelays(
  nostr: NostrManager,
  pubkey: string,
  relays: string[]
): Promise<string[]> {
  const cached = lookups.get(pubkey);
  if (cached && cached.expiresAt > Date.now()) return cached.relays;

  const lookup = lookUpMessageRelays(nostr, pubkey, relays).catch(() => []);
  lookups.set(pubkey, { expiresAt: Date.now() + CACHE_MS, relays: lookup });
  const found = await lookup;
  // Look again next time instead of remembering a failed lookup.
  if (found.length === 0) lookups.delete(pubkey);
  return found;
}
