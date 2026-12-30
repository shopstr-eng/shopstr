import type { NostrEvent } from "@/utils/types/types";
import {
  buildReviewAddress,
  buildReviewReplyTags,
  displayReplyContent,
  getDeletedIds,
  getRepliedReviewer,
  MAX_DISPLAYED_REPLY_LENGTH,
  repliedToEarlierVersion,
  selectReviewReplies,
} from "../review-replies";

const SELLER = "5".repeat(64);
const OTHER_SELLER = "6".repeat(64);
const ALICE = "a".repeat(64);
const BOB = "b".repeat(64);
const MALLORY = "f".repeat(64);
const D = "mug:blue";
const LISTING = { merchantPubkey: SELLER, d: D };
const REVIEWERS: ReadonlySet<string> = new Set([ALICE, BOB]);

const reply = (overrides: Partial<NostrEvent> = {}): NostrEvent => ({
  id: "reply-1",
  pubkey: SELLER,
  created_at: 1000,
  kind: 1111,
  tags: buildReviewReplyTags({
    reviewerPubkey: ALICE,
    reviewEventId: "review-1",
    merchantPubkey: SELLER,
    d: D,
  }),
  content: "Thanks Alice!",
  sig: "sig",
  ...overrides,
});

const withTags = (
  transform: (tags: string[][]) => string[][],
  overrides: Partial<NostrEvent> = {}
) => {
  const base = reply(overrides);
  return { ...base, tags: transform(base.tags) };
};

describe("buildReviewAddress", () => {
  it("is the review's kind, author and d tag, with a d that contains ':'", () => {
    expect(buildReviewAddress(ALICE, SELLER, D)).toBe(
      `31555:${ALICE}:a:30402:${SELLER}:mug:blue`
    );
  });
});

describe("buildReviewReplyTags", () => {
  it("roots and parents the comment at the review, in a fixed order", () => {
    const address = `31555:${ALICE}:a:30402:${SELLER}:mug:blue`;
    expect(
      buildReviewReplyTags({
        reviewerPubkey: ALICE,
        reviewEventId: "review-1",
        merchantPubkey: SELLER,
        d: D,
      })
    ).toEqual([
      ["A", address],
      ["K", "31555"],
      ["P", ALICE],
      ["a", address],
      ["e", "review-1", "", ALICE],
      ["k", "31555"],
      ["p", ALICE],
    ]);
  });
});

describe("getRepliedReviewer", () => {
  it("returns the reviewer for the seller's top-level reply", () => {
    expect(getRepliedReviewer(reply(), LISTING, REVIEWERS)).toBe(ALICE);
  });

  it.each([
    ["the reviewer", ALICE],
    ["another user", MALLORY],
    ["another seller", OTHER_SELLER],
  ])(
    "ignores a reply by %s, even with P/p tags naming the seller",
    (_label, author) => {
      const forged = withTags(
        (tags) => [
          ...tags.filter((tag) => tag[0] !== "P" && tag[0] !== "p"),
          ["P", SELLER],
          ["p", SELLER],
        ],
        { pubkey: author }
      );
      expect(getRepliedReviewer(forged, LISTING, REVIEWERS)).toBeUndefined();
    }
  );

  it("ignores a reply to another listing's review, or another seller's", () => {
    const otherListing = buildReviewReplyTags({
      reviewerPubkey: ALICE,
      reviewEventId: "review-1",
      merchantPubkey: SELLER,
      d: "other",
    });
    expect(
      getRepliedReviewer(reply({ tags: otherListing }), LISTING, REVIEWERS)
    ).toBeUndefined();
    // Same d tag, but under another seller's listing.
    const otherSeller = buildReviewReplyTags({
      reviewerPubkey: ALICE,
      reviewEventId: "review-1",
      merchantPubkey: OTHER_SELLER,
      d: D,
    });
    expect(
      getRepliedReviewer(reply({ tags: otherSeller }), LISTING, REVIEWERS)
    ).toBeUndefined();
    // A d that only ends the same way.
    expect(
      getRepliedReviewer(
        reply(),
        { merchantPubkey: SELLER, d: "blue" },
        REVIEWERS
      )
    ).toBeUndefined();
  });

  it("ignores a reply to a reviewer with no review here", () => {
    expect(
      getRepliedReviewer(reply(), LISTING, new Set([BOB]))
    ).toBeUndefined();
  });

  it("ignores a reply with two A tags", () => {
    const twoRoots = withTags((tags) => [
      ...tags,
      ["A", buildReviewAddress(BOB, SELLER, D)],
    ]);
    expect(getRepliedReviewer(twoRoots, LISTING, REVIEWERS)).toBeUndefined();
  });

  it.each([
    ["a missing K", (tags: string[][]) => tags.filter((t) => t[0] !== "K")],
    ["a missing k", (tags: string[][]) => tags.filter((t) => t[0] !== "k")],
    [
      "a wrong K",
      (tags: string[][]) =>
        tags.map((t) => (t[0] === "K" ? ["K", "30402"] : t)),
    ],
    [
      "a parent that is not the root",
      (tags: string[][]) =>
        tags.map((t) =>
          t[0] === "a" ? ["a", buildReviewAddress(BOB, SELLER, D)] : t
        ),
    ],
    [
      "a reply to another comment (k = 1111)",
      (tags: string[][]) => tags.map((t) => (t[0] === "k" ? ["k", "1111"] : t)),
    ],
    ["a second parent kind", (tags: string[][]) => [...tags, ["k", "1111"]]],
  ])("ignores a reply with %s", (_label, transform) => {
    expect(
      getRepliedReviewer(withTags(transform), LISTING, REVIEWERS)
    ).toBeUndefined();
  });

  it.each([[""], ["   \n "]])("ignores empty content %j", (content) => {
    expect(
      getRepliedReviewer(reply({ content }), LISTING, REVIEWERS)
    ).toBeUndefined();
  });
});

describe("getDeletedIds", () => {
  it("counts only the e tags of the seller's kind 5 events", () => {
    const deletions = [
      reply({
        id: "del-1",
        kind: 5,
        tags: [
          ["e", "reply-1"],
          ["k", "1111"],
        ],
        content: "",
      }),
      reply({
        id: "del-2",
        kind: 5,
        pubkey: MALLORY,
        tags: [["e", "reply-2"]],
        content: "",
      }),
      reply({ id: "not-a-deletion", kind: 1, tags: [["e", "reply-3"]] }),
    ];
    expect(getDeletedIds(deletions, SELLER)).toEqual(new Set(["reply-1"]));
  });
});

describe("selectReviewReplies", () => {
  it("shows the newest valid reply, and a tie goes to the lowest id", () => {
    const replies = selectReviewReplies(
      [
        reply({ id: "old", created_at: 100 }),
        reply({ id: "new-b", created_at: 300, content: "B" }),
        reply({ id: "new-a", created_at: 300, content: "A" }),
        reply({ id: "forged", created_at: 900, pubkey: MALLORY }),
      ],
      new Set(),
      LISTING,
      REVIEWERS
    );
    expect(replies.size).toBe(1);
    expect(replies.get(ALICE)).toEqual({
      id: "new-a",
      reviewerPubkey: ALICE,
      content: "A",
      createdAt: 300,
      repliedToEventId: "review-1",
      versionIds: ["new-a", "new-b", "old"],
    });
  });

  it("skips deleted replies and falls back to the next version", () => {
    const replies = selectReviewReplies(
      [
        reply({ id: "old", created_at: 100, content: "old" }),
        reply({ id: "new", created_at: 300, content: "new" }),
      ],
      new Set(["new"]),
      LISTING,
      REVIEWERS
    );
    expect(replies.get(ALICE)?.content).toBe("old");
    expect(replies.get(ALICE)?.versionIds).toEqual(["old"]);
    expect(
      selectReviewReplies(
        [reply({ id: "only" })],
        new Set(["only"]),
        LISTING,
        REVIEWERS
      ).size
    ).toBe(0);
  });

  it("keeps one reply per reviewer and ignores duplicates and other kinds", () => {
    const bobReply = reply({
      id: "bob-reply",
      tags: buildReviewReplyTags({
        reviewerPubkey: BOB,
        reviewEventId: "review-2",
        merchantPubkey: SELLER,
        d: D,
      }),
    });
    const replies = selectReviewReplies(
      [reply(), reply(), bobReply, reply({ id: "note", kind: 1 })],
      new Set(),
      LISTING,
      REVIEWERS
    );
    expect([...replies.keys()].sort()).toEqual([ALICE, BOB]);
    expect(replies.get(ALICE)?.versionIds).toEqual(["reply-1"]);
  });

  it("has no repliedToEventId without an e tag", () => {
    const noE = withTags((tags) => tags.filter((tag) => tag[0] !== "e"));
    expect(
      selectReviewReplies([noE], new Set(), LISTING, REVIEWERS).get(ALICE)
        ?.repliedToEventId
    ).toBeUndefined();
  });
});

describe("displayReplyContent", () => {
  it("cuts text longer than the display limit", () => {
    const long = "x".repeat(MAX_DISPLAYED_REPLY_LENGTH + 5);
    expect(displayReplyContent(long)).toBe(
      `${"x".repeat(MAX_DISPLAYED_REPLY_LENGTH)}…`
    );
    const exact = "y".repeat(MAX_DISPLAYED_REPLY_LENGTH);
    expect(displayReplyContent(exact)).toBe(exact);
  });
});

describe("repliedToEarlierVersion", () => {
  const answered = { repliedToEventId: "review-1", createdAt: 200 };

  it("is true when the reply answered another, older version", () => {
    expect(
      repliedToEarlierVersion(answered, { eventId: "review-2", createdAt: 300 })
    ).toBe(true);
  });

  it("is false for the same version, a newer reply, or missing data", () => {
    expect(
      repliedToEarlierVersion(answered, { eventId: "review-1", createdAt: 300 })
    ).toBe(false);
    expect(
      repliedToEarlierVersion(answered, { eventId: "review-2", createdAt: 100 })
    ).toBe(false);
    expect(
      repliedToEarlierVersion(
        { createdAt: 200 },
        { eventId: "review-2", createdAt: 300 }
      )
    ).toBe(false);
    expect(repliedToEarlierVersion(answered, { createdAt: 300 })).toBe(false);
  });
});
