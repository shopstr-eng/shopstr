import { act, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import ProductRatingSummary from "../product-rating-summary";
import { ReviewsContext } from "@/utils/context/context";
import { fetchVerifiedReviewers } from "@/utils/db/verified-reviewers-client";

jest.mock("@/utils/db/verified-reviewers-client", () => ({
  fetchVerifiedReviewers: jest.fn(),
}));

const fetchVerifiedReviewersMock = fetchVerifiedReviewers as jest.Mock;

const SELLER = "seller-pubkey";
const LISTING = "listing-d";

type Entries = string[][];

// A review whose score is exactly `thumb` (only a thumb rating).
const review = (thumb: string): Entries => [
  ["comment", ""],
  ["rating", thumb, "thumb"],
];

const reviewsOf = (...thumbs: string[]) =>
  new Map(thumbs.map((thumb, i) => [`r${i}`, review(thumb)]));

function renderSummary({
  reviews = new Map<string, Entries>(),
  isLoading = false,
  withoutDTag = false,
  sellerHasReviews = true,
}: {
  reviews?: Map<string, Entries>;
  isLoading?: boolean;
  withoutDTag?: boolean;
  sellerHasReviews?: boolean;
} = {}) {
  const productReviewsData = sellerHasReviews
    ? new Map([[SELLER, new Map([[LISTING, reviews]])]])
    : new Map();
  return render(
    <ReviewsContext.Provider
      value={{
        merchantReviewsData: new Map(),
        productReviewsData,
        isLoading,
        updateMerchantReviewsData: jest.fn(),
        updateProductReviewsData: jest.fn(),
      }}
    >
      <ProductRatingSummary
        merchantPubkey={SELLER}
        productDTag={withoutDTag ? undefined : LISTING}
      />
    </ReviewsContext.Provider>
  );
}

const litStars = (container: HTMLElement) =>
  container.querySelectorAll(".text-shopstr-purple").length;

describe("ProductRatingSummary", () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = jest.fn();
    fetchVerifiedReviewersMock.mockReset();
    // Pending by default: the count text stays as it was.
    fetchVerifiedReviewersMock.mockReturnValue(new Promise(() => {}));
  });

  it("shows the stars, the average and the review count", () => {
    const { container } = renderSummary({ reviews: reviewsOf("1", "0.5") });

    // Same math as the reviews section: mean 0.75 × 5 = 3.75.
    expect(screen.getByText("3.8")).toBeInTheDocument();
    expect(screen.getByText("(2 reviews)")).toBeInTheDocument();
    expect(litStars(container)).toBe(4);
    expect(container.querySelectorAll(".text-gray-300")).toHaveLength(1);
  });

  it("lights the stars rounded to the nearest whole star", () => {
    // Mean of [1, 0, 1] is 0.667 → 3.3 stars, 3 lit.
    const { container } = renderSummary({ reviews: reviewsOf("1", "0", "1") });

    expect(screen.getByText("3.3")).toBeInTheDocument();
    expect(litStars(container)).toBe(3);
  });

  it("uses the singular for one review", () => {
    renderSummary({ reviews: reviewsOf("1") });

    expect(screen.getByText("5.0")).toBeInTheDocument();
    expect(screen.getByText("(1 review)")).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: "Rated 5.0 out of 5 from 1 review. Go to reviews",
      })
    ).toBeInTheDocument();
  });

  it("is a button with a descriptive label", () => {
    renderSummary({ reviews: reviewsOf("1", "0.5") });

    const button = screen.getByRole("button", {
      name: "Rated 3.8 out of 5 from 2 reviews. Go to reviews",
    });
    expect(button).toHaveAttribute("type", "button");
  });

  it("does not show the share of thumbs up", () => {
    renderSummary({ reviews: reviewsOf("1", "0.5") });

    expect(screen.queryByText(/👍/)).not.toBeInTheDocument();
    expect(screen.queryByText(/%/)).not.toBeInTheDocument();
  });

  it("scrolls smoothly to the reviews section on click", () => {
    const section = document.createElement("section");
    section.id = "reviews";
    document.body.appendChild(section);

    renderSummary({ reviews: reviewsOf("1") });
    fireEvent.click(screen.getByRole("button"));

    expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(1);
    expect(
      (Element.prototype.scrollIntoView as jest.Mock).mock.contexts[0]
    ).toBe(section);
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith({
      behavior: "smooth",
      block: "start",
    });

    section.remove();
  });

  it("does not scroll smoothly when the user prefers reduced motion", () => {
    const section = document.createElement("section");
    section.id = "reviews";
    document.body.appendChild(section);
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = jest.fn().mockReturnValue({ matches: true });

    renderSummary({ reviews: reviewsOf("1") });
    fireEvent.click(screen.getByRole("button"));

    expect(window.matchMedia).toHaveBeenCalledWith(
      "(prefers-reduced-motion: reduce)"
    );
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith({
      behavior: "auto",
      block: "start",
    });

    window.matchMedia = originalMatchMedia;
    section.remove();
  });

  it("renders nothing when the product has no reviews", () => {
    const { container } = renderSummary();

    expect(container).toBeEmptyDOMElement();
  });

  it("renders nothing while loading with no reviews yet", () => {
    const { container } = renderSummary({ isLoading: true });

    expect(container).toBeEmptyDOMElement();
  });

  it("renders nothing when the seller has no reviews at all", () => {
    const { container } = renderSummary({ sellerHasReviews: false });

    expect(container).toBeEmptyDOMElement();
  });

  it("renders nothing for a listing without a d tag", () => {
    const { container } = renderSummary({
      reviews: reviewsOf("1"),
      withoutDTag: true,
    });

    expect(container).toBeEmptyDOMElement();
  });

  it("skips reviews without a valid rating", () => {
    const { container } = renderSummary({
      reviews: new Map([["r1", [["comment", "no rating"]]]]),
    });

    expect(container).toBeEmptyDOMElement();
  });

  describe("verified purchases", () => {
    const resolveVerified = (pubkeys: string[]) =>
      fetchVerifiedReviewersMock.mockResolvedValue(new Set(pubkeys));

    it("adds the verified count to the count text and the label", async () => {
      // r0 to r3; r0 and r2 verified, "stranger" has no review here.
      resolveVerified(["r0", "r2", "stranger"]);
      const { container } = renderSummary({
        reviews: reviewsOf("1", "0", "1", "1"),
      });

      expect(
        await screen.findByText("(4 reviews · 2 verified)")
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", {
          name: "Rated 3.8 out of 5 from 4 reviews, 2 from verified purchases. Go to reviews",
        })
      ).toBeInTheDocument();
      // The stars and the number stay on all reviews.
      expect(screen.getByText("3.8")).toBeInTheDocument();
      expect(litStars(container)).toBe(4);
      expect(fetchVerifiedReviewersMock).toHaveBeenCalledWith(
        SELLER,
        LISTING,
        "r0,r1,r2,r3"
      );
    });

    it("uses the singular for one verified purchase", async () => {
      resolveVerified(["r1"]);
      renderSummary({ reviews: reviewsOf("1", "1") });

      expect(
        await screen.findByText("(2 reviews · 1 verified)")
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", {
          name: "Rated 5.0 out of 5 from 2 reviews, 1 from a verified purchase. Go to reviews",
        })
      ).toBeInTheDocument();
    });

    it("keeps the text as it was while the fetch is pending", () => {
      renderSummary({ reviews: reviewsOf("1", "0.5") });

      expect(screen.getByText("(2 reviews)")).toBeInTheDocument();
      expect(
        screen.getByRole("button", {
          name: "Rated 3.8 out of 5 from 2 reviews. Go to reviews",
        })
      ).toBeInTheDocument();
    });

    it("keeps the text as it was with none verified, or after a failure", async () => {
      // The client resolves to an empty set on any failure too.
      resolveVerified([]);
      renderSummary({ reviews: reviewsOf("1", "0.5") });
      await act(async () => {});

      expect(screen.getByText("(2 reviews)")).toBeInTheDocument();
      expect(screen.queryByText(/verified/)).not.toBeInTheDocument();
      expect(
        screen.getByRole("button", {
          name: "Rated 3.8 out of 5 from 2 reviews. Go to reviews",
        })
      ).toBeInTheDocument();
    });

    it("does not fetch without reviews", () => {
      renderSummary();

      expect(fetchVerifiedReviewersMock).not.toHaveBeenCalled();
    });
  });
});
