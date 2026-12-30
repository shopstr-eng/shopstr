import type { NostrEvent } from "@/utils/types/types";
import { compareReplaceableEvents } from "@/utils/nostr/replaceable-events";

// A seller reply is a NIP-22 comment (kind 1111) whose root and parent are
// the review event (kind 31555).
export const REVIEW_REPLY_KIND = 1111;
const REVIEW_KIND = "31555";
const DELETION_KIND = 5;

// The composer's limit. Replies from other clients are cut when shown.
export const MAX_REPLY_LENGTH = 1000;
export const MAX_DISPLAYED_REPLY_LENGTH = 2000;

export type ReviewListing = {
  // The listing event's pubkey: the only source of who the seller is.
  merchantPubkey: string;
  // The listing's d tag. It may contain ":".
  d: string;
};

export type ReviewReply = {
  id: string;
  reviewerPubkey: string;
  content: string;
  createdAt: number;
  // The review version it answered (its `e` tag), if any.
  repliedToEventId?: string;
  // Every valid, non-deleted reply by the seller to this review, newest first.
  versionIds: string[];
};

/**
 * The address of a reviewer's review of a listing:
 * "31555:<reviewer>:a:30402:<merchant>:<d>". It is only ever compared as a
 * whole string, so a d tag with ":" needs no escaping.
 */
export const buildReviewAddress = (
  reviewerPubkey: string,
  merchantPubkey: string,
  d: string
): string => `${REVIEW_KIND}:${reviewerPubkey}:a:30402:${merchantPubkey}:${d}`;

/**
 * The tags of a seller reply: a top-level NIP-22 comment on the review, with
 * the review as both root (uppercase) and parent (lowercase). The `e` tag
 * records the review version that was answered.
 */
export const buildReviewReplyTags = ({
  reviewerPubkey,
  reviewEventId,
  merchantPubkey,
  d,
}: {
  reviewerPubkey: string;
  reviewEventId: string;
  merchantPubkey: string;
  d: string;
}): string[][] => {
  const address = buildReviewAddress(reviewerPubkey, merchantPubkey, d);
  return [
    ["A", address],
    ["K", REVIEW_KIND],
    ["P", reviewerPubkey],
    ["a", address],
    ["e", reviewEventId, "", reviewerPubkey],
    ["k", REVIEW_KIND],
    ["p", reviewerPubkey],
  ];
};

const tagValues = (event: NostrEvent, name: string): unknown[] =>
  Array.isArray(event.tags)
    ? event.tags
        .filter((tag) => Array.isArray(tag) && tag[0] === name)
        .map((tag) => tag[1])
    : [];

/**
 * The reviewer whose review this event is a seller reply to, or undefined.
 *
 * Authorship is the event's own pubkey (backed by its signature), compared
 * with the listing's pubkey. The `P`/`p`/`e` tags are never used for it, so a
 * reply by anyone else that names the seller in its tags is ignored. The
 * reply must be a top-level comment on a review shown for this listing.
 */
export const getRepliedReviewer = (
  event: NostrEvent,
  listing: ReviewListing,
  reviewers: ReadonlySet<string>
): string | undefined => {
  if (!event || event.pubkey !== listing.merchantPubkey) return undefined;

  const roots = tagValues(event, "A");
  if (roots.length !== 1 || typeof roots[0] !== "string") return undefined;
  const root = roots[0];

  const prefix = `${REVIEW_KIND}:`;
  const suffix = `:a:30402:${listing.merchantPubkey}:${listing.d}`;
  if (!root.startsWith(prefix) || !root.endsWith(suffix)) return undefined;
  const reviewer = root.slice(prefix.length, root.length - suffix.length);
  if (
    !reviewers.has(reviewer) ||
    buildReviewAddress(reviewer, listing.merchantPubkey, listing.d) !== root
  ) {
    return undefined;
  }

  // Top-level comment on the review: the parent is the root, and both kinds
  // are reviews. A reply to another comment has k = 1111.
  const rootKinds = tagValues(event, "K");
  const parents = tagValues(event, "a");
  const parentKinds = tagValues(event, "k");
  if (
    rootKinds.length !== 1 ||
    rootKinds[0] !== REVIEW_KIND ||
    parents.length !== 1 ||
    parents[0] !== root ||
    parentKinds.length !== 1 ||
    parentKinds[0] !== REVIEW_KIND
  ) {
    return undefined;
  }

  if (typeof event.content !== "string" || event.content.trim() === "") {
    return undefined;
  }
  return reviewer;
};

/** The ids deleted (NIP-09) by kind 5 events signed by the seller. */
export const getDeletedIds = (
  deletions: NostrEvent[],
  merchantPubkey: string
): Set<string> => {
  const deleted = new Set<string>();
  for (const deletion of deletions) {
    if (
      !deletion ||
      deletion.kind !== DELETION_KIND ||
      deletion.pubkey !== merchantPubkey
    ) {
      continue;
    }
    for (const id of tagValues(deletion, "e")) {
      if (typeof id === "string" && id !== "") deleted.add(id);
    }
  }
  return deleted;
};

/**
 * The seller reply shown under each review: the newest valid, non-deleted
 * reply (lowest id on a tie). Signatures are checked before this is called
 * (relay events by NostrManager, DB events by the fetch).
 */
export const selectReviewReplies = (
  events: NostrEvent[],
  deletedIds: ReadonlySet<string>,
  listing: ReviewListing,
  reviewers: ReadonlySet<string>
): Map<string, ReviewReply> => {
  const byReviewer = new Map<string, Map<string, NostrEvent>>();
  for (const event of events) {
    if (!event || event.kind !== REVIEW_REPLY_KIND || !event.id) continue;
    if (deletedIds.has(event.id)) continue;
    const reviewer = getRepliedReviewer(event, listing, reviewers);
    if (!reviewer) continue;
    const versions = byReviewer.get(reviewer) ?? new Map<string, NostrEvent>();
    versions.set(event.id, event);
    byReviewer.set(reviewer, versions);
  }

  const replies = new Map<string, ReviewReply>();
  for (const [reviewerPubkey, versions] of byReviewer) {
    const sorted = [...versions.values()].sort(compareReplaceableEvents);
    const newest = sorted[0]!;
    const repliedTo = tagValues(newest, "e")[0];
    replies.set(reviewerPubkey, {
      id: newest.id,
      reviewerPubkey,
      content: newest.content,
      createdAt: Number(newest.created_at),
      repliedToEventId:
        typeof repliedTo === "string" && repliedTo !== ""
          ? repliedTo
          : undefined,
      versionIds: sorted.map((event) => event.id),
    });
  }
  return replies;
};

/** The reply text as shown: cut at MAX_DISPLAYED_REPLY_LENGTH with "…". */
export const displayReplyContent = (content: string): string =>
  content.length > MAX_DISPLAYED_REPLY_LENGTH
    ? `${content.slice(0, MAX_DISPLAYED_REPLY_LENGTH)}…`
    : content;

/**
 * Whether the reply answered an earlier version of the review: its `e` tag
 * names another review event, and it is older than the current version.
 */
export const repliedToEarlierVersion = (
  reply: Pick<ReviewReply, "repliedToEventId" | "createdAt">,
  review: { eventId?: string; createdAt?: number }
): boolean =>
  reply.repliedToEventId !== undefined &&
  review.eventId !== undefined &&
  review.createdAt !== undefined &&
  reply.repliedToEventId !== review.eventId &&
  reply.createdAt < review.createdAt;
