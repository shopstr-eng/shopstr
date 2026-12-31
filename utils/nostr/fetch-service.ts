import { dedupeProductEvents, getProductEventKey } from "./product-events";
import { type Filter, verifyEvent } from "nostr-tools";
import {
  NostrEvent,
  NostrMessageEvent,
  ShopProfile,
  Community,
} from "@/utils/types/types";
import {
  Mint as CashuMint,
  Wallet as CashuWallet,
  Proof,
} from "@cashu/cashu-ts";
import { ChatsMap } from "@/utils/context/context";
import {
  getLocalStorageData,
  getLatestLocalContactListEvent,
  deleteEvent,
  verifyNip05Identifier,
  publishWalletEvent,
} from "@/utils/nostr/nostr-helper-functions";
import {
  fetchCachedProfileEvents,
  type ProfileCacheRead,
} from "@/utils/nostr/profile-cache";
import { isHexPubkey } from "@/utils/nostr/pubkey";
import {
  pickPreferredReplaceableEvent,
  selectPreferredReplaceableEvent,
} from "@/utils/nostr/replaceable-events";
import {
  ProductData,
  parseTags,
} from "@/utils/parsers/product-parser-functions";
import { productSatisfiesSearchFilter } from "@/utils/parsers/product-filter-helpers";
import { parseCommunityEvent } from "../parsers/community-parser-functions";
import {
  getCountedRatings,
  getReviewScore,
} from "@/utils/parsers/review-parser-functions";
import { hashToCurve } from "@cashu/cashu-ts";
import { NostrManager } from "@/utils/nostr/nostr-manager";
import { NostrSigner } from "@/utils/nostr/signers/nostr-signer";
import { unwrapGiftWrap } from "@/utils/nostr/unwrap-gift-wrap";
import { RETURN_REQUEST_SUBJECT } from "@/utils/messages/order-message-utils";
import {
  cacheEventsToDatabase,
  cacheEventToDatabase,
} from "@/utils/db/db-client";
import { mapWithConcurrency } from "@/utils/concurrency";
import {
  buildProductAddress,
  extractProductDeletionTargets,
  isProductTombstoned,
  type ProductTombstone,
} from "@/utils/db/product-deletions";
import {
  applyWalletConfigContent,
  generateCashuWalletKeypair,
  resolveWalletKeypair,
  type WalletConfigState,
} from "@/utils/cashu/wallet-config";
import {
  BUYER_P2PK_ESCROW_EVENT_KIND,
  BuyerP2pkEscrowRecord,
  isBuyerP2pkEscrowRecord,
  restoreEncryptedEscrowRecordLocally,
} from "@/utils/cashu/p2pk-escrow-records";
import {
  buildMessagesListProof,
  buildSignedHttpRequestProofTemplate,
  SIGNED_EVENT_HEADER,
} from "@/utils/nostr/request-auth";
import {
  fetchNip58ProfileBadges,
  Nip58ProfileBadgesResult,
} from "@/utils/nostr/badges";
import type { Nip58ProfileBadge } from "@/utils/types/types";

interface NipProfile {
  pubkey: string;
  created_at: number;
  content: { nip05?: string; [key: string]: any };
  nip05Verified: boolean;
  badges?: Nip58ProfileBadge[];
}

type SearchFilter = Filter & { search: string };

const PRODUCT_SEARCH_LIMIT = 100;
export const NIP50_SEARCH_TIMEOUT_MS = 10_000;
const NIP11_RELAY_INFO_TIMEOUT_MS = 3_000;
const NIP11_RELAY_INFO_CACHE_TTL_MS = 5 * 60_000;
const COMMUNITY_POST_BATCH_SIZE = 50;
const COMMUNITY_POST_BATCH_CONCURRENCY = 4;
const COMMUNITY_RETRACTION_TIMEOUT_MS = 5_000;
export const NIP58_BADGE_HYDRATION_RETRY_MS = 5_000;

export interface Nip58BadgeHydrationOutcome {
  retryAt: number | null;
}

interface Nip58BadgeHydrationState {
  relayKey: string;
  inFlight?: Promise<Map<string, Nip58ProfileBadgesResult>>;
}

let nip58BadgeHydrationStates = new WeakMap<
  object,
  Map<string, Nip58BadgeHydrationState>
>();
let nip58BadgeHydrationEpoch = 0;
export const DEFAULT_NIP50_SEARCH_RELAYS = [
  "wss://relay.ditto.pub",
  "wss://relay.plebeian.market",
  "wss://relay.gulugulu.moe",
];

interface Nip50RelaySupportCacheEntry {
  expiresAt: number;
  supportPromise: Promise<boolean>;
}

const nip50RelaySupportCache = new Map<string, Nip50RelaySupportCacheEntry>();
let relayInfoFetchImpl: typeof globalThis.fetch | undefined;

function normalizeRelayUrl(relay: string): string {
  const trimmedRelay = relay.trim();
  if (!trimmedRelay) return "";

  const relayWithProtocol = /^wss?:\/\//i.test(trimmedRelay)
    ? trimmedRelay
    : `wss://${trimmedRelay}`;

  return relayWithProtocol.replace(/\/+$/, "");
}

function getUniqueRelayUrls(relays: string[]): string[] {
  const relayMap = new Map<string, string>();

  for (const relay of relays) {
    const normalizedRelay = normalizeRelayUrl(relay);
    if (!normalizedRelay) continue;
    relayMap.set(normalizedRelay.toLowerCase(), normalizedRelay);
  }

  return Array.from(relayMap.values());
}

function getNip58RelayKey(relays: string[]): string {
  return getUniqueRelayUrls(relays)
    .map((relay) => relay.toLowerCase())
    .sort()
    .join(",");
}

function getNip58ManagerStates(
  nostr: object
): Map<string, Nip58BadgeHydrationState> {
  const existingStates = nip58BadgeHydrationStates.get(nostr);
  if (existingStates) return existingStates;

  const states = new Map<string, Nip58BadgeHydrationState>();
  nip58BadgeHydrationStates.set(nostr, states);
  return states;
}

function earlierRetryAt(
  current: number | null,
  candidate: number | null
): number | null {
  if (candidate === null) return current;
  return current === null ? candidate : Math.min(current, candidate);
}

export function clearNip58ProfileBadgeHydrationCache(): void {
  nip58BadgeHydrationStates = new WeakMap();
  nip58BadgeHydrationEpoch += 1;
}

export async function hydrateNip58ProfileBadges(
  nostr: NostrManager,
  relays: string[],
  pubkeys: string[],
  editProfileContext: (
    profileMap: Map<string, NipProfile | null>,
    isLoading: boolean
  ) => void,
  existingProfileMap: Map<string, any> = new Map()
): Promise<Nip58BadgeHydrationOutcome> {
  const uniquePubkeys = Array.from(new Set(pubkeys.filter(isHexPubkey)));
  if (!uniquePubkeys.length) return { retryAt: null };

  const relayKey = getNip58RelayKey(relays);
  const hydrationEpoch = nip58BadgeHydrationEpoch;
  const managerStates = getNip58ManagerStates(nostr);
  const pendingHydrations = new Set<
    Promise<Map<string, Nip58ProfileBadgesResult>>
  >();
  const statesToHydrate = new Map<string, Nip58BadgeHydrationState>();
  let retryAt: number | null = null;
  const isCurrentState = (pubkey: string, state: Nip58BadgeHydrationState) =>
    hydrationEpoch === nip58BadgeHydrationEpoch &&
    managerStates.get(pubkey) === state;

  for (const pubkey of uniquePubkeys) {
    const existingState = managerStates.get(pubkey);
    if (existingState?.relayKey === relayKey && existingState.inFlight) {
      pendingHydrations.add(existingState.inFlight);
      continue;
    }

    const state: Nip58BadgeHydrationState = { relayKey };
    managerStates.set(pubkey, state);
    statesToHydrate.set(pubkey, state);
  }

  if (statesToHydrate.size) {
    let hydrationPromise: Promise<Map<string, Nip58ProfileBadgesResult>>;
    hydrationPromise = (async () => {
      const badgeResults = await fetchNip58ProfileBadges(
        nostr,
        relays,
        Array.from(statesToHydrate.keys())
      );
      const currentResults = new Map<string, Nip58ProfileBadgesResult>();

      for (const [pubkey, state] of statesToHydrate) {
        if (!isCurrentState(pubkey, state)) continue;
        const badgeResult = badgeResults.get(pubkey);
        if (badgeResult) currentResults.set(pubkey, badgeResult);
      }
      return currentResults;
    })().finally(() => {
      for (const [pubkey, state] of statesToHydrate) {
        if (!isCurrentState(pubkey, state)) continue;
        if (state.inFlight !== hydrationPromise) continue;
        managerStates.delete(pubkey);
      }
    });

    for (const state of statesToHydrate.values()) {
      state.inFlight = hydrationPromise;
    }
    pendingHydrations.add(hydrationPromise);
  }

  const badgeResultMaps = await Promise.all(pendingHydrations);
  const badgeResults = new Map<string, Nip58ProfileBadgesResult>();
  for (const resultMap of badgeResultMaps) {
    for (const [pubkey, result] of resultMap) {
      if (uniquePubkeys.includes(pubkey)) badgeResults.set(pubkey, result);
    }
  }

  const profileUpdates = new Map<string, NipProfile | null>();
  for (const pubkey of uniquePubkeys) {
    const badgeResult = badgeResults.get(pubkey);
    if (!badgeResult?.complete) {
      if (badgeResult?.retryable !== false) {
        retryAt = earlierRetryAt(
          retryAt,
          Date.now() + NIP58_BADGE_HYDRATION_RETRY_MS
        );
      }
      continue;
    }

    const existingProfile = existingProfileMap.get(pubkey);
    const profile: NipProfile = existingProfile || {
      pubkey,
      created_at: 0,
      content: {},
      nip05Verified: false,
    };
    profileUpdates.set(pubkey, {
      ...profile,
      badges: badgeResult.badges,
    });
  }

  if (profileUpdates.size) {
    editProfileContext(profileUpdates, false);
  }
  return { retryAt };
}

function buildRelayInformationUrl(relay: string): string | null {
  try {
    const url = new URL(relay);

    if (url.protocol === "wss:") {
      url.protocol = "https:";
    } else if (url.protocol === "ws:") {
      url.protocol = "http:";
    } else if (url.protocol !== "https:" && url.protocol !== "http:") {
      return null;
    }

    return url.toString();
  } catch {
    return null;
  }
}

function relayInfoAdvertisesNip50(relayInfo: unknown): boolean {
  if (!relayInfo || typeof relayInfo !== "object") return false;

  const supportedNips = (relayInfo as { supported_nips?: unknown })
    .supported_nips;

  return (
    Array.isArray(supportedNips) &&
    supportedNips.some((nip) => nip === 50 || nip === "50")
  );
}

async function fetchRelayAdvertisesNip50(relay: string): Promise<boolean> {
  const fetchImpl = globalThis.fetch;
  if (typeof fetchImpl !== "function") return false;

  if (relayInfoFetchImpl !== fetchImpl) {
    nip50RelaySupportCache.clear();
    relayInfoFetchImpl = fetchImpl;
  }

  const relayCacheKey = relay.toLowerCase();
  const cachedSupport = nip50RelaySupportCache.get(relayCacheKey);
  if (cachedSupport && cachedSupport.expiresAt > Date.now()) {
    return cachedSupport.supportPromise;
  }
  if (cachedSupport) nip50RelaySupportCache.delete(relayCacheKey);

  const relayInformationUrl = buildRelayInformationUrl(relay);
  if (!relayInformationUrl) return false;

  const cacheEntry: Nip50RelaySupportCacheEntry = {
    expiresAt: Date.now() + NIP11_RELAY_INFO_CACHE_TTL_MS,
    supportPromise: Promise.resolve(false),
  };

  cacheEntry.supportPromise = (async () => {
    const controller = new AbortController();
    const timeoutId = setTimeout(
      () => controller.abort(),
      NIP11_RELAY_INFO_TIMEOUT_MS
    );

    try {
      const response = await fetchImpl(relayInformationUrl, {
        headers: { Accept: "application/nostr+json" },
        signal: controller.signal,
      });

      if (!response.ok) throw new Error("Relay information request failed");

      return relayInfoAdvertisesNip50(await response.json());
    } catch {
      if (nip50RelaySupportCache.get(relayCacheKey) === cacheEntry) {
        nip50RelaySupportCache.delete(relayCacheKey);
      }
      return false;
    } finally {
      clearTimeout(timeoutId);
    }
  })();

  nip50RelaySupportCache.set(relayCacheKey, cacheEntry);
  return cacheEntry.supportPromise;
}

async function getSelectedNip50SearchRelays(
  relays: string[]
): Promise<string[]> {
  const knownSearchRelaySet = new Set(
    DEFAULT_NIP50_SEARCH_RELAYS.map((relay) => relay.toLowerCase())
  );
  const selectedSearchRelays = (
    await Promise.all(
      getUniqueRelayUrls(relays).map(async (relay) => {
        if (knownSearchRelaySet.has(relay.toLowerCase())) return relay;
        return (await fetchRelayAdvertisesNip50(relay)) ? relay : null;
      })
    )
  ).filter((relay): relay is string => !!relay);

  return selectedSearchRelays;
}

export { dedupeProductEvents, getProductEventKey } from "./product-events";

export function buildNip50ProductSearchFilters(
  searchQuery: string,
  options: { authors?: string[]; limit?: number } = {}
): SearchFilter[] {
  const search = searchQuery.trim().replace(/\s+/g, " ");
  if (!search) return [];

  const limit = options.limit ?? PRODUCT_SEARCH_LIMIT;
  const baseFilter = {
    search,
    limit,
    ...(options.authors?.length ? { authors: options.authors } : {}),
  };

  return [
    {
      ...baseFilter,
      kinds: [30402],
    },
  ];
}

function eventMatchesProductSearch(
  event: NostrEvent,
  searchQuery: string
): boolean {
  if (event.kind === 30402) {
    const parsedProduct = parseTags(event);
    return (
      !!parsedProduct &&
      productSatisfiesSearchFilter(parsedProduct, searchQuery)
    );
  }

  return false;
}

export async function fetchNip50ProductSearch(
  nostr: NostrManager,
  relays: string[],
  searchQuery: string,
  options: { authors?: string[]; limit?: number } = {}
): Promise<{
  productEvents: NostrEvent[];
}> {
  const filters = buildNip50ProductSearchFilters(searchQuery, options);
  if (!filters.length) {
    return { productEvents: [] };
  }

  const fetchSearchEvents = async (targetRelays: string[]) => {
    if (targetRelays.length === 0) return Promise.resolve([]);

    const relayResults = await Promise.all(
      targetRelays.map((relay) =>
        nostr
          .fetch(filters, {}, [relay], NIP50_SEARCH_TIMEOUT_MS)
          .catch((error) => {
            console.warn(
              `Failed to search products with NIP-50 relay ${relay}:`,
              error
            );
            return [];
          })
      )
    );

    return relayResults.flat();
  };

  const curatedSearchEventsByRelay = new Map(
    DEFAULT_NIP50_SEARCH_RELAYS.map((relay) => [
      relay.toLowerCase(),
      fetchSearchEvents([relay]),
    ])
  );
  const selectedSearchRelays = await getSelectedNip50SearchRelays(relays);
  const selectedSearchRelaySet = new Set(
    selectedSearchRelays.map((relay) => relay.toLowerCase())
  );
  const selectedSearchEventsPromise = Promise.all(
    selectedSearchRelays.map(
      (relay) =>
        curatedSearchEventsByRelay.get(relay.toLowerCase()) ??
        fetchSearchEvents([relay])
    )
  ).then((relayResults) => relayResults.flat());
  const fallbackSearchEventsPromise = Promise.all(
    DEFAULT_NIP50_SEARCH_RELAYS.filter(
      (relay) => !selectedSearchRelaySet.has(relay.toLowerCase())
    ).map((relay) => curatedSearchEventsByRelay.get(relay.toLowerCase())!)
  ).then((relayResults) => relayResults.flat());

  const filterSearchProductEvents = (events: NostrEvent[]) =>
    events.filter(
      (event) => event.id && event.sig && event.pubkey && event.kind === 30402
    );

  const [selectedSearchEvents, fallbackSearchEvents] = await Promise.all([
    selectedSearchEventsPromise,
    fallbackSearchEventsPromise,
  ]);
  const searchProductEvents = filterSearchProductEvents([
    ...selectedSearchEvents,
    ...fallbackSearchEvents,
  ]);
  const dedupedSearchProductEvents = dedupeProductEvents(
    searchProductEvents
  ).filter((event) => eventMatchesProductSearch(event, searchQuery));

  const cacheableProductEvents = dedupedSearchProductEvents.filter(
    (event) => event.kind === 30402
  );

  if (cacheableProductEvents.length > 0) {
    try {
      await cacheEventsToDatabase(cacheableProductEvents);
    } catch (error) {
      console.error("Failed to cache NIP-50 product search events:", error);
    }
  }

  return {
    productEvents: dedupedSearchProductEvents,
  };
}

export function getUniqueProofs(proofs: Proof[]): Proof[] {
  const seenSecrets = new Set<string>();
  return proofs.filter((proof) => {
    if (!seenSecrets.has(proof.secret)) {
      seenSecrets.add(proof.secret);
      return true;
    }
    return false;
  });
}

export function isHexString(value: string): boolean {
  return /^[0-9a-fA-F]{64}$/.test(value);
}

function parseJsonSafely<T>(input: unknown): T | null {
  if (typeof input !== "string") {
    return null;
  }

  const trimmed = input.trim();
  if (!trimmed) {
    return null;
  }

  try {
    return JSON.parse(trimmed) as T;
  } catch {
    return null;
  }
}

export const fetchAllPosts = async (
  nostr: NostrManager,
  relays: string[],
  editProductContext: (productEvents: NostrEvent[], isLoading: boolean) => void
): Promise<{
  productEvents: NostrEvent[];
  profileSetFromProducts: Set<string>;
}> => {
  return new Promise(async function (resolve, reject) {
    try {
      const BATCH_SIZE = 500;
      const profileSetFromProducts: Set<string> = new Set();
      const dbProductsMap = new Map<string, NostrEvent>();

      const getEventKey = (event: NostrEvent): string => {
        return getProductEventKey(event);
      };
      const isValidProductRelayEvent = (
        event: NostrEvent | null | undefined
      ): event is NostrEvent =>
        !!event?.id &&
        !!event.sig &&
        !!event.pubkey &&
        (event.kind === 30402 || event.kind === 1);

      // Cascading DB fetch: load batches one at a time, displaying each as it arrives
      let offset = 0;
      let keepFetching = true;
      while (keepFetching) {
        try {
          const response = await fetch(
            `/api/db/fetch-products?limit=${BATCH_SIZE}&offset=${offset}`
          );
          if (!response.ok) break;
          const batch: NostrEvent[] = await response.json();
          if (!batch.length) break;

          for (const event of batch) {
            if (event && event.id) {
              const key = getEventKey(event);
              const existing = dbProductsMap.get(key);
              dbProductsMap.set(
                key,
                existing
                  ? selectPreferredReplaceableEvent(event, existing)
                  : event
              );
              if (event.pubkey) profileSetFromProducts.add(event.pubkey);
            }
          }

          editProductContext(Array.from(dbProductsMap.values()), true);

          if (batch.length < BATCH_SIZE) break;
          offset += BATCH_SIZE;
        } catch (error) {
          console.error("Failed to fetch products batch from database:", error);
          break;
        }
      }

      const filter: Filter = {
        kinds: [30402],
      };

      const zapsnagFilter: Filter = {
        kinds: [1],
        "#t": ["shopstr-zapsnag", "zapsnag"],
      };

      const deletionFilter: Filter = {
        kinds: [5],
        "#k": ["30402"],
      };

      const allFetchedEvents = await nostr.fetch(
        [filter, zapsnagFilter, deletionFilter],
        {},
        relays
      );
      const fetchedDeletions = allFetchedEvents.filter(
        (event): event is NostrEvent => event?.kind === 5
      );
      const tombstones: ProductTombstone[] = fetchedDeletions.flatMap(
        (deletion) => {
          const { eventIds, dTags } = extractProductDeletionTargets(deletion);
          return [
            ...eventIds.map((target) => ({
              pubkey: deletion.pubkey,
              targetType: "event" as const,
              target,
              deletedAt: deletion.created_at,
            })),
            ...dTags.map((dTag) => ({
              pubkey: deletion.pubkey,
              targetType: "address" as const,
              target: buildProductAddress(deletion.pubkey, dTag),
              deletedAt: deletion.created_at,
            })),
          ];
        }
      );
      // Listings the author deleted must not come back from relays that
      // still hold them.
      const fetchedEvents = allFetchedEvents.filter(
        (event) =>
          event?.kind !== 5 &&
          !(event?.kind === 30402 && isProductTombstoned(event, tombstones))
      );
      if (!fetchedEvents.length) {
        console.error("No products found with filter: ", filter);
      }

      if (fetchedDeletions.length > 0) {
        cacheEventsToDatabase(fetchedDeletions).catch((error) =>
          console.error("Failed to cache deletions to database:", error)
        );
      }

      // Cache valid product events to database
      const validProductEvents = fetchedEvents.filter(
        (event): event is NostrEvent =>
          isValidProductRelayEvent(event) && event.kind === 30402
      );
      if (validProductEvents.length > 0) {
        cacheEventsToDatabase(validProductEvents).catch((error) =>
          console.error("Failed to cache products to database:", error)
        );
      }

      // Merge relay events on top of the accumulated DB products
      for (const event of fetchedEvents) {
        if (!isValidProductRelayEvent(event)) continue;
        const key = getEventKey(event);
        const existing = dbProductsMap.get(key);
        dbProductsMap.set(
          key,
          existing ? selectPreferredReplaceableEvent(event, existing) : event
        );
        profileSetFromProducts.add(event.pubkey);
      }

      const mergedProductArray = Array.from(dbProductsMap.values());

      editProductContext(mergedProductArray, false);

      resolve({
        productEvents: mergedProductArray,
        profileSetFromProducts,
      });
    } catch (error) {
      reject(error);
    }
  });
};

export function getReportTargetIdentifiers(event: NostrEvent): {
  referencedPubkeys: string[];
  referencedEventIds: string[];
} {
  const referencedPubkeys = event.tags
    .filter((tag: string[]) => tag[0] === "p" && tag[1])
    .map((tag: string[]) => tag[1]!);
  const referencedEventIds = event.tags
    .filter((tag: string[]) => tag[0] === "e" && tag[1])
    .map((tag: string[]) => tag[1]!);

  return { referencedPubkeys, referencedEventIds };
}

// Matches MAX_TARGETS_PER_PARAM in pages/api/db/fetch-reports.ts.
const REPORT_QUERY_TARGET_LIMIT = 100;
const REPORT_QUERY_CONCURRENCY = 4;

export const fetchReports = async (
  nostr: NostrManager,
  relays: string[],
  products: NostrEvent[],
  editReportsContext: (reportEvents: NostrEvent[], isLoading: boolean) => void,
  additionalProfilePubkeys: string[] = []
): Promise<{
  reportEvents: NostrEvent[];
}> => {
  return new Promise(async function (resolve, reject) {
    try {
      const productIds = new Set(products.map((product) => product.id));
      const sellerPubkeys = new Set(
        [
          ...products.map((product) => product.pubkey),
          ...additionalProfilePubkeys,
        ].filter(Boolean)
      );

      const reportEventsMap = new Map<string, NostrEvent>();

      const isRelevantReportEvent = (event: NostrEvent): boolean => {
        const { referencedPubkeys, referencedEventIds } =
          getReportTargetIdentifiers(event);

        return (
          referencedEventIds.some((eventId) => productIds.has(eventId)) ||
          referencedPubkeys.some((pubkey) => sellerPubkeys.has(pubkey))
        );
      };

      const upsertReportEvent = (event: NostrEvent) => {
        if (!isRelevantReportEvent(event)) return;

        const existing = reportEventsMap.get(event.id);
        if (!existing || event.created_at >= existing.created_at) {
          reportEventsMap.set(event.id, event);
        }
      };

      try {
        // /api/db/fetch-reports rejects more than 100 values per param, so a
        // marketplace past 100 listings or sellers is queried in batches.
        const pubkeyList = Array.from(sellerPubkeys);
        const productIdList = Array.from(productIds);
        const batchCount = Math.ceil(
          Math.max(pubkeyList.length, productIdList.length) /
            REPORT_QUERY_TARGET_LIMIT
        );
        const queries = Array.from({ length: batchCount }, (_, batch) => {
          const params = new URLSearchParams();
          const from = batch * REPORT_QUERY_TARGET_LIMIT;
          const to = from + REPORT_QUERY_TARGET_LIMIT;
          pubkeyList.slice(from, to).forEach((p) => params.append("p", p));
          productIdList.slice(from, to).forEach((e) => params.append("e", e));
          return params;
        });
        // Each batch handles its own failure so one bad request does not
        // discard the reports the other batches returned.
        const batches = await mapWithConcurrency(
          queries,
          REPORT_QUERY_CONCURRENCY,
          async (params): Promise<NostrEvent[]> => {
            try {
              const response = await fetch(
                `/api/db/fetch-reports?${params.toString()}`
              );
              if (!response.ok) return [];
              return await response.json();
            } catch (error) {
              console.error("Failed to fetch reports from database: ", error);
              return [];
            }
          }
        );
        batches.flat().forEach(upsertReportEvent);

        if (reportEventsMap.size > 0) {
          editReportsContext(
            Array.from(reportEventsMap.values()).sort(
              (a, b) => b.created_at - a.created_at
            ),
            false
          );
        }
      } catch (error) {
        console.error("Failed to fetch reports from database: ", error);
      }

      const reportFilters: Filter[] = [];
      if (sellerPubkeys.size > 0) {
        reportFilters.push({
          kinds: [1984],
          "#p": Array.from(sellerPubkeys),
        });
      }
      if (productIds.size > 0) {
        reportFilters.push({
          kinds: [1984],
          "#e": Array.from(productIds),
        });
      }

      if (reportFilters.length === 0) {
        editReportsContext([], false);
        resolve({ reportEvents: [] });
        return;
      }

      const fetchedEvents = await nostr.fetch(reportFilters, {}, relays);
      fetchedEvents.forEach(upsertReportEvent);

      const reportEvents = Array.from(reportEventsMap.values()).sort(
        (a, b) => b.created_at - a.created_at
      );
      editReportsContext(reportEvents, false);

      const validReports = fetchedEvents.filter(
        (event) => event.id && event.sig && event.pubkey && event.kind === 1984
      );
      if (validReports.length > 0) {
        cacheEventsToDatabase(validReports).catch((error) =>
          console.error("Failed to cache reports to database:", error)
        );
      }

      resolve({ reportEvents });
    } catch (error) {
      reject(error);
    }
  });
};
export const fetchCart = async (
  nostr: NostrManager,
  signer: NostrSigner | undefined,
  relays: string[],
  editCartContext: (cartAddresses: string[][], isLoading: boolean) => void,
  products: NostrEvent[]
): Promise<{
  cartList: ProductData[];
}> => {
  return new Promise(async function (resolve, reject) {
    try {
      if (!signer) {
        resolve({
          cartList: [],
        });
        return;
      }
      const userPubkey = await signer.getPubKey();

      const filter: Filter = {
        kinds: [30405],
        authors: [userPubkey],
      };

      const cartArrayFromRelay: ProductData[] = [];
      let cartAddressesArray: string[][] = [];

      const fetchedEvents: Array<NostrEvent> = await nostr.fetch(
        [filter],
        {},
        relays
      );

      for (const event of fetchedEvents) {
        try {
          const eventContent = await signer.decrypt(userPubkey, event.content);
          if (eventContent) {
            const addressArray = JSON.parse(eventContent);
            cartAddressesArray = addressArray;
            for (const addressElement of addressArray) {
              const address = addressElement[1];
              const [kind, _, dTag] = address;
              if (kind === "30402") {
                const foundEvent = products.find((event) =>
                  event.tags.some((tag) => tag[0] === "d" && tag[1] === dTag)
                );
                if (foundEvent) {
                  cartArrayFromRelay.push(parseTags(foundEvent) as ProductData);
                }
              }
            }
          }
        } catch (error) {
          console.error("Failed to parse cart: ", error);
        }
      }

      const uniqueProducts = new Map<
        string,
        ProductData & { selectedQuantity: number }
      >();
      for (const product of cartArrayFromRelay) {
        if (uniqueProducts.has(product.id)) {
          // If product exists, increment quantity
          const existing = uniqueProducts.get(product.id)!;
          existing.selectedQuantity += 1;
        } else {
          // If new product, add it with quantity 1
          uniqueProducts.set(product.id, {
            ...product,
            selectedQuantity: 1,
          });
        }
      }
      const updatedCartList = Array.from(uniqueProducts.values());
      editCartContext(cartAddressesArray, false);
      resolve({
        cartList: updatedCartList,
      });
    } catch (error) {
      reject(error);
    }
  });
};

export const fetchShopProfile = async (
  nostr: NostrManager,
  relays: string[],
  pubkeyShopProfileToFetch: string[],
  editShopContext: (
    shopEvents: Map<string, ShopProfile>,
    isLoading: boolean
  ) => void,
  profileCacheRead?: ProfileCacheRead
): Promise<{
  shopProfileMap: Map<string, ShopProfile>;
}> => {
  return new Promise(async function (resolve, reject) {
    try {
      const shopEvents: NostrEvent[] = [];

      const shopProfile: Map<string, ShopProfile | any> = new Map(
        pubkeyShopProfileToFetch.map((pubkey) => [pubkey, null])
      );

      if (pubkeyShopProfileToFetch.length === 0) {
        editShopContext(new Map(), false);
        resolve({ shopProfileMap: new Map() });
        return;
      }

      // First load from database
      try {
        const requested = new Set(pubkeyShopProfileToFetch);
        const profilesFromDb = await fetchCachedProfileEvents(
          30019,
          profileCacheRead
        );
        const shopProfilesFromDb = profilesFromDb.filter(
          (event) => event.kind === 30019 && requested.has(event.pubkey)
        );

        if (shopProfilesFromDb.length > 0) {
          shopProfilesFromDb.sort(
            (a: NostrEvent, b: NostrEvent) => b.created_at - a.created_at
          );
          const latestEventsMap: Map<string, NostrEvent> = new Map();
          shopProfilesFromDb.forEach((event: NostrEvent) => {
            if (!latestEventsMap.has(event.pubkey)) {
              latestEventsMap.set(event.pubkey, event);
            }
          });

          latestEventsMap.forEach((event, pubkey) => {
            try {
              const shopProfileSetting = {
                pubkey: event.pubkey,
                content: JSON.parse(event.content),
                created_at: event.created_at,
                event: event,
              };
              shopProfile.set(pubkey, shopProfileSetting);
            } catch (error) {
              console.error(
                `Failed to parse shop profile from DB for pubkey: ${pubkey}`,
                error
              );
            }
          });

          if (shopProfile.size > 0) {
            editShopContext(shopProfile, false);
          }
        }
      } catch (error) {
        console.error("Failed to fetch shop profiles from database: ", error);
      }

      const shopFilter: Filter = {
        kinds: [30019],
        authors: pubkeyShopProfileToFetch,
      };

      shopEvents.push(...(await nostr.fetch([shopFilter], {}, relays)));

      if (shopEvents.length > 0) {
        shopEvents.sort((a, b) => b.created_at - a.created_at);

        const latestEventsMap: Map<string, NostrEvent> = new Map();
        shopEvents.forEach((event) => {
          if (!latestEventsMap.has(event.pubkey)) {
            latestEventsMap.set(event.pubkey, event);
          }
        });

        latestEventsMap.forEach((event, pubkey) => {
          try {
            const shopProfileSetting = {
              pubkey: event.pubkey,
              content: JSON.parse(event.content),
              created_at: event.created_at,
              event: event,
            };
            shopProfile.set(pubkey, shopProfileSetting);
          } catch (error) {
            console.error(
              `Failed to parse shop profile for pubkey: ${pubkey}`,
              error
            );
          }
        });

        editShopContext(shopProfile, false);

        // Cache shop profiles to database via API
        const validShopEvents = shopEvents.filter(
          (e) => e.id && e.sig && e.pubkey && e.kind === 30019
        );
        if (validShopEvents.length > 0) {
          cacheEventsToDatabase(validShopEvents).catch((error) =>
            console.error("Failed to cache shop profiles to database:", error)
          );
        }

        resolve({ shopProfileMap: shopProfile });
      } else {
        editShopContext(shopProfile, false);
        resolve({ shopProfileMap: shopProfile });
      }
    } catch (error) {
      reject(error);
    }
  });
};

export async function verifyProfilesNip05(
  profileMap: Map<string, NipProfile | null>,
  concurrency = 8
): Promise<void> {
  const profiles = Array.from(profileMap.values()).filter(
    (profile): profile is NipProfile =>
      profile !== null && !!profile?.content?.nip05
  );

  for (let i = 0; i < profiles.length; i += concurrency) {
    await Promise.all(
      profiles.slice(i, i + concurrency).map(async (profile) => {
        const nip05 = profile.content.nip05!;
        const pubkey: string = profile.pubkey;
        const host = nip05.includes("@") ? nip05.split("@")[1] : undefined;
        try {
          profile.nip05Verified = await verifyNip05Identifier(nip05, pubkey);
        } catch (error) {
          profile.nip05Verified = false;
          console.error("Failed to verify NIP-05 identifier", {
            host,
            pubkey,
            nip05,
            error,
          });
        }
      })
    );
  }
}

export const fetchProfile = async (
  nostr: NostrManager,
  relays: string[],
  pubkeyProfilesToFetch: string[],
  editProfileContext: (
    profileMap: Map<string, NipProfile | null>,
    isLoading: boolean
  ) => void,
  existingProfileMap: Map<string, any> = new Map(),
  profileCacheRead?: ProfileCacheRead
): Promise<{
  profileMap: Map<string, NipProfile | null>;
  badgeHydration: Promise<Nip58BadgeHydrationOutcome>;
}> => {
  return new Promise(async function (resolve, reject) {
    try {
      if (!pubkeyProfilesToFetch.length) {
        const preservedProfileMap = new Map(existingProfileMap);
        editProfileContext(preservedProfileMap, false);
        resolve({
          profileMap: preservedProfileMap,
          badgeHydration: Promise.resolve({ retryAt: null }),
        });
        return;
      }

      const mergedProfileMap = new Map(existingProfileMap);
      const updateProfileIfNewer = (profile: any) => {
        if (!profile?.pubkey) return;

        const existingProfile = mergedProfileMap.get(profile.pubkey);
        if (
          !existingProfile ||
          (profile.created_at ?? 0) >= (existingProfile.created_at ?? 0)
        ) {
          const nextProfile =
            profile.badges === undefined && existingProfile?.badges
              ? { ...profile, badges: existingProfile.badges }
              : profile;
          mergedProfileMap.set(profile.pubkey, nextProfile);
        }
      };

      const dbProfileMap = new Map<string, NipProfile>();
      try {
        const requested = new Set(pubkeyProfilesToFetch);
        const profilesFromDb = await fetchCachedProfileEvents(
          0,
          profileCacheRead
        );
        const latestDbEvents = new Map<string, NostrEvent>();

        for (const event of profilesFromDb) {
          if (event.kind === 0 && requested.has(event.pubkey)) {
            const existing = latestDbEvents.get(event.pubkey);
            if (!existing || event.created_at > existing.created_at) {
              latestDbEvents.set(event.pubkey, event);
            }
          }
        }

        for (const [pubkey, event] of latestDbEvents.entries()) {
          const content = parseJsonSafely<Record<string, any>>(event.content);
          if (!content) {
            console.warn(`Skipping invalid profile JSON from DB: ${pubkey}`);
            continue;
          }

          const profile: NipProfile = {
            pubkey: event.pubkey,
            created_at: event.created_at,
            content,
            nip05Verified: false,
          };
          dbProfileMap.set(pubkey, profile);
          updateProfileIfNewer(profile);
        }

        if (dbProfileMap.size > 0) {
          editProfileContext(new Map(mergedProfileMap), false);
          await verifyProfilesNip05(dbProfileMap);
          editProfileContext(new Map(mergedProfileMap), false);
        }
      } catch (error) {
        console.error("Failed to fetch profiles from database: ", error);
      }

      const subParams: { kinds: number[]; authors?: string[] } = {
        kinds: [0],
        authors: Array.from(pubkeyProfilesToFetch),
      };

      const profileMap: Map<string, NipProfile | null> = new Map(
        Array.from(pubkeyProfilesToFetch).map((pubkey) => [
          pubkey,
          mergedProfileMap.get(pubkey) || dbProfileMap.get(pubkey) || null,
        ])
      );
      const updatedProfiles = new Map<string, NipProfile | null>();

      const fetchedEvents = await nostr.fetch([subParams], {}, relays);

      for (const event of fetchedEvents) {
        if (event.kind !== 0) continue;
        const existing = profileMap.get(event.pubkey);
        if (
          existing === null ||
          !existing ||
          event.created_at > existing.created_at
        ) {
          const content = parseJsonSafely<Record<string, any>>(event.content);
          if (!content) {
            console.warn(
              `Skipping invalid profile JSON for pubkey: ${event.pubkey}`
            );
            continue;
          }

          const profile: NipProfile = {
            pubkey: event.pubkey,
            created_at: event.created_at,
            content,
            nip05Verified: false,
          };
          profileMap.set(event.pubkey, profile);
          updatedProfiles.set(event.pubkey, profile);
          updateProfileIfNewer(profile);
        }
      }

      await verifyProfilesNip05(updatedProfiles);

      // Cache profiles to database via API (reconstruct from fetched events)
      const validProfileEvents = fetchedEvents.filter(
        (e) => e.id && e.sig && e.pubkey && e.kind === 0
      );
      if (validProfileEvents.length > 0) {
        cacheEventsToDatabase(validProfileEvents).catch((error) =>
          console.error("Failed to cache profiles to database:", error)
        );
      }

      editProfileContext(new Map(mergedProfileMap), false);
      const badgeHydration = hydrateNip58ProfileBadges(
        nostr,
        relays,
        pubkeyProfilesToFetch,
        editProfileContext,
        mergedProfileMap
      ).catch((error) => {
        console.error("Failed to fetch NIP-58 profile badges:", error);
        return {
          retryAt: Date.now() + NIP58_BADGE_HYDRATION_RETRY_MS,
        };
      });
      resolve({ profileMap: mergedProfileMap, badgeHydration });
    } catch (error) {
      reject(error);
    }
  });
};

export const fetchGiftWrappedChatsAndMessages = async (
  nostr: NostrManager,
  signer: NostrSigner | undefined,
  relays: string[],
  editChatContext: (chatsMap: ChatsMap, isLoading: boolean) => void,
  userPubkey?: string
): Promise<{
  profileSetFromChats: Set<string>;
}> => {
  return new Promise(async function (resolve, reject) {
    // if no userPubkey, user is not signed in
    if (!userPubkey) {
      editChatContext(new Map(), false);
      resolve({ profileSetFromChats: new Set() });
      return;
    } else {
      // Load from database first
      const chatMessagesFromCache = new Map<
        string,
        NostrEvent & { is_read: boolean }
      >();

      if (!signer) {
        // The cached-messages endpoint requires a signed proof of pubkey
        // ownership. Without a signer we cannot prove ownership, so skip the
        // cache read entirely instead of issuing a request that is guaranteed
        // to be rejected with 401.
        console.warn(
          "Skipping cached message fetch: no signer available to prove pubkey ownership."
        );
      } else {
        try {
          const signedEvent = await signer.sign(
            buildSignedHttpRequestProofTemplate(
              buildMessagesListProof(userPubkey)
            )
          );
          const response = await fetch(
            `/api/db/fetch-messages?pubkey=${userPubkey}`,
            {
              headers: {
                [SIGNED_EVENT_HEADER]: JSON.stringify(signedEvent),
              },
            }
          );
          if (response.ok) {
            const messagesFromDb: (NostrEvent & { is_read: boolean })[] =
              await response.json();
            for (const event of messagesFromDb) {
              if (
                event?.kind === 1059 &&
                typeof event.id === "string" &&
                !chatMessagesFromCache.has(event.id)
              ) {
                chatMessagesFromCache.set(event.id, event);
              }
            }
          } else {
            console.error(
              `Failed to fetch messages from database: ${response.status} ${response.statusText}`
            );
          }
        } catch (error) {
          console.error("Failed to fetch messages from database: ", error);
        }
      }

      try {
        const chatsMap = new Map();

        const addToChatsMap = (
          pubkeyOfChat: string,
          event: NostrMessageEvent
        ) => {
          // pubkeyOfChat is the person you are chatting with if incoming, or the person you are sending to if outgoing
          if (!chatsMap.has(pubkeyOfChat)) {
            chatsMap.set(pubkeyOfChat, [event]);
          } else {
            chatsMap.get(pubkeyOfChat).push(event);
          }
        };

        let relayFailure: { cause: unknown } | undefined;
        const { events: fetchedEvents, complete } = await nostr
          .fetchWithStatus([{ kinds: [1059], "#p": [userPubkey] }], {}, relays)
          .catch((cause: unknown) => {
            if (chatMessagesFromCache.size === 0) throw cause;
            relayFailure = { cause };
            return { events: [], complete: false };
          });

        const eventsToUnwrap = new Map(
          fetchedEvents.map((event) => [event.id, event])
        );
        if (!complete) {
          const now = Math.floor(Date.now() / 1000);
          for (const [id, event] of chatMessagesFromCache) {
            if (
              eventsToUnwrap.has(id) ||
              !verifyEvent(event) ||
              !event.tags.some(
                ([name, value]) => name === "p" && value === userPubkey
              )
            ) {
              continue;
            }

            const expirationTag = event.tags.find(
              ([name]) => name === "expiration"
            );
            if (expirationTag) {
              const expiration = Number(expirationTag[1]);
              if (!Number.isSafeInteger(expiration) || expiration <= now)
                continue;
            }
            eventsToUnwrap.set(id, event);
          }
        }

        for (const event of eventsToUnwrap.values()) {
          // Anyone can send a gift wrap to this pubkey. Skip anything that
          // does not unwrap cleanly instead of failing the whole inbox.
          const rumor = await unwrapGiftWrap(event, signer!);
          if (!rumor) continue;
          // Rumors are unsigned; sig is blanked below.
          const messageEvent = rumor as NostrEvent;

          const senderPubkey = messageEvent.pubkey;

          const tagsMap: Map<string, string> = new Map(
            messageEvent.tags.map(([k, v]) => [k, v] as [string, string])
          );
          const subject = tagsMap.has("subject")
            ? tagsMap.get("subject")
            : null;
          if (
            subject !== "listing-inquiry" &&
            subject !== "order-payment" &&
            subject !== "order-info" &&
            subject !== "payment-change" &&
            subject !== "order-receipt" &&
            subject !== "shipping-info" &&
            subject !== RETURN_REQUEST_SUBJECT &&
            subject !== "zapsnag-order"
          ) {
            continue;
          }
          const recipientPubkey = tagsMap.get("p"); // pubkey you sent the message to
          if (!recipientPubkey) {
            console.warn(
              "Skipping gift-wrapped chat message without recipient p tag",
              { wrappedEventId: event.id }
            );
            continue;
          }
          const chatMessage: NostrMessageEvent = {
            ...messageEvent,
            sig: "",
            read: chatMessagesFromCache.get(event.id)?.is_read === true,
            wrappedEventId: event.id,
          };
          if (senderPubkey === userPubkey) {
            addToChatsMap(recipientPubkey, chatMessage);
          } else {
            addToChatsMap(senderPubkey, chatMessage);
          }
        }

        if (relayFailure && chatsMap.size === 0) throw relayFailure.cause;

        chatsMap.forEach((value) => {
          value.sort(
            (a: NostrMessageEvent, b: NostrMessageEvent) =>
              a.created_at - b.created_at
          );
        });
        editChatContext(chatsMap, false);

        // Cache messages to database via API (only valid messages with required fields)
        const validMessages = fetchedEvents.filter(
          (e) => e.id && e.sig && e.pubkey && e.kind === 1059
        );
        if (validMessages.length > 0) {
          cacheEventsToDatabase(validMessages).catch((error) =>
            console.error("Failed to cache messages to database:", error)
          );
        }

        resolve({ profileSetFromChats: new Set(chatsMap.keys()) });
      } catch (error) {
        reject(error);
      }
    }
  });
};

export const fetchReviews = async (
  nostr: NostrManager,
  relays: string[],
  products: NostrEvent[],
  editReviewsContext: (
    merchantReviewsMap: Map<string, number[]>,
    productReviewsMap: Map<string, Map<string, Map<string, string[][]>>>,
    isLoading: boolean
  ) => void
): Promise<{
  merchantScoresMap: Map<string, number[]>;
  productReviewsMap: Map<string, Map<string, Map<string, string[][]>>>;
}> => {
  const addresses = new Set(
    products
      .map((product) => {
        const dTag = product.tags.find((tag: string[]) => tag[0] === "d")?.[1];
        if (!dTag) return null;
        return `a:${product.kind}:${product.pubkey}:${dTag}`;
      })
      .filter((address): address is string => address !== null)
  );

  // Newest review per reviewer and product. Reviews are replaceable, so an
  // older copy must never win over a newer one, wherever it was fetched from.
  const latestReviews = new Map<string, NostrEvent>();

  const addReviewEvent = (event: NostrEvent) => {
    if (!event || !Array.isArray(event.tags)) return;
    const addressTag = event.tags.find((tag) => tag[0] === "d")?.[1];
    if (!addressTag || !addresses.has(addressTag)) return;

    const [, , merchantPubkey, ...dTagParts] = addressTag.split(":");
    const productDTag = dTagParts.join(":");
    if (!merchantPubkey || !productDTag) return;

    // Sellers cannot review their own products.
    if (event.pubkey === merchantPubkey) return;

    const key = `${merchantPubkey}:${productDTag}:${event.pubkey}`;
    const existing = latestReviews.get(key);
    latestReviews.set(
      key,
      existing ? selectPreferredReplaceableEvent(event, existing) : event
    );
  };

  const buildMaps = () => {
    const merchantScoresMap = new Map<string, number[]>();
    const productReviewsMap = new Map<
      string,
      Map<string, Map<string, string[][]>>
    >();

    for (const event of latestReviews.values()) {
      const score = getReviewScore(event.tags);
      if (score === null) continue;

      const [, , merchantPubkey, ...dTagParts] = event.tags
        .find((tag) => tag[0] === "d")![1]!
        .split(":");
      const productDTag = dTagParts.join(":");

      const scores = merchantScoresMap.get(merchantPubkey!) ?? [];
      scores.push(score);
      merchantScoresMap.set(merchantPubkey!, scores);

      const ratingTags = [...getCountedRatings(event.tags)].map(
        ([category, value]) => ["rating", String(value), category]
      );

      const merchantProducts =
        productReviewsMap.get(merchantPubkey!) ??
        new Map<string, Map<string, string[][]>>();
      const productReviews =
        merchantProducts.get(productDTag) ?? new Map<string, string[][]>();
      productReviews.set(event.pubkey, [
        ["comment", event.content],
        ["created_at", String(event.created_at)],
        // Seller replies reference the review event by id (NIP-22).
        ["event_id", event.id],
        ...ratingTags,
      ]);
      merchantProducts.set(productDTag, productReviews);
      productReviewsMap.set(merchantPubkey!, merchantProducts);
    }

    return { merchantScoresMap, productReviewsMap };
  };

  // First load from database
  try {
    const response = await fetch("/api/db/fetch-reviews");
    if (!response.ok) throw new Error("Failed to fetch reviews");
    const reviewsFromDb = await response.json();

    for (const event of reviewsFromDb) addReviewEvent(event);

    const { merchantScoresMap, productReviewsMap } = buildMaps();
    if (merchantScoresMap.size > 0) {
      editReviewsContext(merchantScoresMap, productReviewsMap, false);
    }
  } catch (error) {
    console.error("Failed to fetch reviews from database: ", error);
  }

  const reviewsFilter: Filter = {
    kinds: [31555],
    "#d": [...addresses],
  };

  // A failed relay fetch keeps the reviews already loaded from the DB.
  let fetchedEvents: NostrEvent[] = [];
  try {
    fetchedEvents = await nostr.fetch([reviewsFilter], {}, relays);
  } catch (error) {
    console.error("Failed to fetch reviews from relays: ", error);
  }

  for (const event of fetchedEvents) addReviewEvent(event);

  const { merchantScoresMap, productReviewsMap } = buildMaps();
  editReviewsContext(merchantScoresMap, productReviewsMap, false);

  // Cache reviews to database via API (only valid events)
  const validReviews = fetchedEvents.filter(
    (e) => e.id && e.sig && e.pubkey && e.kind === 31555
  );
  if (validReviews.length > 0) {
    cacheEventsToDatabase(validReviews).catch((error) =>
      console.error("Failed to cache reviews to database:", error)
    );
  }

  return { merchantScoresMap, productReviewsMap };
};

export const fetchAllFollows = async (
  nostr: NostrManager,
  relays: string[],
  editFollowsContext: (
    directFollowList: string[],
    followList: string[],
    firstDegreeFollowsLength: number,
    isLoading: boolean
  ) => void,
  userPubkey?: string
): Promise<{
  directFollowList: string[];
  followList: string[];
  firstDegreeFollowsLength: number;
}> => {
  const wot = getLocalStorageData().wot;

  if (!userPubkey) {
    editFollowsContext([], [], 0, false);
    return {
      directFollowList: [],
      followList: [],
      firstDegreeFollowsLength: 0,
    };
  }

  const localContactListEvent = getLatestLocalContactListEvent(userPubkey);

  const extractValidFollowTags = (
    tags: string[][],
    excluded = new Set<string>()
  ) =>
    tags
      .filter((tag) => tag[0] === "p")
      .map((tag) => tag[1])
      .filter(
        (pubkey) => isHexPubkey(pubkey!) && !excluded.has(pubkey!)
      ) as string[];

  const getLatestEventByAuthor = (events: NostrEvent[]) => {
    const latestByAuthor = new Map<string, NostrEvent>();
    for (const event of events) {
      const existing = latestByAuthor.get(event.pubkey);
      latestByAuthor.set(
        event.pubkey,
        existing ? selectPreferredReplaceableEvent(event, existing) : event
      );
    }
    return latestByAuthor;
  };

  let dbContactListEvent: NostrEvent | null = null;
  if (localContactListEvent?.id) {
    const localDirectFollows = Array.from(
      new Set(extractValidFollowTags(localContactListEvent.tags))
    );
    editFollowsContext(
      localDirectFollows,
      localDirectFollows,
      localDirectFollows.length,
      true
    );
  }

  try {
    // Bound the DB cache lookup so a hung API route can't stall the whole
    // follows pipeline before the relay fetch even starts.
    const response = await fetch(
      `/api/db/fetch-contacts?pubkey=${encodeURIComponent(userPubkey)}`,
      typeof AbortSignal !== "undefined" &&
        typeof AbortSignal.timeout === "function"
        ? { signal: AbortSignal.timeout(2500) }
        : undefined
    );
    if (response.ok) {
      const data = await response.json();
      if (data?.contactList) {
        dbContactListEvent = data.contactList as NostrEvent;
        const dbDirectFollows = Array.from(
          new Set(extractValidFollowTags(dbContactListEvent.tags))
        );
        if (!localContactListEvent?.id && dbDirectFollows.length > 0) {
          editFollowsContext(
            dbDirectFollows,
            dbDirectFollows,
            dbDirectFollows.length,
            true
          );
        }
      }
    }
  } catch (error) {
    console.error("Failed to fetch contact list from database:", error);
  }

  const fetchFollows = async (authorPubkey: string) => {
    // fetch first-degree follows
    let fetchedFirstDegreeEvents: NostrEvent[] = [];
    try {
      fetchedFirstDegreeEvents = (await nostr.fetch(
        [{ kinds: [3], authors: [authorPubkey] }],
        {},
        relays
      )) as NostrEvent[];
    } catch (error) {
      console.error(
        "Relay fetch for first-degree follows failed, falling back to DB:",
        error
      );
    }

    const allFirstDegreeEvents = [...fetchedFirstDegreeEvents];
    if (
      dbContactListEvent &&
      authorPubkey === userPubkey &&
      dbContactListEvent.id
    ) {
      allFirstDegreeEvents.push(dbContactListEvent);
    }
    if (
      localContactListEvent &&
      authorPubkey === userPubkey &&
      localContactListEvent.id
    ) {
      allFirstDegreeEvents.push(localContactListEvent);
    }

    const latestFirstDegreeEvent =
      pickPreferredReplaceableEvent(allFirstDegreeEvents);

    if (
      latestFirstDegreeEvent &&
      (!dbContactListEvent ||
        latestFirstDegreeEvent.id !== dbContactListEvent.id)
    ) {
      cacheEventToDatabase(latestFirstDegreeEvent).catch((error) =>
        console.error("Failed to cache initial contact list:", error)
      );
    }

    const directFollowList = latestFirstDegreeEvent
      ? Array.from(new Set(extractValidFollowTags(latestFirstDegreeEvent.tags)))
      : [];

    const firstDegreeFollowsLength = directFollowList.length;

    if (directFollowList.length > 0) {
      editFollowsContext(
        directFollowList,
        directFollowList,
        firstDegreeFollowsLength,
        true
      );
    }

    if (!directFollowList.length) {
      return {
        directFollowList,
        followsArrayFromRelay: [],
        firstDegreeFollowsLength,
      };
    }

    const followsSet: Set<string> = new Set(directFollowList);
    let secondDegreeFollowsArrayFromRelay: string[] = [];

    // Fetch second-degree follows
    let fetchedSecondDegreeEvents: NostrEvent[] = [];
    try {
      fetchedSecondDegreeEvents = (await nostr.fetch(
        [
          {
            kinds: [3],
            authors: directFollowList,
          },
        ],
        {},
        relays
      )) as NostrEvent[];
    } catch (error) {
      console.error("Relay fetch for second-degree follows failed:", error);
    }

    for (const followEvent of getLatestEventByAuthor(
      fetchedSecondDegreeEvents
    ).values()) {
      const validFollowTags = extractValidFollowTags(
        followEvent.tags,
        followsSet
      );
      secondDegreeFollowsArrayFromRelay.push(...validFollowTags);
    }

    const pubkeyCount: Map<string, number> = new Map();
    secondDegreeFollowsArrayFromRelay.forEach((pubkey) => {
      pubkeyCount.set(pubkey, (pubkeyCount.get(pubkey) || 0) + 1);
    });
    secondDegreeFollowsArrayFromRelay =
      secondDegreeFollowsArrayFromRelay.filter(
        (pubkey) => (pubkeyCount.get(pubkey) || 0) >= wot
      );
    // Concatenate arrays ensuring uniqueness
    const followsArrayFromRelay = Array.from(
      new Set(directFollowList.concat(secondDegreeFollowsArrayFromRelay))
    );
    return {
      directFollowList,
      followsArrayFromRelay,
      firstDegreeFollowsLength,
    };
  };

  const { directFollowList, followsArrayFromRelay, firstDegreeFollowsLength } =
    await fetchFollows(userPubkey);
  editFollowsContext(
    directFollowList,
    followsArrayFromRelay,
    firstDegreeFollowsLength,
    false
  );
  return {
    directFollowList,
    followList: followsArrayFromRelay,
    firstDegreeFollowsLength,
  };
};

export const fetchAllRelays = async (
  nostr: NostrManager,
  signer: NostrSigner | undefined,
  relays: string[],
  editRelaysContext: (
    relayList: string[],
    readRelayList: string[],
    writeRelayList: string[],
    isLoading: boolean
  ) => void
): Promise<{
  relayList: string[];
  readRelayList: string[];
  writeRelayList: string[];
}> => {
  return new Promise(async function (resolve, reject) {
    try {
      const relayList: string[] = [];
      const relaySet: Set<string> = new Set();
      const readRelayList: string[] = [];
      const readRelaySet: Set<string> = new Set();
      const writeRelayList: string[] = [];
      const writeRelaySet: Set<string> = new Set();

      const userPubkey = await signer?.getPubKey?.();
      if (!userPubkey) {
        resolve({
          relayList: [],
          readRelayList: [],
          writeRelayList: [],
        });
        return;
      }

      // Load from database first
      try {
        const response = await fetch(
          `/api/db/fetch-relays?pubkey=${userPubkey}`
        );
        if (!response.ok) throw new Error("Failed to fetch relay config");
        const relayEventsFromDb = await response.json();

        for (const event of relayEventsFromDb) {
          const validRelays = event.tags.filter(
            (tag: string[]) => tag[0] === "r" && !tag[2]
          );
          const validReadRelays = event.tags.filter(
            (tag: string[]) => tag[0] === "r" && tag[2] === "read"
          );
          const validWriteRelays = event.tags.filter(
            (tag: string[]) => tag[0] === "r" && tag[2] === "write"
          );

          validRelays.forEach((tag: string[]) => relaySet.add(tag[1]!));
          relayList.push(
            ...validRelays
              .map((tag: string[]) => tag[1]!)
              .filter((tag: string[]) => tag !== undefined)
          );

          validReadRelays.forEach((tag: string[]) => readRelaySet.add(tag[1]!));
          readRelayList.push(
            ...validReadRelays
              .map((tag: string[]) => tag[1]!)
              .filter((tag: string[]) => tag !== undefined)
          );

          validWriteRelays.forEach((tag: string[]) =>
            writeRelaySet.add(tag[1]!)
          );
          writeRelayList.push(
            ...validWriteRelays
              .map((tag: string[]) => tag[1]!)
              .filter((tag: string[]) => tag !== undefined)
          );
        }

        if (relayList.length > 0) {
          editRelaysContext(relayList, readRelayList, writeRelayList, false);
        }
      } catch (error) {
        console.error("Failed to fetch relay config from database: ", error);
      }

      const relayfilter: Filter = {
        kinds: [10002],
        authors: [userPubkey],
      };

      const fetchedEvents = await nostr.fetch([relayfilter], {}, relays);

      // Cache relay config events to database
      const validRelayEvents = fetchedEvents.filter(
        (e) => e.id && e.sig && e.pubkey && e.kind === 10002
      );
      if (validRelayEvents.length > 0) {
        cacheEventsToDatabase(validRelayEvents).catch((error) =>
          console.error(
            "Failed to cache relay config events to database:",
            error
          )
        );
      }

      for (const event of fetchedEvents) {
        const validRelays = event.tags.filter(
          (tag) => tag[0] === "r" && !tag[2]
        );

        const validReadRelays = event.tags.filter(
          (tag) => tag[0] === "r" && tag[2] === "read"
        );

        const validWriteRelays = event.tags.filter(
          (tag) => tag[0] === "r" && tag[2] === "write"
        );

        validRelays.forEach((tag) => {
          if (tag[1] && !relaySet.has(tag[1])) {
            relaySet.add(tag[1]);
            relayList.push(tag[1]);
          }
        });

        validReadRelays.forEach((tag) => {
          if (tag[1] && !readRelaySet.has(tag[1])) {
            readRelaySet.add(tag[1]);
            readRelayList.push(tag[1]);
          }
        });

        validWriteRelays.forEach((tag) => {
          if (tag[1] && !writeRelaySet.has(tag[1])) {
            writeRelaySet.add(tag[1]);
            writeRelayList.push(tag[1]);
          }
        });
      }
      editRelaysContext(relayList, readRelayList, writeRelayList, false);
      resolve({
        relayList: relayList,
        readRelayList: readRelayList,
        writeRelayList: writeRelayList,
      });
    } catch (error) {
      reject(error);
    }
  });
};

export const fetchAllBlossomServers = async (
  nostr: NostrManager,
  signer: NostrSigner | undefined,
  relays: string[],
  editBlossomContext: (blossomServers: string[], isLoading: boolean) => void
): Promise<{
  blossomServers: string[];
}> => {
  return new Promise(async function (resolve, reject) {
    try {
      const blossomServers: string[] = [];
      const blossomSet: Set<string> = new Set();

      const userPubkey = await signer?.getPubKey?.();
      if (!userPubkey) {
        resolve({
          blossomServers: [],
        });
        return;
      }

      // Load from database first
      try {
        const response = await fetch(
          `/api/db/fetch-blossom?pubkey=${userPubkey}`
        );
        if (!response.ok) throw new Error("Failed to fetch blossom config");
        const blossomEventsFromDb = await response.json();

        for (const event of blossomEventsFromDb) {
          const validBlossomServers = event.tags.filter(
            (tag: string[]) => tag[0] === "server"
          );
          validBlossomServers.forEach((tag: string[]) =>
            blossomSet.add(tag[1]!)
          );
          blossomServers.push(
            ...validBlossomServers
              .map((tag: string[]) => tag[1]!)
              .filter((tag: string[]) => tag !== undefined)
          );
        }

        if (blossomServers.length > 0) {
          editBlossomContext(blossomServers, false);
        }
      } catch (error) {
        console.error("Failed to fetch blossom config from database: ", error);
      }

      const blossomServerfilter: Filter = {
        kinds: [10063],
        authors: [userPubkey],
      };

      const fetchedEvents = await nostr.fetch(
        [blossomServerfilter],
        {},
        relays
      );

      // Cache blossom server config events to database
      const validBlossomEvents = fetchedEvents.filter(
        (e) => e.id && e.sig && e.pubkey && e.kind === 10063
      );
      if (validBlossomEvents.length > 0) {
        cacheEventsToDatabase(validBlossomEvents).catch((error) =>
          console.error(
            "Failed to cache blossom config events to database:",
            error
          )
        );
      }

      for (const event of fetchedEvents) {
        const validBlossomServers = event.tags.filter(
          (tag) => tag[0] === "server"
        );

        validBlossomServers.forEach((tag) => {
          if (tag[1] && !blossomSet.has(tag[1])) {
            blossomSet.add(tag[1]);
            blossomServers.push(tag[1]);
          }
        });
      }
      editBlossomContext(blossomServers, false);
      resolve({
        blossomServers: blossomServers,
      });
    } catch (error) {
      reject(error);
    }
  });
};

export const fetchEscrowRecords = async (
  nostr: NostrManager,
  signer: NostrSigner | undefined,
  relays: string[]
): Promise<void> => {
  const userPubkey = await signer?.getPubKey?.();
  if (!userPubkey) return;

  const restoreEncryptedRecordFromEvent = async (event: NostrEvent) => {
    const decrypted = await signer!.decrypt(userPubkey, event.content);
    const record = parseJsonSafely<BuyerP2pkEscrowRecord>(decrypted);
    if (!isBuyerP2pkEscrowRecord(record)) return;

    restoreEncryptedEscrowRecordLocally({
      orderId: record.orderId,
      createdAt: record.createdAt,
      content: event.content,
    });
  };

  // DB-first: restore from server-side cache so the orders dashboard has records
  // even before the Nostr relay fetch completes
  try {
    const dbRes = await fetch(`/api/db/fetch-escrow?pubkey=${userPubkey}`);
    const dbEvents: NostrEvent[] = dbRes.ok ? await dbRes.json() : [];
    for (const event of dbEvents) {
      if (event.kind !== BUYER_P2PK_ESCROW_EVENT_KIND) continue;
      try {
        await restoreEncryptedRecordFromEvent(event);
      } catch {
        // skip malformed cached events
      }
    }
  } catch (error) {
    console.error("Failed to restore escrow records from database:", error);
  }

  // Relay fetch: pick up records missing from the DB cache (e.g. first login on this server)
  const escrowEvents: NostrEvent[] = await nostr.fetch(
    [{ kinds: [BUYER_P2PK_ESCROW_EVENT_KIND], authors: [userPubkey] }],
    {},
    relays
  );

  const validEscrowEvents = escrowEvents.filter(
    (e) => e.id && e.sig && e.pubkey && e.kind === BUYER_P2PK_ESCROW_EVENT_KIND
  );
  if (validEscrowEvents.length > 0) {
    cacheEventsToDatabase(validEscrowEvents).catch((err) =>
      console.error("Failed to cache escrow events to database:", err)
    );
  }

  // restoreEncryptedEscrowRecordLocally deduplicates by orderId, so it is safe
  // to call for the same record from DB and relay without creating duplicates.
  for (const event of validEscrowEvents) {
    try {
      await restoreEncryptedRecordFromEvent(event);
    } catch (error) {
      console.error(`Failed to decrypt escrow record ${event.id}:`, error);
    }
  }
};

export const fetchCashuWallet = async (
  nostr: NostrManager,
  signer: NostrSigner | undefined,
  relays: string[],
  editCashuWalletContext: (
    proofEvents: any[],
    cashuMints: string[],
    cashuProofs: Proof[],
    isLoading: boolean,
    keys?: {
      cashuPubkey?: string;
      cashuPrivkey?: string;
      walletIdentityUnavailable?: boolean;
    }
  ) => void
): Promise<{
  proofEvents: any[];
  cashuMints: string[];
  cashuProofs: Proof[];
  cashuPubkey?: string;
  cashuPrivkey?: string;
}> => {
  return new Promise(async function (resolve, reject) {
    const { tokens } = getLocalStorageData();
    const userPubkey = await signer?.getPubKey?.();
    if (!userPubkey) {
      editCashuWalletContext([], [], [], false);
      resolve({
        proofEvents: [],
        cashuMints: [],
        cashuProofs: [],
      });
      return;
    }

    try {
      const enc = new TextEncoder();
      let mostRecentWalletEvent: NostrEvent | null = null;
      const proofEvents: any[] = [];
      const cashuRelays: string[] = [];
      let cashuMints: string[] = [];
      const cashuMintSet: Set<string> = new Set();
      let walletConfig: WalletConfigState = {
        latestKeypair: null,
        preferredMintConfig: null,
      };
      let cashuProofs: Proof[] = [...tokens]; // Start with existing tokens
      const incomingSpendingHistory: [][] = [];
      // A saved wallet config we could not decrypt may hold the wallet key.
      let newestUnreadableConfigAt = -1;
      let walletDbRead = false;

      // Load wallet events from database first
      try {
        const response = await fetch(
          `/api/db/fetch-wallet?pubkey=${userPubkey}`
        );
        if (!response.ok) throw new Error("Failed to fetch wallet events");
        const walletEventsFromDb = await response.json();
        walletDbRead = true;

        for (const event of walletEventsFromDb) {
          if (event.kind === 17375) {
            try {
              const decrypted = await signer!.decrypt(
                userPubkey,
                event.content
              );
              walletConfig = applyWalletConfigContent(
                decrypted,
                event,
                cashuMintSet,
                cashuMints,
                walletConfig
              );
            } catch (error) {
              newestUnreadableConfigAt = Math.max(
                newestUnreadableConfigAt,
                event.created_at
              );
              console.error(
                `Failed to decrypt wallet config event from DB ${event.id}:`,
                error
              );
            }
          } else if (event.kind === 37375) {
            if (
              !mostRecentWalletEvent ||
              event.created_at > mostRecentWalletEvent.created_at
            ) {
              mostRecentWalletEvent = event;
            }
          } else if (event.kind === 7375 || event.kind === 7376) {
            // Process proof and spending history from DB
            try {
              const eventContent = await signer!.decrypt(
                userPubkey,
                event.content
              );
              if (eventContent) {
                const cashuWalletEventContent = JSON.parse(eventContent);
                if (
                  event.kind === 7375 &&
                  cashuWalletEventContent?.mint &&
                  cashuWalletEventContent?.proofs
                ) {
                  proofEvents.push({
                    id: event.id,
                    mint: cashuWalletEventContent.mint,
                    proofs: cashuWalletEventContent.proofs,
                    created_at: event.created_at,
                  });
                  if (!cashuMintSet.has(cashuWalletEventContent.mint)) {
                    cashuMintSet.add(cashuWalletEventContent.mint);
                    cashuMints.push(cashuWalletEventContent.mint);
                  }
                  cashuProofs = getUniqueProofs([
                    ...cashuProofs,
                    ...cashuWalletEventContent.proofs,
                  ]);
                } else if (event.kind === 7376 && cashuWalletEventContent) {
                  incomingSpendingHistory.push(cashuWalletEventContent);
                }
              }
            } catch (error) {
              console.error(
                `Failed to decrypt wallet event from DB ${event.id}:`,
                error
              );
            }
          }
        }

        if (mostRecentWalletEvent) {
          const relayTags = mostRecentWalletEvent.tags.filter(
            (tag: string[]) => tag[0] === "relay"
          );
          relayTags.forEach((tag) => {
            if (tag[1] && !cashuRelays.includes(tag[1])) {
              cashuRelays.push(tag[1]);
            }
          });

          const mintTags = mostRecentWalletEvent.tags.filter(
            (tag: string[]) => tag[0] === "mint"
          );
          mintTags.forEach((tag) => {
            if (tag[1] && !cashuMintSet.has(tag[1])) {
              cashuMintSet.add(tag[1]);
              cashuMints.push(tag[1]);
            }
          });
        }
      } catch (error) {
        console.error("Failed to fetch wallet events from database: ", error);
      }

      // Fetch wallet configuration events (17375) and wallet state events (37375)
      const walletConfigFilter: Filter = {
        kinds: [17375, 37375],
        authors: [userPubkey],
      };

      let walletRelayAnswered = false;
      let hEvents: NostrEvent[] = [];
      try {
        hEvents = await nostr.fetch(
          [walletConfigFilter],
          {
            onanswer: () => {
              walletRelayAnswered = true;
            },
          },
          relays
        );
      } catch (fetchError) {
        console.error(
          "Failed to fetch wallet config events from relay:",
          fetchError
        );
      }

      // Cache wallet config events to database
      const validWalletConfigEvents = hEvents.filter(
        (e) =>
          e.id && e.sig && e.pubkey && (e.kind === 17375 || e.kind === 37375)
      );
      if (validWalletConfigEvents.length > 0) {
        cacheEventsToDatabase(validWalletConfigEvents).catch((error) =>
          console.error(
            "Failed to cache wallet config events to database:",
            error
          )
        );
      }

      // Process wallet configuration events
      for (const event of hEvents) {
        try {
          if (event.kind === 17375) {
            // Mints are stored in the encrypted content, not in tags
            try {
              const decrypted = await signer!.decrypt(
                userPubkey,
                event.content
              );
              walletConfig = applyWalletConfigContent(
                decrypted,
                event,
                cashuMintSet,
                cashuMints,
                walletConfig
              );
            } catch (decryptError) {
              newestUnreadableConfigAt = Math.max(
                newestUnreadableConfigAt,
                event.created_at
              );
              console.error(
                `Failed to decrypt wallet config event ${event.id}:`,
                decryptError
              );
            }
          } else if (event.kind === 37375) {
            // Find the most recent wallet state event
            if (
              !mostRecentWalletEvent ||
              event.created_at > mostRecentWalletEvent.created_at
            ) {
              mostRecentWalletEvent = event;
            }
          }
        } catch (error) {
          console.error(
            `Failed to process wallet config event ${event.id}:`,
            error
          );
        }
      }

      // Extract relay and mint information from most recent wallet event
      if (mostRecentWalletEvent) {
        try {
          const relayTags = mostRecentWalletEvent.tags.filter(
            (tag: string[]) => tag[0] === "relay"
          );
          relayTags.forEach((tag) => {
            if (tag[1] && !cashuRelays.includes(tag[1])) {
              cashuRelays.push(tag[1]);
            }
          });

          const mintTags = mostRecentWalletEvent.tags.filter(
            (tag: string[]) => tag[0] === "mint"
          );
          mintTags.forEach((tag) => {
            if (tag[1] && !cashuMintSet.has(tag[1])) {
              cashuMintSet.add(tag[1]);
              cashuMints.push(tag[1]);
            }
          });
        } catch (error) {
          console.error("Failed to process most recent wallet event:", error);
        }
      }

      // Shopstr uses the first mint for wallet actions. Keep the config's
      // order ahead of mints discovered from proofs or legacy events.
      if (walletConfig.preferredMintConfig) {
        cashuMints = [
          ...new Set([
            ...walletConfig.preferredMintConfig.mints,
            ...cashuMints,
          ]),
        ];
      }

      // Generate a new wallet identity only when we know that none exists.
      // Otherwise it would silently replace a real identity.
      const resolvedKeypair = resolveWalletKeypair(
        walletConfig.latestKeypair,
        newestUnreadableConfigAt,
        walletDbRead && walletRelayAnswered
      );
      let latestKeypair = resolvedKeypair.keypair;
      const walletIdentityUnavailable = resolvedKeypair.unavailable;

      if (!latestKeypair && !walletIdentityUnavailable && signer) {
        try {
          const { cashuPubkey, cashuPrivkey } = generateCashuWalletKeypair();
          await publishWalletEvent(
            nostr,
            signer,
            { cashuPubkey, cashuPrivkey },
            { mints: cashuMints }
          );
          latestKeypair = {
            createdAt: Math.floor(Date.now() / 1000),
            cashuPubkey,
            cashuPrivkey,
          };
        } catch (error) {
          console.error("Failed to generate Cashu wallet identity:", error);
        }
      } else if (walletIdentityUnavailable) {
        console.warn(
          `Wallet identity unavailable: ${
            newestUnreadableConfigAt >= 0
              ? "saved wallet config could not be decrypted"
              : walletDbRead
                ? "relay fetch failed"
                : "database read failed"
          }. Skipping identity generation to avoid overwriting an existing identity.`
        );
      }

      // Use cashu-specific relays if available, otherwise use default relays
      const effectiveRelays = cashuRelays.length > 0 ? cashuRelays : relays;

      // Fetch proof events (7375) and spending history events (7376)
      const proofFilter: Filter = {
        kinds: [7375, 7376],
        authors: [userPubkey],
      };

      const proofEvents_raw: NostrEvent[] = await nostr.fetch(
        [proofFilter],
        {},
        effectiveRelays
      );

      // Cache wallet proof events to database
      const validWalletProofEvents = proofEvents_raw.filter(
        (e) => e.id && e.sig && e.pubkey && (e.kind === 7375 || e.kind === 7376)
      );
      if (validWalletProofEvents.length > 0) {
        cacheEventsToDatabase(validWalletProofEvents).catch((error) =>
          console.error(
            "Failed to cache wallet proof events to database:",
            error
          )
        );
      }

      // Process proof and spending history events
      for (const event of proofEvents_raw) {
        try {
          const eventContent = await signer!.decrypt(userPubkey, event.content);
          if (!eventContent) {
            console.warn(`Failed to decrypt event content for ${event.id}`);
            continue;
          }

          const cashuWalletEventContent = JSON.parse(eventContent);

          if (event.kind === 7375) {
            // Process proof events
            if (
              cashuWalletEventContent?.mint &&
              cashuWalletEventContent?.proofs
            ) {
              proofEvents.push({
                id: event.id,
                mint: cashuWalletEventContent.mint,
                proofs: cashuWalletEventContent.proofs,
                created_at: event.created_at,
              });

              // Add mint to our set if not already present
              if (!cashuMintSet.has(cashuWalletEventContent.mint)) {
                cashuMintSet.add(cashuWalletEventContent.mint);
                cashuMints.push(cashuWalletEventContent.mint);
              }

              // Add proofs to our collection (will be filtered later)
              cashuProofs = getUniqueProofs([
                ...cashuProofs,
                ...cashuWalletEventContent.proofs,
              ]);
            }
          } else if (event.kind === 7376 && cashuWalletEventContent) {
            // Process spending history events
            incomingSpendingHistory.push(cashuWalletEventContent);
          }
        } catch (error) {
          console.error(`Failed to process wallet event ${event.id}:`, error);
        }
      }

      // Remove spent proofs and handle spending history
      const eventsToDelete: string[] = [];

      for (const mint of cashuMints) {
        try {
          const wallet = new CashuWallet(new CashuMint(mint));
          await wallet.loadMint();

          // Filter proofs for this specific mint
          const mintProofs = cashuProofs.filter((proof) => {
            // Check if this proof belongs to this mint by checking keyset compatibility
            return proofEvents.some(
              (pe) =>
                pe.mint === mint &&
                pe.proofs.some((p: Proof) => p.id === proof.id)
            );
          });

          if (mintProofs.length > 0) {
            // Check proof states for this mint
            const Ys = mintProofs.map((p: Proof) =>
              hashToCurve(enc.encode(p.secret)).toHex(true)
            );

            const proofsStates = await wallet.checkProofsStates(mintProofs);
            const spentYs = new Set(
              proofsStates
                .filter((state) => state.state === "SPENT")
                .map((state) => state.Y)
            );

            // Remove spent proofs (compare by secret, not reference)
            cashuProofs = cashuProofs.filter((proof) => {
              const mintProofIndex = mintProofs.findIndex(
                (mp) => mp.secret === proof.secret
              );
              if (mintProofIndex !== -1) {
                return !spentYs.has(Ys[mintProofIndex]!);
              }
              return true;
            });

            // Mark fully spent proof events for deletion
            for (const proofEvent of proofEvents) {
              if (proofEvent.mint === mint) {
                const eventYs = proofEvent.proofs.map((p: Proof) =>
                  hashToCurve(enc.encode(p.secret)).toHex(true)
                );
                const allSpent = eventYs.every((y: string) => spentYs.has(y));
                if (allSpent && eventYs.length > 0) {
                  eventsToDelete.push(proofEvent.id);
                }
              }
            }
          }
        } catch (error) {
          console.error(`Failed to check proofs for mint ${mint}:`, error);
        }
      }

      // Process spending history to determine which proofs to add/remove
      try {
        const outProofIds = incomingSpendingHistory
          .filter((eventTags) =>
            eventTags.some((tag) => tag[0] === "direction" && tag[1] === "out")
          )
          .flatMap((eventTags) =>
            eventTags
              .filter((tag) => tag[0] === "e" && tag[3] === "destroyed")
              .map((tag) => tag[1])
          )
          .filter((eventId) => eventId !== "") as string[];

        const inProofIds = incomingSpendingHistory
          .filter((eventTags) =>
            eventTags.some(
              (tag) =>
                tag[0] === "direction" && (tag[1] === "in" || tag[1] === "out")
            )
          )
          .map((eventTags) => {
            const createdTag = eventTags.find(
              (tag) => tag[0] === "e" && tag[3] === "created"
            );
            return createdTag ? createdTag[1] : "";
          })
          .filter((eventId) => eventId !== "") as string[];

        // Remove proofs from events that were spent (out direction)
        const destroyedProofs = proofEvents
          .filter((event) => outProofIds.includes(event.id))
          .flatMap((event) => event.proofs);

        cashuProofs = cashuProofs.filter(
          (proof) =>
            !destroyedProofs.some(
              (destroyed: Proof) => destroyed.secret === proof.secret
            )
        );

        // Add back proofs that were created but not spent
        const proofIdsToAddBack = inProofIds.filter(
          (id) => !outProofIds.includes(id)
        );

        const proofsToAddBack = proofEvents
          .filter((event) => proofIdsToAddBack.includes(event.id))
          .flatMap((event) => event.proofs);

        cashuProofs = getUniqueProofs([...cashuProofs, ...proofsToAddBack]);

        // Add spent event IDs to deletion list
        eventsToDelete.push(...outProofIds);
      } catch (error) {
        console.error("Failed to process spending history:", error);
      }

      // Delete spent events
      if (eventsToDelete.length > 0) {
        try {
          await deleteEvent(
            nostr,
            signer!,
            Array.from(new Set(eventsToDelete))
          );
        } catch (error) {
          console.error("Failed to delete spent events:", error);
        }
      }

      // Final deduplication
      cashuProofs = getUniqueProofs(cashuProofs);

      const walletKeys = {
        cashuPubkey: latestKeypair?.cashuPubkey,
        cashuPrivkey: latestKeypair?.cashuPrivkey,
        walletIdentityUnavailable: walletIdentityUnavailable || undefined,
      };

      editCashuWalletContext(
        proofEvents,
        cashuMints,
        cashuProofs,
        false,
        walletKeys
      );

      resolve({
        proofEvents: proofEvents,
        cashuMints: cashuMints,
        cashuProofs: cashuProofs,
        ...(latestKeypair?.cashuPubkey !== undefined &&
        latestKeypair?.cashuPrivkey !== undefined
          ? {
              cashuPubkey: latestKeypair.cashuPubkey,
              cashuPrivkey: latestKeypair.cashuPrivkey,
            }
          : {}),
      });
    } catch (error) {
      console.error("Fatal error in fetchCashuWallet:", error);
      editCashuWalletContext([], [], [], false);
      reject(error);
    }
  });
};

export const fetchAllCommunities = async (
  nostr: NostrManager,
  relays: string[],
  editCommunityContext: (
    communities: Map<string, Community>,
    isLoading: boolean
  ) => void
): Promise<Map<string, Community>> => {
  return new Promise(async (resolve, reject) => {
    try {
      const dbCommunityMap = new Map<string, Community>();
      try {
        const response = await fetch("/api/db/fetch-communities");
        if (response.ok) {
          const communitiesFromDb = await response.json();
          if (communitiesFromDb.length > 0) {
            for (const event of communitiesFromDb) {
              const community = parseCommunityEvent(event);
              if (community) {
                dbCommunityMap.set(community.id, community);
              }
            }
            if (dbCommunityMap.size > 0) {
              editCommunityContext(new Map(dbCommunityMap), false);
            }
          }
        }
      } catch (error) {
        console.error("Failed to fetch communities from database: ", error);
      }

      const filter: Filter = {
        kinds: [34550],
        "#t": ["shopstr"],
      };

      const fetchedEvents = await nostr.fetch([filter], {}, relays);

      const communityMap = new Map(dbCommunityMap);

      for (const event of fetchedEvents) {
        const community = parseCommunityEvent(event);
        if (community) {
          const existing = communityMap.get(community.id);
          if (!existing || community.createdAt >= existing.createdAt) {
            communityMap.set(community.id, community);
          }
        }
      }

      editCommunityContext(communityMap, false);

      // Cache communities to database via API (only valid events)
      const validCommunities = fetchedEvents.filter(
        (e) => e.id && e.sig && e.pubkey && e.kind === 34550
      );
      if (validCommunities.length > 0) {
        cacheEventsToDatabase(validCommunities).catch((error) =>
          console.error("Failed to cache communities to database:", error)
        );
      }

      resolve(communityMap);
    } catch (error) {
      reject(error);
    }
  });
};

async function fetchRetractedApprovalIds(
  nostr: NostrManager,
  approvals: NostrEvent[],
  relays: string[],
  localRetraction?: NostrEvent
): Promise<Set<string>> {
  const authorsById = new Map(
    approvals.map((approval) => [approval.id, approval.pubkey])
  );
  const approvalIds = [...authorsById.keys()];
  const batches: string[][] = [];
  for (let i = 0; i < approvalIds.length; i += COMMUNITY_POST_BATCH_SIZE) {
    batches.push(approvalIds.slice(i, i + COMMUNITY_POST_BATCH_SIZE));
  }
  const relayResults = await mapWithConcurrency(
    batches,
    COMMUNITY_POST_BATCH_CONCURRENCY,
    async (ids) => {
      try {
        // Older Shopstr retractions don't have a k tag.
        return await nostr.fetch(
          [{ kinds: [5], "#e": ids }],
          {},
          relays,
          COMMUNITY_RETRACTION_TIMEOUT_MS
        );
      } catch (error) {
        console.warn("Failed to fetch community approval retractions:", error);
        return [];
      }
    }
  );

  const retractions = relayResults.flat();
  if (localRetraction) retractions.push(localRetraction);
  const retractedIds = new Set<string>();
  for (const event of retractions) {
    if (event.kind !== 5) continue;
    for (const [name, id] of event.tags) {
      if (name === "e" && id && authorsById.get(id) === event.pubkey) {
        retractedIds.add(id);
      }
    }
  }
  return retractedIds;
}

// returns CommunityPost[] (posts augmented with approval metadata)
export const fetchCommunityPosts = async (
  nostr: NostrManager,
  community: Community,
  limit: number = 20,
  localRetraction?: NostrEvent
): Promise<NostrEvent[]> => {
  return new Promise(async (resolve, reject) => {
    if (!community) {
      resolve([]);
      return;
    }
    try {
      const communityAddress = `${community.kind}:${community.pubkey}:${community.d}`;
      const { relays: userRelays } = getLocalStorageData();
      // Create a combined, unique list of relays for fetching
      const combinedRelays = Array.from(
        new Set([...community.relays.all, ...userRelays])
      );

      if (combinedRelays.length === 0) {
        resolve([]);
        return;
      }

      // choose relays to check approvals: prefer explicitly labeled approvals relays, fallback to all
      const approvalRelays = community.relays.approvals.length
        ? community.relays.approvals
        : combinedRelays;

      // Step 1: Fetch approval events from relays where approvals are expected
      const approvalFilter: Filter = {
        kinds: [4550],
        "#a": [communityAddress],
        limit: limit * 4, // fetch a bit more approval events
      };

      // fetch approvals across candidate relays
      const approvalEvents = await nostr.fetch(
        [approvalFilter],
        {},
        approvalRelays
      );

      // Step 2: Validate approval events: only accept those issued by moderators of the community.
      const validApprovals = approvalEvents.filter((ap) =>
        community.moderators.includes(ap.pubkey)
      );
      const retractedIds = await fetchRetractedApprovalIds(
        nostr,
        validApprovals,
        [...new Set([...approvalRelays, ...combinedRelays])],
        localRetraction
      );

      // Use the latest remaining approval for each post.
      const approvalByPostId: Map<
        string,
        { approvalId: string; approver: string; created_at: number }
      > = new Map();

      for (const ap of validApprovals) {
        if (retractedIds.has(ap.id)) continue;
        const eTags = ap.tags
          .filter((t) => t[0] === "e")
          .map((t) => t[1])
          .filter((id): id is string => !!id);
        for (const approvedId of eTags) {
          const existing = approvalByPostId.get(approvedId);
          if (!existing || ap.created_at > existing.created_at) {
            approvalByPostId.set(approvedId, {
              approvalId: ap.id,
              approver: ap.pubkey,
              created_at: ap.created_at,
            });
          }
        }
      }

      const approvedEventIds = Array.from(approvalByPostId.keys());
      if (approvedEventIds.length === 0) {
        resolve([]);
        return;
      }

      // Step 3: Fetch approved posts in batches using request relays or all
      const requestRelays = community.relays.requests.length
        ? community.relays.requests
        : combinedRelays;
      const postEvents: NostrEvent[] = [];
      const batches: string[][] = [];
      for (
        let i = 0;
        i < approvedEventIds.length;
        i += COMMUNITY_POST_BATCH_SIZE
      ) {
        batches.push(approvedEventIds.slice(i, i + COMMUNITY_POST_BATCH_SIZE));
      }
      const batchResults = await mapWithConcurrency(
        batches,
        COMMUNITY_POST_BATCH_CONCURRENCY,
        async (batchIds) => {
          const postsFilter: Filter = {
            kinds: [1111],
            ids: batchIds,
          };
          return nostr.fetch([postsFilter], {}, requestRelays);
        }
      );
      for (const batchEvents of batchResults) {
        postEvents.push(...batchEvents);
      }

      // Annotate posts with approval metadata where available
      const annotatedPosts = postEvents.map((post) => {
        const approval = approvalByPostId.get(post.id);
        const annotated: any = { ...post };
        if (approval) {
          annotated.approved = true;
          annotated.approvalEventId = approval.approvalId;
          annotated.approvedBy = approval.approver;
        } else {
          annotated.approved = false;
        }
        return annotated as NostrEvent;
      });

      // Sort posts by creation date, newest first.
      annotatedPosts.sort((a, b) => b.created_at - a.created_at);
      resolve(annotatedPosts);
    } catch (error) {
      console.error("Failed to fetch community posts:", error);
      reject(error);
    }
  });
};

export const fetchPendingPosts = async (
  nostr: NostrManager,
  community: Community,
  limit: number = 20,
  localRetraction?: NostrEvent
): Promise<NostrEvent[]> => {
  return new Promise(async (resolve, reject) => {
    try {
      const { relays: userRelays } = getLocalStorageData();
      const communityAddress = `${community.kind}:${community.pubkey}:${community.d}`;
      const approvedPostEvents = await fetchCommunityPosts(
        nostr,
        community,
        limit * 2,
        localRetraction
      );
      const approvedPostIds = new Set(approvedPostEvents.map((p) => p.id));

      // Fetch post requests using 'requests' relays (or fallback to all)
      const requestRelays = Array.from(
        new Set([
          ...community.relays.requests,
          ...community.relays.all,
          ...userRelays,
        ])
      );
      if (requestRelays.length === 0) {
        resolve([]);
        return;
      }
      const postRequestFilter: Filter = {
        kinds: [1111],
        "#a": [communityAddress],
        limit: limit,
      };

      const allPostRequests = await nostr.fetch(
        [postRequestFilter],
        {},
        requestRelays
      );

      // Pending = requests that don't have an approval
      const pendingPosts = allPostRequests.filter(
        (post) => !approvedPostIds.has(post.id)
      );
      pendingPosts.sort((a, b) => b.created_at - a.created_at);
      resolve(pendingPosts);
    } catch (error) {
      console.error("Failed to fetch pending posts:", error);
      reject(error);
    }
  });
};
