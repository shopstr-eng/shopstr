import { act, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import ProductReviews from "../product-reviews";
import { fetchVerifiedReviewers } from "@/utils/db/verified-reviewers-client";
import { ReviewsContext } from "@/utils/context/context";
import { SignerContext } from "@/components/utility-components/nostr-context-provider";
import { useReviewReplies } from "@/components/hooks/use-review-replies";
import type { ReviewReply } from "@/utils/parsers/review-replies";

jest.mock("@heroui/react", () => {
  const React = require("react");
  return {
    Button: ({ children, onPress }: any) =>
      React.createElement("button", { onClick: onPress }, children),
    Chip: ({ children }: any) =>
      React.createElement("span", { "data-testid": "chip" }, children),
    Select: ({ children, selectedKeys, onChange, ...props }: any) => {
      const options: any[] = [];
      React.Children.forEach(children, (child: any) => {
        options.push(
          React.createElement(
            "option",
            { key: child.key, value: child.key },
            child.props.children
          )
        );
      });
      return React.createElement(
        "select",
        {
          "aria-label": props["aria-label"],
          value: [...selectedKeys][0],
          onChange,
        },
        options
      );
    },
    SelectItem: () => null,
    Tooltip: ({ children, content }: any) =>
      React.createElement(
        React.Fragment,
        null,
        children,
        React.createElement("div", { role: "tooltip" }, content)
      ),
  };
});

jest.mock("@/utils/db/verified-reviewers-client", () => ({
  fetchVerifiedReviewers: jest.fn(),
}));

const fetchVerifiedReviewersMock = fetchVerifiedReviewers as jest.Mock;

jest.mock("@/components/hooks/use-review-replies", () => ({
  useReviewReplies: jest.fn(),
}));

const useReviewRepliesMock = useReviewReplies as jest.Mock;

jest.mock("@/components/utility-components/profile/profile-avatar", () => ({
  ProfileAvatar: ({ pubkey }: { pubkey: string }) => (
    <div data-testid="reply-author" data-pubkey={pubkey} />
  ),
}));

jest.mock("@/components/utility-components/profile/profile-dropdown", () => ({
  ProfileWithDropdown: ({
    pubkey,
    dropDownKeys,
  }: {
    pubkey: string;
    dropDownKeys: string[];
  }) => (
    <div
      data-testid="reviewer"
      data-pubkey={pubkey}
      data-keys={dropDownKeys.join(",")}
    />
  ),
}));

jest.mock("@/components/utility-components/shopstr-spinner", () => ({
  __esModule: true,
  default: () => <div data-testid="shopstr-spinner" />,
}));

const SELLER = "seller-pubkey";
const LISTING = "listing-d";

type Entries = string[][];

const review = ({
  comment = "",
  createdAt,
  thumb = "1",
  traits = {},
}: {
  comment?: string;
  createdAt?: number;
  thumb?: string;
  traits?: Record<string, string>;
}): Entries => [
  ["comment", comment],
  ...(createdAt !== undefined ? [["created_at", String(createdAt)]] : []),
  ["rating", thumb, "thumb"],
  ...Object.entries(traits).map(([category, value]) => [
    "rating",
    value,
    category,
  ]),
];

type RenderOptions = {
  reviews?: Map<string, Entries>;
  isLoading?: boolean;
  withoutDTag?: boolean;
  userPubkey?: string;
  sellerHasReviews?: boolean;
  withSigner?: boolean;
};

function reviewsTree({
  reviews = new Map<string, Entries>(),
  isLoading = false,
  withoutDTag = false,
  userPubkey = "viewer",
  sellerHasReviews = true,
  withSigner = true,
}: RenderOptions = {}) {
  const productReviewsData = sellerHasReviews
    ? new Map([[SELLER, new Map([[LISTING, reviews]])]])
    : new Map();
  return (
    <SignerContext.Provider
      value={{ pubkey: userPubkey, signer: withSigner ? {} : undefined } as any}
    >
      <ReviewsContext.Provider
        value={{
          merchantReviewsData: new Map(),
          productReviewsData,
          isLoading,
          updateMerchantReviewsData: jest.fn(),
          updateProductReviewsData: jest.fn(),
        }}
      >
        <ProductReviews
          merchantPubkey={SELLER}
          productDTag={withoutDTag ? undefined : LISTING}
        />
      </ReviewsContext.Provider>
    </SignerContext.Provider>
  );
}

function renderReviews(options: RenderOptions = {}) {
  return render(reviewsTree(options));
}

const reviewerOrder = () =>
  screen
    .queryAllByTestId("reviewer")
    .map((element) => element.getAttribute("data-pubkey"));

const fiveReviews = () =>
  new Map<string, Entries>([
    ["r1", review({ createdAt: 100, thumb: "1", comment: "first" })],
    ["r2", review({ createdAt: 500, thumb: "0", comment: "second" })],
    ["r3", review({ createdAt: 300, thumb: "1", comment: "third" })],
    ["r4", review({ createdAt: 200, thumb: "0", comment: "fourth" })],
    ["r5", review({ createdAt: 400, thumb: "1", comment: "fifth" })],
  ]);

describe("ProductReviews", () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = jest.fn();
    fetchVerifiedReviewersMock.mockReset();
    // Pending by default, so tests that don't care see no badge and no
    // late state update.
    fetchVerifiedReviewersMock.mockReturnValue(new Promise(() => {}));
    useReviewRepliesMock.mockReset();
    useReviewRepliesMock.mockReturnValue({
      replies: new Map(),
      isSettled: true,
      addLocalReply: jest.fn(),
      removeLocalReplies: jest.fn(),
    });
  });

  // Other clients and the MCP publish_review tool can send values between
  // 0 and 1, not only Shopstr's own 0 or 1.
  it("shows a fractional rating on the side it leans to", () => {
    renderReviews({
      reviews: new Map([
        [
          "r1",
          review({
            thumb: "0.8",
            traits: { quality: "0.5", value: "0.49" },
          }),
        ],
      ]),
    });

    expect(screen.getByText("Overall 👍")).toBeInTheDocument();
    expect(screen.getByText("Quality 👍")).toBeInTheDocument();
    expect(screen.getByText("Value 👎")).toBeInTheDocument();
  });

  it("shows the spinner while loading with no reviews yet", () => {
    renderReviews({ isLoading: true });

    expect(
      screen.getByRole("heading", { name: "Product reviews" })
    ).toBeInTheDocument();
    expect(screen.getByTestId("shopstr-spinner")).toBeInTheDocument();
    expect(screen.queryByText("No reviews yet")).not.toBeInTheDocument();
  });

  it("has a stable id with a scroll margin for the fixed navbar", () => {
    renderReviews({ isLoading: false });

    const section = screen.getByRole("region", { name: "Product reviews" });
    expect(section).toHaveAttribute("id", "reviews");
    expect(section).toHaveClass("scroll-mt-24");
  });

  it("shows the empty state once loading is done", () => {
    renderReviews({ isLoading: false });

    expect(screen.getByText("No reviews yet")).toBeInTheDocument();
    expect(screen.queryByTestId("shopstr-spinner")).not.toBeInTheDocument();
  });

  it("shows the empty state when the seller has no reviews at all", () => {
    renderReviews({ sellerHasReviews: false });

    expect(screen.getByText("No reviews yet")).toBeInTheDocument();
  });

  it("shows the empty state for a listing without a d tag", () => {
    renderReviews({
      reviews: new Map([["r1", review({ createdAt: 100 })]]),
      withoutDTag: true,
    });

    expect(screen.getByText("No reviews yet")).toBeInTheDocument();
    expect(screen.queryByTestId("reviewer")).not.toBeInTheDocument();
  });

  it("shows reviews that are already loaded while relays are still loading", () => {
    renderReviews({
      reviews: new Map([["r1", review({ createdAt: 100 })]]),
      isLoading: true,
    });

    expect(screen.queryByTestId("shopstr-spinner")).not.toBeInTheDocument();
    expect(reviewerOrder()).toEqual(["r1"]);
  });

  it("shows a single review without a sort control or Show all button", () => {
    renderReviews({
      reviews: new Map([["r1", review({ createdAt: 100 })]]),
    });

    expect(screen.getByText("100% 👍 · 1 review")).toBeInTheDocument();
    expect(
      screen.getByRole("img", { name: "5.0 out of 5 stars" })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("combobox", { name: "Sort reviews" })
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("shows 3 reviews, then all of them, then 3 again", () => {
    renderReviews({ reviews: fiveReviews() });

    expect(reviewerOrder()).toEqual(["r2", "r5", "r3"]);

    fireEvent.click(screen.getByRole("button", { name: "Show all 5 reviews" }));
    expect(reviewerOrder()).toEqual(["r2", "r5", "r3", "r4", "r1"]);

    fireEvent.click(screen.getByRole("button", { name: "Show fewer" }));
    expect(reviewerOrder()).toEqual(["r2", "r5", "r3"]);
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith({
      block: "start",
    });
  });

  it("reorders the cards when the sort changes", () => {
    renderReviews({ reviews: fiveReviews() });

    const sort = screen.getByRole("combobox", { name: "Sort reviews" });
    expect(sort).toHaveValue("newest");

    fireEvent.change(sort, { target: { value: "negative" } });
    expect(reviewerOrder()).toEqual(["r2", "r4", "r5"]);

    fireEvent.change(sort, { target: { value: "positive" } });
    expect(reviewerOrder()).toEqual(["r5", "r3", "r1"]);
  });

  it("keeps the list expanded when the sort changes", () => {
    renderReviews({ reviews: fiveReviews() });

    fireEvent.click(screen.getByRole("button", { name: "Show all 5 reviews" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Sort reviews" }), {
      target: { value: "positive" },
    });

    expect(reviewerOrder()).toHaveLength(5);
    expect(screen.getByRole("button", { name: "Show fewer" })).toBeVisible();
  });

  it("shows the stars, thumbs up percent, count and trait percents", () => {
    renderReviews({
      reviews: new Map([
        [
          "r1",
          review({
            createdAt: 100,
            thumb: "1",
            traits: { value: "1", quality: "1", sparkle: "1" },
          }),
        ],
        [
          "r2",
          review({
            createdAt: 200,
            thumb: "0",
            traits: { value: "0", quality: "1", accuracy: "1" },
          }),
        ],
      ]),
    });

    // Scores: r1 = 1, r2 = 0 * 0.5 + (2 / 3) * 0.5 = 0.333. Mean 0.667 → 3.3
    // stars.
    expect(
      screen.getByRole("img", { name: "3.3 out of 5 stars" })
    ).toBeInTheDocument();
    expect(screen.getByText("3.3")).toBeInTheDocument();
    expect(screen.getByText("50% 👍 · 2 reviews")).toBeInTheDocument();

    // Each row shows the percent and the number of reviews that rated it.
    const traitRows = screen
      .getAllByRole("listitem")
      .map((row) => row.textContent);
    expect(traitRows).toEqual([
      "Quality100% · 2",
      "As described100% · 1",
      "Value50% · 2",
    ]);

    // Unknown categories still show as a chip on their review.
    expect(screen.getByText("Sparkle 👍")).toBeInTheDocument();
    expect(screen.getByText("As described 👍")).toBeInTheDocument();
  });

  it("hides the thumbs up percent when no review has a thumb", () => {
    renderReviews({
      reviews: new Map([
        [
          "r1",
          [
            ["comment", ""],
            ["rating", "1", "value"],
          ],
        ],
      ]),
    });

    expect(screen.getByText("1 review")).toBeInTheDocument();
    expect(screen.queryByText(/👍 ·/)).not.toBeInTheDocument();
  });

  it("passes only shop_profile to the viewer's own review", () => {
    renderReviews({
      reviews: new Map([
        ["viewer", review({ createdAt: 200 })],
        ["someone-else", review({ createdAt: 100 })],
      ]),
      userPubkey: "viewer",
    });

    const [own, other] = screen.getAllByTestId("reviewer");
    expect(own).toHaveAttribute("data-keys", "shop_profile");
    expect(other).toHaveAttribute(
      "data-keys",
      "shop,inquiry,copy_npub,report_profile,follow"
    );
  });

  it("renders the comment and date only when they are set", () => {
    const createdAt = 1700000000;
    renderReviews({
      reviews: new Map([
        ["with", review({ createdAt, comment: "Works as described." })],
        [
          "without",
          [
            ["d", `a:30402:${SELLER}:${LISTING}`],
            ["rating", "1", "thumb"],
          ],
        ],
      ]),
    });

    expect(screen.getByText("“Works as described.”")).toBeInTheDocument();
    const date = new Date(createdAt * 1000).toLocaleDateString();
    expect(screen.getAllByText(date)).toHaveLength(1);

    // The optimistic entry (no date) sorts first and has no comment line.
    const [withoutCard] = screen
      .getAllByTestId("reviewer")
      .map((element) => element.closest('[data-testid="review-card"]')!);
    expect(withoutCard!.querySelector("p")).toBeNull();
    expect(withoutCard).not.toHaveTextContent(date);
  });

  describe("verified purchases", () => {
    const resolveVerified = (pubkeys: string[]) =>
      fetchVerifiedReviewersMock.mockResolvedValue(new Set(pubkeys));
    const badgeCards = () =>
      screen
        .queryAllByText("Verified purchase")
        .map((badge) =>
          badge
            .closest('[data-testid="review-card"]')!
            .querySelector('[data-testid="reviewer"]')!
            .getAttribute("data-pubkey")
        );

    it("shows the badge only on the verified reviewers' cards", async () => {
      resolveVerified(["r1", "r3"]);
      renderReviews({ reviews: fiveReviews() });

      expect(
        await screen.findByText("2 verified purchases")
      ).toBeInTheDocument();
      // Visible (newest first): r2, r5, r3.
      expect(badgeCards()).toEqual(["r3"]);
      expect(fetchVerifiedReviewersMock).toHaveBeenCalledWith(
        SELLER,
        LISTING,
        "r1,r2,r3,r4,r5"
      );

      fireEvent.click(screen.getByText("Show all 5 reviews"));
      expect(badgeCards().sort()).toEqual(["r1", "r3"]);
    });

    it("uses the singular for one verified purchase", async () => {
      resolveVerified(["r2"]);
      renderReviews({ reviews: fiveReviews() });

      expect(
        await screen.findByText("1 verified purchase")
      ).toBeInTheDocument();
    });

    it("shows no summary line and no badge when none is verified", async () => {
      resolveVerified([]);
      renderReviews({ reviews: fiveReviews() });

      await act(async () => {});
      expect(screen.queryByText(/verified purchase/)).not.toBeInTheDocument();
      expect(screen.queryByText("Verified purchase")).not.toBeInTheDocument();
    });

    it("does not count a pubkey that has no review here", async () => {
      resolveVerified(["r1", "stranger"]);
      renderReviews({ reviews: fiveReviews() });

      expect(
        await screen.findByText("1 verified purchase")
      ).toBeInTheDocument();
    });

    it("does not fetch without reviews or without a d tag", () => {
      renderReviews();
      renderReviews({ reviews: fiveReviews(), withoutDTag: true });

      expect(fetchVerifiedReviewersMock).not.toHaveBeenCalled();
    });

    it("does not fetch again when sorting or expanding", async () => {
      resolveVerified(["r1"]);
      renderReviews({ reviews: fiveReviews() });
      await screen.findByText("1 verified purchase");

      fireEvent.change(screen.getByLabelText("Sort reviews"), {
        target: { value: "positive" },
      });
      fireEvent.click(screen.getByText("Show all 5 reviews"));

      expect(fetchVerifiedReviewersMock).toHaveBeenCalledTimes(1);
    });

    it("fetches again when a new reviewer appears", async () => {
      resolveVerified(["r1"]);
      const reviews = fiveReviews();
      const { rerender } = renderReviews({ reviews });
      await screen.findByText("1 verified purchase");

      // Same reviewers in a new map: no new fetch.
      rerender(reviewsTree({ reviews: new Map(reviews) }));
      expect(fetchVerifiedReviewersMock).toHaveBeenCalledTimes(1);

      resolveVerified(["r1", "r6"]);
      rerender(
        reviewsTree({
          reviews: new Map([...reviews, ["r6", review({ createdAt: 600 })]]),
        })
      );

      expect(
        await screen.findByText("2 verified purchases")
      ).toBeInTheDocument();
      expect(fetchVerifiedReviewersMock).toHaveBeenCalledTimes(2);
      expect(fetchVerifiedReviewersMock).toHaveBeenLastCalledWith(
        SELLER,
        LISTING,
        "r1,r2,r3,r4,r5,r6"
      );
    });

    it("shows no badge when the fetch fails", async () => {
      // The client resolves to an empty set on any failure.
      resolveVerified([]);
      renderReviews({ reviews: fiveReviews() });

      await act(async () => {});
      expect(screen.queryByText("Verified purchase")).not.toBeInTheDocument();
    });
  });

  describe("verified only filter", () => {
    const resolveVerified = (pubkeys: string[]) =>
      fetchVerifiedReviewersMock.mockResolvedValue(new Set(pubkeys));
    const filterButton = (name: "All reviews" | "Verified only") =>
      screen.getByRole("button", { name });
    const traitRows = () =>
      screen.getAllByRole("listitem").map((row) => row.textContent);

    // v1 to v4 are verified purchases, u1 and u2 are not.
    const mixedReviews = () =>
      new Map<string, Entries>([
        ["v1", review({ createdAt: 600, traits: { quality: "1" } })],
        [
          "v2",
          review({
            createdAt: 500,
            thumb: "0",
            traits: { quality: "0", delivery: "1" },
          }),
        ],
        ["v3", review({ createdAt: 400 })],
        ["v4", review({ createdAt: 300, traits: { quality: "1" } })],
        ["u1", review({ createdAt: 700, thumb: "0", traits: { value: "0" } })],
        ["u2", review({ createdAt: 200, traits: { value: "1" } })],
      ]);
    const VERIFIED = ["v1", "v2", "v3", "v4"];

    it("is hidden while the fetch is pending", () => {
      renderReviews({ reviews: mixedReviews() });

      expect(
        screen.queryByRole("group", { name: "Filter reviews" })
      ).not.toBeInTheDocument();
    });

    it("is hidden when no review is verified", async () => {
      resolveVerified(["stranger"]);
      renderReviews({ reviews: mixedReviews() });
      await act(async () => {});

      expect(
        screen.queryByRole("group", { name: "Filter reviews" })
      ).not.toBeInTheDocument();
    });

    it("shows all reviews by default", async () => {
      resolveVerified(VERIFIED);
      renderReviews({ reviews: mixedReviews() });

      expect(
        await screen.findByRole("group", { name: "Filter reviews" })
      ).toBeInTheDocument();
      expect(filterButton("All reviews")).toHaveAttribute(
        "aria-pressed",
        "true"
      );
      expect(filterButton("Verified only")).toHaveAttribute(
        "aria-pressed",
        "false"
      );
      expect(reviewerOrder()).toEqual(["u1", "v1", "v2"]);
      expect(screen.getByText("67% 👍 · 6 reviews")).toBeInTheDocument();
      expect(screen.getByText("4 verified purchases")).toBeInTheDocument();
      expect(traitRows()).toEqual([
        "Quality67% · 3",
        "Value50% · 2",
        "Delivery100% · 1",
      ]);
      expect(
        screen.getByRole("img", { name: "3.5 out of 5 stars" })
      ).toBeInTheDocument();
    });

    it("filters the list and the summary to verified purchases", async () => {
      resolveVerified(VERIFIED);
      renderReviews({ reviews: mixedReviews() });
      fireEvent.click(
        await screen.findByRole("button", { name: "Verified only" })
      );

      expect(filterButton("Verified only")).toHaveAttribute(
        "aria-pressed",
        "true"
      );
      expect(reviewerOrder()).toEqual(["v1", "v2", "v3"]);
      // Scores: v1 = 1, v2 = 0 * 0.5 + 0.5 * 0.5 = 0.25, v3 = 1, v4 = 1.
      // Mean 0.8125 → 4.1 stars.
      expect(
        screen.getByRole("img", { name: "4.1 out of 5 stars" })
      ).toBeInTheDocument();
      expect(screen.getByText("75% 👍 · 4 reviews")).toBeInTheDocument();
      expect(traitRows()).toEqual(["Quality67% · 3", "Delivery100% · 1"]);
      // The label replaces the count, so 4 is not shown twice.
      expect(screen.getByText("Verified purchases only")).toBeInTheDocument();
      expect(
        screen.queryByText("4 verified purchases")
      ).not.toBeInTheDocument();
      expect(screen.getAllByText("Verified purchase")).toHaveLength(3);

      fireEvent.click(filterButton("All reviews"));
      expect(reviewerOrder()).toEqual(["u1", "v1", "v2"]);
      expect(screen.getByText("67% 👍 · 6 reviews")).toBeInTheDocument();
      expect(screen.getByText("4 verified purchases")).toBeInTheDocument();
    });

    it("sorts and expands the filtered list", async () => {
      resolveVerified(VERIFIED);
      renderReviews({ reviews: mixedReviews() });
      fireEvent.click(
        await screen.findByRole("button", { name: "Verified only" })
      );

      fireEvent.click(
        screen.getByRole("button", { name: "Show all 4 verified reviews" })
      );
      expect(reviewerOrder()).toEqual(["v1", "v2", "v3", "v4"]);

      fireEvent.change(screen.getByRole("combobox", { name: "Sort reviews" }), {
        target: { value: "negative" },
      });
      expect(reviewerOrder()).toEqual(["v2", "v1", "v3", "v4"]);
      expect(fetchVerifiedReviewersMock).toHaveBeenCalledTimes(1);
    });

    it("collapses Show all when switching", async () => {
      resolveVerified(VERIFIED);
      renderReviews({ reviews: mixedReviews() });
      await screen.findByRole("group", { name: "Filter reviews" });

      fireEvent.click(
        screen.getByRole("button", { name: "Show all 6 reviews" })
      );
      expect(reviewerOrder()).toHaveLength(6);

      fireEvent.click(filterButton("Verified only"));
      expect(reviewerOrder()).toEqual(["v1", "v2", "v3"]);
      fireEvent.click(
        screen.getByRole("button", { name: "Show all 4 verified reviews" })
      );
      expect(reviewerOrder()).toHaveLength(4);

      fireEvent.click(filterButton("All reviews"));
      expect(reviewerOrder()).toEqual(["u1", "v1", "v2"]);
      expect(
        screen.getByRole("button", { name: "Show all 6 reviews" })
      ).toBeInTheDocument();
    });

    it("keeps the sort control with a single verified review", async () => {
      resolveVerified(["r1"]);
      renderReviews({ reviews: fiveReviews() });
      fireEvent.click(
        await screen.findByRole("button", { name: "Verified only" })
      );

      expect(reviewerOrder()).toEqual(["r1"]);
      expect(screen.getByText("100% 👍 · 1 review")).toBeInTheDocument();
      expect(
        screen.getByRole("combobox", { name: "Sort reviews" })
      ).toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: /Show all/ })
      ).not.toBeInTheDocument();
    });

    it("falls back to all reviews when the verified list becomes empty", async () => {
      resolveVerified(VERIFIED);
      const reviews = mixedReviews();
      const { rerender } = renderReviews({ reviews });
      fireEvent.click(
        await screen.findByRole("button", { name: "Verified only" })
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Show all 4 verified reviews" })
      );

      // A new review asks again, and that answer is empty (or failed).
      resolveVerified([]);
      const withNew = new Map([...reviews, ["u3", review({ createdAt: 800 })]]);
      rerender(reviewsTree({ reviews: withNew }));
      await act(async () => {});

      expect(
        screen.queryByRole("group", { name: "Filter reviews" })
      ).not.toBeInTheDocument();
      expect(reviewerOrder()).toEqual(["u3", "u1", "v1"]);
      expect(screen.getByText("71% 👍 · 7 reviews")).toBeInTheDocument();
      expect(
        screen.queryByText("Verified purchases only")
      ).not.toBeInTheDocument();

      // A later answer with verified reviewers does not switch back by itself.
      resolveVerified(VERIFIED);
      rerender(
        reviewsTree({
          reviews: new Map([...withNew, ["u4", review({ createdAt: 50 })]]),
        })
      );
      expect(
        await screen.findByRole("group", { name: "Filter reviews" })
      ).toBeInTheDocument();
      expect(filterButton("All reviews")).toHaveAttribute(
        "aria-pressed",
        "true"
      );
      expect(reviewerOrder()).toEqual(["u3", "u1", "v1"]);
    });
  });
  describe("seller replies", () => {
    const withIds = () => {
      const reviews = fiveReviews();
      for (const [pubkey, entries] of reviews) {
        entries.push(["event_id", `review-${pubkey}`]);
      }
      return reviews;
    };
    const replyTo = (reviewer: string, content: string): ReviewReply => ({
      id: `reply-${reviewer}`,
      reviewerPubkey: reviewer,
      content,
      createdAt: 1000,
      repliedToEventId: `review-${reviewer}`,
      versionIds: [`reply-${reviewer}`],
    });
    // Each card's reviewer and the reply text under it.
    const cardsWithReplies = () =>
      screen
        .getAllByTestId("review-card")
        .map((card) => [
          card
            .querySelector("[data-testid=reviewer]")!
            .getAttribute("data-pubkey"),
          card.querySelector("[data-testid=review-reply]")?.textContent ?? "",
        ]);

    it("loads replies for this listing's reviews", () => {
      renderReviews({ reviews: withIds() });
      const [merchant, d, reviews] = useReviewRepliesMock.mock.calls.at(-1)!;
      expect(merchant).toBe(SELLER);
      expect(d).toBe(LISTING);
      expect(reviews.map((r: any) => r.eventId).sort()).toEqual([
        "review-r1",
        "review-r2",
        "review-r3",
        "review-r4",
        "review-r5",
      ]);
    });

    it("shows each reply under its own review, through sort, filter and Show all", async () => {
      fetchVerifiedReviewersMock.mockResolvedValue(new Set(["r3", "r5"]));
      useReviewRepliesMock.mockReturnValue({
        replies: new Map([
          ["r3", replyTo("r3", "reply to third")],
          ["r2", replyTo("r2", "reply to second")],
        ]),
        isSettled: true,
        addLocalReply: jest.fn(),
        removeLocalReplies: jest.fn(),
      });
      renderReviews({ reviews: withIds() });

      const check = () => {
        for (const [reviewer, reply] of cardsWithReplies()) {
          if (reviewer === "r3") expect(reply).toContain("reply to third");
          else if (reviewer === "r2")
            expect(reply).toContain("reply to second");
          else expect(reply).toBe("");
        }
      };
      check();
      fireEvent.change(screen.getByLabelText("Sort reviews"), {
        target: { value: "negative" },
      });
      check();
      fireEvent.click(screen.getByText("Show all 5 reviews"));
      expect(screen.getAllByTestId("review-card")).toHaveLength(5);
      check();
      fireEvent.click(await screen.findByText("Verified only"));
      expect(reviewerOrder().sort()).toEqual(["r3", "r5"]);
      check();
    });

    it("shows Reply to the signed-in seller once replies have loaded", () => {
      renderReviews({ reviews: withIds(), userPubkey: SELLER });
      expect(screen.getAllByText("Reply")).toHaveLength(3);
    });

    it("shows no Reply before the replies have loaded", () => {
      useReviewRepliesMock.mockReturnValue({
        replies: new Map(),
        isSettled: false,
        addLocalReply: jest.fn(),
        removeLocalReplies: jest.fn(),
      });
      renderReviews({ reviews: withIds(), userPubkey: SELLER });
      expect(screen.queryByText("Reply")).not.toBeInTheDocument();
    });

    it("never shows Reply to a buyer or a logged-out viewer", () => {
      const { rerender } = renderReviews({
        reviews: withIds(),
        userPubkey: "r1",
      });
      expect(screen.queryByText("Reply")).not.toBeInTheDocument();
      rerender(
        reviewsTree({ reviews: withIds(), userPubkey: "", withSigner: false })
      );
      expect(screen.queryByText("Reply")).not.toBeInTheDocument();
      // The seller's pubkey without a signer can't reply either.
      rerender(
        reviewsTree({
          reviews: withIds(),
          userPubkey: SELLER,
          withSigner: false,
        })
      );
      expect(screen.queryByText("Reply")).not.toBeInTheDocument();
    });

    it("shows Edit and Delete only to the seller", () => {
      useReviewRepliesMock.mockReturnValue({
        replies: new Map([["r2", replyTo("r2", "reply to second")]]),
        isSettled: true,
        addLocalReply: jest.fn(),
        removeLocalReplies: jest.fn(),
      });
      const { rerender } = renderReviews({ reviews: withIds() });
      expect(screen.getByText("reply to second")).toBeInTheDocument();
      expect(screen.queryByText("Edit")).not.toBeInTheDocument();

      rerender(reviewsTree({ reviews: withIds(), userPubkey: SELLER }));
      expect(screen.getByText("Edit")).toBeInTheDocument();
      expect(screen.getByText("Delete")).toBeInTheDocument();
    });
  });
});
