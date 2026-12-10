import { useCallback, useContext, useEffect, useMemo, useState } from "react";
import { NostrContext } from "@/components/utility-components/nostr-context-provider";
import type { NostrEvent } from "@/utils/types/types";
import type { ProductReview } from "@/utils/parsers/product-reviews";
import {
  ReviewReply,
  selectReviewReplies,
} from "@/utils/parsers/review-replies";
import { fetchReviewReplies } from "@/utils/nostr/review-replies";
import {
  getDefaultRelays,
  getLocalStorageData,
} from "@/utils/nostr/nostr-helper-functions";

const NO_IDS: ReadonlySet<string> = new Set();
const NO_REPLIES: ReadonlyMap<string, ReviewReply> = new Map();

// The same relays the app reads reviews from.
const getReplyRelays = (): string[] => {
  const { relays, readRelays } = getLocalStorageData();
  const allRelays = [...new Set([...relays, ...readRelays])];
  return allRelays.length > 0 ? allRelays : getDefaultRelays();
};

type FetchedReplies = {
  listingKey: string;
  // `${listingKey}|${reviewerKey}` of the last fetch whose relay pass ended.
  settledKey: string;
  events: NostrEvent[];
  deletedIds: ReadonlySet<string>;
};

const NOTHING_FETCHED: FetchedReplies = {
  listingKey: "",
  settledKey: "",
  events: [],
  deletedIds: NO_IDS,
};

/**
 * The seller's replies to the reviews of one listing, keyed by reviewer
 * pubkey. Loaded for this listing only (DB, relays, then deletions), and
 * again only when the set of reviewers changes. Replies published or deleted
 * here are merged into every result with the same rules, so an optimistic
 * reply survives a refetch that doesn't have it yet, and a deleted one stays
 * hidden even if a slow relay still returns it.
 */
export function useReviewReplies(
  merchantPubkey: string,
  productDTag: string | undefined,
  reviews: ProductReview[]
): {
  replies: ReadonlyMap<string, ReviewReply>;
  // The relay pass for the current reviewers finished (or failed).
  isSettled: boolean;
  addLocalReply: (event: NostrEvent) => void;
  removeLocalReplies: (ids: string[]) => void;
} {
  const { nostr } = useContext(NostrContext);
  const listingKey = productDTag ? `${merchantPubkey}:${productDTag}` : "";

  // Changes only when the set of reviewers changes, so sorting, filtering or
  // expanding never fetches again.
  const reviewerKey = useMemo(
    () =>
      reviews
        .map((review) => review.reviewerPubkey)
        .sort()
        .join(","),
    [reviews]
  );

  const [fetched, setFetched] = useState<FetchedReplies>(NOTHING_FETCHED);
  const [localEvents, setLocalEvents] = useState<NostrEvent[]>([]);
  const [localDeletedIds, setLocalDeletedIds] =
    useState<ReadonlySet<string>>(NO_IDS);

  useEffect(() => {
    if (!nostr || !productDTag || reviewerKey === "") return;
    let cancelled = false;
    const key = `${merchantPubkey}:${productDTag}`;
    const requestKey = `${key}|${reviewerKey}`;
    fetchReviewReplies(
      nostr,
      getReplyRelays(),
      { merchantPubkey, d: productDTag },
      new Set(reviewerKey.split(",")),
      (_replies, done, sources) => {
        if (cancelled) return;
        setFetched((previous) => {
          // Events and deletions only ever add up for a listing: a refetch's
          // DB pass must not bring back a reply the previous deletion pass
          // hid, or drop a reply only relays had.
          const same = previous.listingKey === key;
          const events = new Map(
            (same ? previous.events : []).map((event) => [event.id, event])
          );
          for (const event of sources.events) events.set(event.id, event);
          return {
            listingKey: key,
            settledKey: done ? requestKey : same ? previous.settledKey : "",
            events: [...events.values()],
            deletedIds: new Set([
              ...(same ? previous.deletedIds : []),
              ...sources.deletedIds,
            ]),
          };
        });
      }
    );
    return () => {
      cancelled = true;
    };
  }, [nostr, merchantPubkey, productDTag, reviewerKey]);

  const replies = useMemo(() => {
    if (!productDTag || reviewerKey === "") return NO_REPLIES;
    // A result fetched for another listing is never used.
    const current = fetched.listingKey === listingKey;
    return selectReviewReplies(
      [...(current ? fetched.events : []), ...localEvents],
      new Set([...(current ? fetched.deletedIds : []), ...localDeletedIds]),
      { merchantPubkey, d: productDTag },
      new Set(reviewerKey.split(","))
    );
  }, [
    fetched,
    listingKey,
    localEvents,
    localDeletedIds,
    merchantPubkey,
    productDTag,
    reviewerKey,
  ]);

  const addLocalReply = useCallback((event: NostrEvent) => {
    setLocalEvents((previous) => [
      ...previous.filter((other) => other.id !== event.id),
      event,
    ]);
  }, []);

  const removeLocalReplies = useCallback((ids: string[]) => {
    setLocalDeletedIds((previous) => new Set([...previous, ...ids]));
  }, []);

  return {
    replies,
    isSettled:
      listingKey !== "" &&
      fetched.settledKey === `${listingKey}|${reviewerKey}`,
    addLocalReply,
    removeLocalReplies,
  };
}
