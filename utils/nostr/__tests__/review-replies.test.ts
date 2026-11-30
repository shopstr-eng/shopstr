import { finalizeEvent, generateSecretKey, getPublicKey } from "nostr-tools";
import type { NostrEvent } from "@/utils/types/types";
import {
  buildReviewAddress,
  buildReviewReplyTags,
} from "@/utils/parsers/review-replies";

const cacheEventsToDatabaseMock = jest.fn();
const deleteEventMock = jest.fn();
const finalizeAndSendMock = jest.fn();

jest.mock("@/utils/db/db-client", () => ({
  cacheEventsToDatabase: (...args: unknown[]) =>
    cacheEventsToDatabaseMock(...args),
}));

jest.mock("@/utils/nostr/nostr-helper-functions", () => ({
  deleteEvent: (...args: unknown[]) => deleteEventMock(...args),
  finalizeAndSendNostrEvent: (...args: unknown[]) =>
    finalizeAndSendMock(...args),
}));

import {
  deleteReviewReplies,
  fetchReviewReplies,
  publishReviewReply,
} from "../review-replies";

const sellerKey = generateSecretKey();
const SELLER = getPublicKey(sellerKey);
const otherKey = generateSecretKey();
const D = "mug:blue";
const LISTING = { merchantPubkey: SELLER, d: D };
const ALICE = "a".repeat(64);
const BOB = "b".repeat(64);
const RELAYS = ["wss://relay.example"];

let sequence = 0;
const signedReply = (
  reviewer: string,
  overrides: Partial<{ content: string; created_at: number }> = {},
  key: Uint8Array = sellerKey
): NostrEvent =>
  finalizeEvent(
    {
      kind: 1111,
      created_at: overrides.created_at ?? 1000 + ++sequence,
      content: overrides.content ?? `reply ${sequence}`,
      tags: buildReviewReplyTags({
        reviewerPubkey: reviewer,
        reviewEventId: `review-of-${reviewer}`,
        merchantPubkey: SELLER,
        d: D,
      }),
    },
    key
  ) as NostrEvent;

const deletionOf = (ids: string[], key: Uint8Array = sellerKey) =>
  finalizeEvent(
    {
      kind: 5,
      created_at: 5000,
      content: "",
      tags: [...ids.map((id) => ["e", id]), ["k", "1111"]],
    },
    key
  ) as NostrEvent;

const dbReturns = (replies: NostrEvent[]) => {
  (global.fetch as jest.Mock).mockResolvedValue({
    ok: true,
    // Through JSON, like a real answer (no cached verification on them).
    json: async () => JSON.parse(JSON.stringify({ replies })),
  });
};

type Update = { replies: Map<string, any>; done: boolean };

const run = async (
  nostr: { fetch: jest.Mock },
  reviewers: string[] = [ALICE, BOB]
) => {
  const updates: Update[] = [];
  await fetchReviewReplies(
    nostr as any,
    RELAYS,
    LISTING,
    new Set(reviewers),
    (replies, done) => updates.push({ replies, done })
  );
  return updates;
};

describe("fetchReviewReplies", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    cacheEventsToDatabaseMock.mockResolvedValue(undefined);
    global.fetch = jest.fn() as unknown as typeof fetch;
    jest.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    (console.warn as jest.Mock).mockRestore();
  });

  it("asks the DB for this listing only", async () => {
    dbReturns([]);
    await run({ fetch: jest.fn().mockResolvedValue([]) });
    expect(global.fetch).toHaveBeenCalledWith(
      `/api/db/fetch-review-replies?merchantPubkey=${SELLER}&d=mug%3Ablue`
    );
  });

  it("asks relays for the seller's comments on the reviews' addresses, 100 per filter", async () => {
    dbReturns([]);
    const reviewers = Array.from({ length: 150 }, (_, i) =>
      i.toString(16).padStart(64, "0")
    );
    const nostr = { fetch: jest.fn().mockResolvedValue([]) };

    await run(nostr, reviewers);

    expect(nostr.fetch).toHaveBeenCalledTimes(1);
    const [filters, , relays] = nostr.fetch.mock.calls[0];
    expect(relays).toBe(RELAYS);
    expect(filters).toHaveLength(2);
    for (const filter of filters) {
      expect(filter.kinds).toEqual([1111]);
      expect(filter.authors).toEqual([SELLER]);
    }
    expect(filters[0]["#A"]).toHaveLength(100);
    expect(filters[1]["#A"]).toHaveLength(50);
    expect([...filters[0]["#A"], ...filters[1]["#A"]]).toEqual(
      reviewers.map((reviewer) => buildReviewAddress(reviewer, SELLER, D))
    );
  });

  it("reports the DB pass, then the final result", async () => {
    const fromDb = signedReply(ALICE, { content: "from db" });
    dbReturns([fromDb]);
    const fromRelay = signedReply(BOB, { content: "from relay" });
    const nostr = {
      fetch: jest
        .fn()
        .mockResolvedValueOnce([fromRelay])
        .mockResolvedValueOnce([]),
    };

    const updates = await run(nostr);

    expect(updates).toHaveLength(2);
    expect(updates[0]!.done).toBe(false);
    expect([...updates[0]!.replies.keys()]).toEqual([ALICE]);
    expect(updates[1]!.done).toBe(true);
    expect(updates[1]!.replies.get(ALICE).content).toBe("from db");
    expect(updates[1]!.replies.get(BOB).content).toBe("from relay");
  });

  it("drops DB events with a bad signature or by someone else", async () => {
    const good = signedReply(ALICE, { content: "good" });
    const tampered = { ...signedReply(BOB), content: "changed after signing" };
    const byOther = signedReply(BOB, {}, otherKey);
    dbReturns([good, tampered, byOther]);

    const updates = await run({ fetch: jest.fn().mockResolvedValue([]) });

    expect([...updates[0]!.replies.keys()]).toEqual([ALICE]);
    expect([...updates[1]!.replies.keys()]).toEqual([ALICE]);
  });

  it("hides replies the seller deleted, and ignores deletions by others", async () => {
    const deleted = signedReply(ALICE);
    const deletedByOther = signedReply(BOB);
    dbReturns([deleted]);
    const nostr = {
      fetch: jest
        .fn()
        .mockResolvedValueOnce([deletedByOther])
        .mockResolvedValueOnce([
          deletionOf([deleted.id]),
          deletionOf([deletedByOther.id], otherKey),
        ]),
    };

    const updates = await run(nostr);

    const [filters] = nostr.fetch.mock.calls[1];
    expect(filters).toEqual([
      {
        kinds: [5],
        authors: [SELLER],
        "#e": [deleted.id, deletedByOther.id],
      },
    ]);
    // The DB pass can't know about deletions yet.
    expect(updates[0]!.replies.has(ALICE)).toBe(true);
    expect(updates[1]!.replies.has(ALICE)).toBe(false);
    expect(updates[1]!.replies.has(BOB)).toBe(true);
  });

  it("writes back only valid, non-deleted relay replies the DB doesn't have", async () => {
    const inDb = signedReply(ALICE);
    dbReturns([inDb]);
    const relayOnly = signedReply(BOB, { content: "relay only" });
    const relayDeleted = signedReply(BOB, { content: "deleted" });
    const relayForged = signedReply(BOB, {}, otherKey);
    const nostr = {
      fetch: jest
        .fn()
        .mockResolvedValueOnce([inDb, relayOnly, relayDeleted, relayForged])
        .mockResolvedValueOnce([deletionOf([relayDeleted.id])]),
    };

    await run(nostr);

    expect(cacheEventsToDatabaseMock).toHaveBeenCalledTimes(1);
    expect(cacheEventsToDatabaseMock).toHaveBeenCalledWith([relayOnly]);
  });

  it("writes nothing back when the deletions couldn't be checked", async () => {
    dbReturns([]);
    const nostr = {
      fetch: jest
        .fn()
        .mockResolvedValueOnce([signedReply(ALICE)])
        .mockRejectedValueOnce(new Error("relay down")),
    };

    const updates = await run(nostr);

    expect(updates.at(-1)!.done).toBe(true);
    expect(updates.at(-1)!.replies.has(ALICE)).toBe(true);
    expect(cacheEventsToDatabaseMock).not.toHaveBeenCalled();
  });

  it("still runs the relay pass when the DB fails", async () => {
    (global.fetch as jest.Mock).mockRejectedValue(new Error("db down"));
    const nostr = {
      fetch: jest
        .fn()
        .mockResolvedValueOnce([signedReply(ALICE)])
        .mockResolvedValueOnce([]),
    };

    const updates = await run(nostr);

    expect(updates[0]).toEqual({ replies: new Map(), done: false });
    expect(updates[1]!.replies.has(ALICE)).toBe(true);
  });

  it("ends with the DB result when the relay fetch fails", async () => {
    dbReturns([signedReply(ALICE, { content: "from db" })]);
    const nostr = { fetch: jest.fn().mockRejectedValue(new Error("down")) };

    const updates = await run(nostr);

    expect(updates).toHaveLength(2);
    expect(updates[1]!.done).toBe(true);
    expect(updates[1]!.replies.get(ALICE).content).toBe("from db");
    expect(nostr.fetch).toHaveBeenCalledTimes(1);
  });

  it("treats a non-OK DB answer like a failure", async () => {
    (global.fetch as jest.Mock).mockResolvedValue({
      ok: false,
      status: 429,
      json: async () => ({}),
    });
    const updates = await run({ fetch: jest.fn().mockResolvedValue([]) });
    expect(updates.map((update) => update.done)).toEqual([false, true]);
    expect(updates[1]!.replies.size).toBe(0);
  });
});

describe("publishReviewReply", () => {
  beforeEach(() => jest.clearAllMocks());

  it("signs the reply template and returns the signed event", async () => {
    const signed = { id: "signed" };
    finalizeAndSendMock.mockResolvedValue(signed);
    const nostr = {} as any;
    const signer = {} as any;

    await expect(
      publishReviewReply(nostr, signer, {
        review: {
          reviewerPubkey: ALICE,
          eventId: "review-1",
          comment: "",
          ratings: new Map(),
          score: 1,
        },
        merchantPubkey: SELLER,
        d: D,
        content: "  Thanks!  ",
      })
    ).resolves.toBe(signed);

    expect(finalizeAndSendMock).toHaveBeenCalledWith(
      signer,
      nostr,
      expect.objectContaining({
        kind: 1111,
        content: "Thanks!",
        tags: buildReviewReplyTags({
          reviewerPubkey: ALICE,
          reviewEventId: "review-1",
          merchantPubkey: SELLER,
          d: D,
        }),
      })
    );
  });

  it("refuses a review without an event id", async () => {
    await expect(
      publishReviewReply({} as any, {} as any, {
        review: {
          reviewerPubkey: ALICE,
          comment: "",
          ratings: new Map(),
          score: 1,
        },
        merchantPubkey: SELLER,
        d: D,
        content: "Thanks!",
      })
    ).rejects.toThrow("The review has no event id");
    expect(finalizeAndSendMock).not.toHaveBeenCalled();
  });

  it("lets a signer error through", async () => {
    finalizeAndSendMock.mockRejectedValue(new Error("rejected"));
    await expect(
      publishReviewReply({} as any, {} as any, {
        review: {
          reviewerPubkey: ALICE,
          eventId: "review-1",
          comment: "",
          ratings: new Map(),
          score: 1,
        },
        merchantPubkey: SELLER,
        d: D,
        content: "Thanks!",
      })
    ).rejects.toThrow("rejected");
  });
});

describe("deleteReviewReplies", () => {
  beforeEach(() => jest.clearAllMocks());

  it("deletes every id with a kind 5 for kind 1111", async () => {
    deleteEventMock.mockResolvedValue(undefined);
    const nostr = {} as any;
    const signer = {} as any;
    await deleteReviewReplies(nostr, signer, ["r1", "r2"]);
    expect(deleteEventMock).toHaveBeenCalledWith(
      nostr,
      signer,
      ["r1", "r2"],
      1111
    );
  });

  it("does nothing without ids", async () => {
    await deleteReviewReplies({} as any, {} as any, []);
    expect(deleteEventMock).not.toHaveBeenCalled();
  });
});
