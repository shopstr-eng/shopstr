import { fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import ProductReviews from "../product-reviews";
import { ReviewsContext } from "@/utils/context/context";
import { SignerContext } from "@/components/utility-components/nostr-context-provider";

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
  };
});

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

function renderReviews({
  reviews = new Map<string, Entries>(),
  isLoading = false,
  withoutDTag = false,
  userPubkey = "viewer",
  sellerHasReviews = true,
}: {
  reviews?: Map<string, Entries>;
  isLoading?: boolean;
  withoutDTag?: boolean;
  userPubkey?: string;
  sellerHasReviews?: boolean;
} = {}) {
  const productReviewsData = sellerHasReviews
    ? new Map([[SELLER, new Map([[LISTING, reviews]])]])
    : new Map();
  return render(
    <SignerContext.Provider value={{ pubkey: userPubkey } as any}>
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
});
