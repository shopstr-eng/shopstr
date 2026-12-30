import { EventTemplate, Filter, verifyEvent } from "nostr-tools";
import type { NostrEvent } from "@/utils/types/types";
import type { NostrManager } from "@/utils/nostr/nostr-manager";
import type { NostrSigner } from "@/utils/nostr/signers/nostr-signer";
import {
  deleteEvent,
  finalizeAndSendNostrEvent,
} from "@/utils/nostr/nostr-helper-functions";
import { cacheEventsToDatabase } from "@/utils/db/db-client";
import type { ProductReview } from "@/utils/parsers/product-reviews";
import {
  buildReviewAddress,
  buildReviewReplyTags,
  getDeletedIds,
  getRepliedReviewer,
  REVIEW_REPLY_KIND,
  ReviewListing,
  ReviewReply,
  selectReviewReplies,
} from "@/utils/parsers/review-replies";

// Relays get at most this many `#A` addresses or `#e` ids per filter.
const FILTER_CHUNK_SIZE = 100;

const chunk = <T>(values: T[], size: number): T[][] => {
  const chunks: T[][] = [];
  for (let i = 0; i < values.length; i += size) {
    chunks.push(values.slice(i, i + size));
  }
  return chunks;
};

const hasValidSignature = (event: NostrEvent): boolean => {
  try {
    return verifyEvent(event);
  } catch {
    return false;
  }
};

export type ReviewReplySources = {
  // The valid reply candidates (DB and relays), before deletions.
  events: NostrEvent[];
  // Ids the seller deleted (kind 5).
  deletedIds: ReadonlySet<string>;
};

/**
 * Loads the seller's replies to the reviews of one listing: the DB first,
 * then relays, then the seller's deletions. Never throws. Calls onUpdate
 * after the DB pass (done = false) and after the relay pass (done = true).
 * `sources` lets the caller merge its own local replies with the same rules.
 */
export async function fetchReviewReplies(
  nostr: NostrManager,
  relays: string[],
  listing: ReviewListing,
  reviewers: ReadonlySet<string>,
  onUpdate: (
    replies: Map<string, ReviewReply>,
    done: boolean,
    sources: ReviewReplySources
  ) => void
): Promise<void> {
  const { merchantPubkey, d } = listing;
  const candidates = new Map<string, NostrEvent>();
  const isCandidate = (event: NostrEvent): boolean =>
    !!event &&
    event.kind === REVIEW_REPLY_KIND &&
    typeof event.id === "string" &&
    getRepliedReviewer(event, listing, reviewers) !== undefined;

  const report = (deletedIds: ReadonlySet<string>, done: boolean) => {
    const events = [...candidates.values()];
    onUpdate(
      selectReviewReplies(events, deletedIds, listing, reviewers),
      done,
      { events, deletedIds }
    );
  };

  // 1. DB pass. The DB copy is never trusted: signatures are checked again.
  const dbIds = new Set<string>();
  try {
    const response = await fetch(
      `/api/db/fetch-review-replies?${new URLSearchParams({
        merchantPubkey,
        d,
      })}`
    );
    if (!response.ok) {
      throw new Error(`Failed to fetch review replies (${response.status})`);
    }
    const body = await response.json();
    const events: NostrEvent[] = Array.isArray(body?.replies)
      ? body.replies
      : [];
    for (const event of events) {
      if (isCandidate(event) && hasValidSignature(event)) {
        candidates.set(event.id, event);
        dbIds.add(event.id);
      }
    }
  } catch (error) {
    console.warn("Failed to fetch review replies from the database:", error);
  }
  report(new Set(), false);

  // 2. Relay pass. `authors` makes relays drop everyone else's events; the
  // authorship rule is checked again by isCandidate. NostrManager already
  // dropped events with a bad signature.
  const addresses = [...reviewers].map((reviewer) =>
    buildReviewAddress(reviewer, merchantPubkey, d)
  );
  const relayEvents: NostrEvent[] = [];
  try {
    if (addresses.length > 0) {
      const filters: Filter[] = chunk(addresses, FILTER_CHUNK_SIZE).map(
        (part) => ({
          kinds: [REVIEW_REPLY_KIND],
          authors: [merchantPubkey],
          "#A": part,
        })
      );
      const fetched = await nostr.fetch(filters, {}, relays);
      for (const event of fetched) {
        if (!isCandidate(event)) continue;
        relayEvents.push(event);
        if (!candidates.has(event.id)) candidates.set(event.id, event);
      }
    }
  } catch (error) {
    console.warn("Failed to fetch review replies from relays:", error);
    report(new Set(), true);
    return;
  }

  // 3. Deletion pass: only kind 5 events signed by the seller count.
  const ids = [...candidates.keys()];
  let deletedIds = new Set<string>();
  let deletionsChecked = ids.length === 0;
  if (ids.length > 0) {
    try {
      const filters: Filter[] = chunk(ids, FILTER_CHUNK_SIZE).map((part) => ({
        kinds: [5],
        authors: [merchantPubkey],
        "#e": part,
      }));
      const deletions = await nostr.fetch(filters, {}, relays);
      deletedIds = getDeletedIds(deletions, merchantPubkey);
      deletionsChecked = true;
    } catch (error) {
      console.warn("Failed to fetch review reply deletions:", error);
    }
  }
  report(deletedIds, true);

  // 4. Write back the valid relay replies the DB doesn't have yet. Never a
  // deleted one, and nothing when the deletions couldn't be checked.
  if (!deletionsChecked) return;
  const toCache = relayEvents.filter(
    (event, index) =>
      !deletedIds.has(event.id) &&
      !dbIds.has(event.id) &&
      relayEvents.findIndex((other) => other.id === event.id) === index
  );
  if (toCache.length > 0) {
    cacheEventsToDatabase(toCache).catch((error) =>
      console.error("Failed to cache review replies to database:", error)
    );
  }
}

/**
 * Signs and publishes a seller reply to a review. Throws when signing fails.
 * Returns the signed event, already cached to the DB by
 * finalizeAndSendNostrEvent. A failed relay publish doesn't throw: it is
 * tracked for retry.
 */
export async function publishReviewReply(
  nostr: NostrManager,
  signer: NostrSigner,
  {
    review,
    merchantPubkey,
    d,
    content,
  }: {
    review: ProductReview;
    merchantPubkey: string;
    d: string;
    content: string;
  }
): Promise<NostrEvent> {
  if (!review.eventId) throw new Error("The review has no event id");
  const template: EventTemplate = {
    kind: REVIEW_REPLY_KIND,
    created_at: Math.floor(Date.now() / 1000),
    content: content.trim(),
    tags: buildReviewReplyTags({
      reviewerPubkey: review.reviewerPubkey,
      reviewEventId: review.eventId,
      merchantPubkey,
      d,
    }),
  };
  return await finalizeAndSendNostrEvent(signer, nostr, template);
}

/** A NIP-09 deletion (kind 5, k = 1111) of the replies, plus the DB delete. */
export async function deleteReviewReplies(
  nostr: NostrManager,
  signer: NostrSigner,
  ids: string[]
): Promise<void> {
  if (ids.length === 0) return;
  await deleteEvent(nostr, signer, ids, REVIEW_REPLY_KIND);
}
