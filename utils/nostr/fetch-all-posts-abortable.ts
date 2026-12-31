import { getProductEventKey } from "./product-events";
import { selectPreferredReplaceableEvent } from "./replaceable-events";
import { Filter } from "nostr-tools";
import { cacheEventsToDatabase } from "@/utils/db/db-client";
import {
  buildProductTombstones,
  isProductTombstoned,
} from "@/utils/db/product-deletions";
import { NostrEvent } from "@/utils/types/types";
import { NostrFilter, NostrManager } from "@/utils/nostr/nostr-manager";

const RELAY_ANSWER_TIMEOUT_MS = 4_400;

type EditProductContext = (
  productEvents: NostrEvent[],
  isLoading: boolean
) => void;

function isAbortError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    (error as { name?: unknown }).name === "AbortError"
  );
}

function isValidProductRelayEvent(
  event: NostrEvent | null | undefined
): event is NostrEvent {
  return (
    !!event?.id &&
    !!event.sig &&
    !!event.pubkey &&
    (event.kind === 30402 || event.kind === 1)
  );
}

async function fetchRelayEvents(
  nostr: NostrManager,
  filters: NostrFilter[],
  relays: string[],
  signal?: AbortSignal
): Promise<NostrEvent[]> {
  if (signal?.aborted) return [];

  const { events } = await nostr.fetchWithStatus(
    filters,
    { abort: signal },
    relays,
    undefined,
    { answerTimeout: RELAY_ANSWER_TIMEOUT_MS }
  );
  return events;
}

export const fetchAllPostsAbortable = async (
  nostr: NostrManager,
  relays: string[],
  editProductContext: EditProductContext,
  signal?: AbortSignal
): Promise<{
  productEvents: NostrEvent[];
  profileSetFromProducts: Set<string>;
}> => {
  return new Promise(async function (resolve, reject) {
    try {
      const BATCH_SIZE = 500;
      const profileSetFromProducts: Set<string> = new Set();
      const dbProductsMap = new Map<string, NostrEvent>();

      const resolveIfAborted = (): boolean => {
        if (!signal?.aborted) return false;
        resolve({
          productEvents: Array.from(dbProductsMap.values()),
          profileSetFromProducts,
        });
        return true;
      };

      if (resolveIfAborted()) return;

      let offset = 0;
      let keepFetching = true;
      while (keepFetching) {
        try {
          const requestUrl = `/api/db/fetch-products?limit=${BATCH_SIZE}&offset=${offset}`;
          const response = signal
            ? await fetch(requestUrl, { signal })
            : await fetch(requestUrl);
          if (resolveIfAborted()) return;
          if (!response.ok) break;

          const batch: NostrEvent[] = await response.json();
          if (resolveIfAborted()) return;
          if (!batch.length) break;

          for (const event of batch) {
            if (resolveIfAborted()) return;
            if (event && event.id) {
              const key = getProductEventKey(event);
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

          if (resolveIfAborted()) return;
          editProductContext(Array.from(dbProductsMap.values()), true);

          if (batch.length < BATCH_SIZE) break;
          offset += BATCH_SIZE;
        } catch (error) {
          if (isAbortError(error) || signal?.aborted) {
            resolve({
              productEvents: Array.from(dbProductsMap.values()),
              profileSetFromProducts,
            });
            return;
          }
          console.error("Failed to fetch products batch from database:", error);
          break;
        }
      }

      if (resolveIfAborted()) return;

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

      const allFetchedEvents = await fetchRelayEvents(
        nostr,
        [filter, zapsnagFilter, deletionFilter],
        relays,
        signal
      );
      if (resolveIfAborted()) return;

      const fetchedDeletions = allFetchedEvents.filter(
        (event) => event?.kind === 5
      );
      const fetchedEvents = allFetchedEvents.filter(
        (event) => event?.kind !== 5
      );

      if (!fetchedEvents.length) {
        console.error("No products found with filter: ", filter);
      }

      for (const event of fetchedEvents) {
        if (resolveIfAborted()) return;
        if (!isValidProductRelayEvent(event)) continue;
        const key = getProductEventKey(event);
        const existing = dbProductsMap.get(key);
        dbProductsMap.set(
          key,
          existing ? selectPreferredReplaceableEvent(event, existing) : event
        );
        profileSetFromProducts.add(event.pubkey);
      }

      // Listings the author deleted must not come back from relays that still
      // hold them. Checking the newest version also retires the older ones.
      const tombstones = buildProductTombstones(fetchedDeletions);
      const deletedListings = Array.from(dbProductsMap.values()).filter(
        (event) =>
          event.kind === 30402 && isProductTombstoned(event, tombstones)
      );
      for (const event of deletedListings) {
        dbProductsMap.delete(getProductEventKey(event));
      }

      // Relays return every listing deletion they know, so only report the
      // ones that removed something.
      const appliedDeletions = fetchedDeletions.filter((deletion) => {
        const ownTombstones = buildProductTombstones([deletion]);
        return deletedListings.some((event) =>
          isProductTombstoned(event, ownTombstones)
        );
      });
      if (appliedDeletions.length > 0) {
        cacheEventsToDatabase(appliedDeletions).catch((error) =>
          console.error("Failed to cache deletions to database:", error)
        );
      }

      const validProductEvents = fetchedEvents.filter(
        (event) =>
          isValidProductRelayEvent(event) &&
          dbProductsMap.has(getProductEventKey(event))
      );
      if (validProductEvents.length > 0) {
        cacheEventsToDatabase(validProductEvents).catch((error) =>
          console.error("Failed to cache products to database:", error)
        );
      }

      const mergedProductArray = Array.from(dbProductsMap.values());

      if (resolveIfAborted()) return;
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
