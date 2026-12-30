import { act, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import type { NostrEvent } from "@/utils/types/types";
import type { ProductReview } from "@/utils/parsers/product-reviews";
import { buildReviewReplyTags } from "@/utils/parsers/review-replies";
import { NostrContext } from "@/components/utility-components/nostr-context-provider";
import { fetchReviewReplies } from "@/utils/nostr/review-replies";
import { useReviewReplies } from "../use-review-replies";

jest.mock("@/utils/nostr/review-replies", () => ({
  fetchReviewReplies: jest.fn(),
}));

const fetchMock = fetchReviewReplies as jest.Mock;

const SELLER = "5".repeat(64);
const ALICE = "a".repeat(64);
const BOB = "b".repeat(64);
const D = "listing";

const reviewBy = (reviewerPubkey: string): ProductReview => ({
  reviewerPubkey,
  comment: "",
  eventId: `review-${reviewerPubkey}`,
  ratings: new Map([["thumb", 1]]),
  score: 1,
});

const replyEvent = (
  id: string,
  reviewer: string,
  created_at: number,
  content = id
): NostrEvent => ({
  id,
  pubkey: SELLER,
  created_at,
  kind: 1111,
  tags: buildReviewReplyTags({
    reviewerPubkey: reviewer,
    reviewEventId: `review-${reviewer}`,
    merchantPubkey: SELLER,
    d: D,
  }),
  content,
  sig: "sig",
});

type HookApi = ReturnType<typeof useReviewReplies>;
let api: HookApi;

function Consumer({
  reviews,
  productDTag = D,
}: {
  reviews: ProductReview[];
  productDTag?: string;
}) {
  api = useReviewReplies(SELLER, productDTag, reviews);
  return (
    <div>
      <p data-testid="settled">{String(api.isSettled)}</p>
      <ul>
        {[...api.replies.values()].map((reply) => (
          <li key={reply.reviewerPubkey} data-testid="reply">
            {`${reply.reviewerPubkey.slice(0, 1)}:${reply.content}`}
          </li>
        ))}
      </ul>
    </div>
  );
}

// The app's NostrManager is one stable object.
const NOSTR = { nostr: {} as any };
const tree = (reviews: ProductReview[], productDTag?: string) => (
  <NostrContext.Provider value={NOSTR}>
    <Consumer reviews={reviews} productDTag={productDTag} />
  </NostrContext.Provider>
);

type OnUpdate = Parameters<typeof fetchReviewReplies>[4];
const lastOnUpdate = (): OnUpdate => fetchMock.mock.calls.at(-1)![4];
const update = (
  events: NostrEvent[],
  done: boolean,
  deletedIds: string[] = []
) =>
  act(() => {
    lastOnUpdate()(new Map(), done, {
      events,
      deletedIds: new Set(deletedIds),
    });
  });

const shown = () =>
  screen.queryAllByTestId("reply").map((item) => item.textContent);

describe("useReviewReplies", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(undefined);
  });

  it("doesn't fetch without reviews or without a d tag", () => {
    const { rerender } = render(tree([]));
    rerender(tree([reviewBy(ALICE)], ""));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fetches once per reviewer set, not on every render", () => {
    const reviews = [reviewBy(ALICE)];
    const { rerender } = render(tree(reviews));
    rerender(tree([...reviews]));
    rerender(tree([reviewBy(ALICE)]));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, , listing, reviewers] = fetchMock.mock.calls[0];
    expect(listing).toEqual({ merchantPubkey: SELLER, d: D });
    expect([...reviewers]).toEqual([ALICE]);

    rerender(tree([reviewBy(BOB), reviewBy(ALICE)]));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect([...fetchMock.mock.calls[1][3]].sort()).toEqual([ALICE, BOB]);
  });

  it("shows the newest reply, and is settled only after the relay pass", () => {
    render(tree([reviewBy(ALICE)]));
    expect(screen.getByTestId("settled")).toHaveTextContent("false");

    update([replyEvent("old", ALICE, 100)], false);
    expect(shown()).toEqual(["a:old"]);
    expect(screen.getByTestId("settled")).toHaveTextContent("false");

    update([replyEvent("new", ALICE, 200)], true);
    expect(shown()).toEqual(["a:new"]);
    expect(screen.getByTestId("settled")).toHaveTextContent("true");
  });

  it("isn't settled again until the fetch for new reviewers ends", () => {
    const { rerender } = render(tree([reviewBy(ALICE)]));
    update([], true);
    expect(screen.getByTestId("settled")).toHaveTextContent("true");

    rerender(tree([reviewBy(ALICE), reviewBy(BOB)]));
    expect(screen.getByTestId("settled")).toHaveTextContent("false");
    update([], true);
    expect(screen.getByTestId("settled")).toHaveTextContent("true");
  });

  it("keeps a local reply when a refetch doesn't have it yet", () => {
    const { rerender } = render(tree([reviewBy(ALICE)]));
    update([], true);

    act(() => api.addLocalReply(replyEvent("local", ALICE, 300)));
    expect(shown()).toEqual(["a:local"]);

    rerender(tree([reviewBy(ALICE), reviewBy(BOB)]));
    update([], false);
    update([], true);
    expect(shown()).toEqual(["a:local"]);
  });

  it("keeps a locally deleted reply hidden when a refetch returns it", () => {
    const { rerender } = render(tree([reviewBy(ALICE)]));
    const reply = replyEvent("reply", ALICE, 100);
    update([reply], true);
    expect(shown()).toEqual(["a:reply"]);

    act(() => api.removeLocalReplies(["reply"]));
    expect(shown()).toEqual([]);

    rerender(tree([reviewBy(ALICE), reviewBy(BOB)]));
    update([reply], true);
    expect(shown()).toEqual([]);
  });

  it("doesn't bring back a reply the deletion pass hid on a refetch's DB pass", () => {
    const { rerender } = render(tree([reviewBy(ALICE)]));
    const reply = replyEvent("reply", ALICE, 100);
    update([reply], true, ["reply"]);
    expect(shown()).toEqual([]);

    rerender(tree([reviewBy(ALICE), reviewBy(BOB)]));
    // The DB still has a copy, and its pass knows no deletions.
    update([reply], false);
    expect(shown()).toEqual([]);
  });

  it("ignores updates of a fetch that was replaced", () => {
    const { rerender } = render(tree([reviewBy(ALICE)]));
    const firstOnUpdate = lastOnUpdate();
    rerender(tree([reviewBy(ALICE), reviewBy(BOB)]));

    act(() => {
      firstOnUpdate(new Map(), true, {
        events: [replyEvent("stale", ALICE, 100)],
        deletedIds: new Set(),
      });
    });
    expect(shown()).toEqual([]);
    expect(screen.getByTestId("settled")).toHaveTextContent("false");
  });

  it("drops a local reply that isn't a valid reply for this listing", () => {
    render(tree([reviewBy(ALICE)]));
    act(() =>
      api.addLocalReply({ ...replyEvent("forged", ALICE, 100), pubkey: BOB })
    );
    expect(shown()).toEqual([]);
  });
});
