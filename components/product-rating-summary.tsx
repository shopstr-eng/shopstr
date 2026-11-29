import { useContext, useMemo } from "react";
import { ReviewsContext } from "@/utils/context/context";
import ReviewStars from "@/components/utility-components/review-stars";
import {
  PRODUCT_REVIEWS_SECTION_ID,
  summarizeProductReviews,
  toProductReviews,
} from "@/utils/parsers/product-reviews";

type ProductRatingSummaryProps = {
  merchantPubkey: string;
  productDTag?: string;
};

const scrollToReviews = () => {
  const prefersReducedMotion =
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  document.getElementById(PRODUCT_REVIEWS_SECTION_ID)?.scrollIntoView({
    behavior: prefersReducedMotion ? "auto" : "smooth",
    block: "start",
  });
};

/**
 * The average rating shown near the listing title. Uses the same summary as
 * the reviews section, so both always show the same number. Renders nothing
 * when the product has no reviews.
 */
export default function ProductRatingSummary({
  merchantPubkey,
  productDTag,
}: ProductRatingSummaryProps) {
  const { productReviewsData } = useContext(ReviewsContext);

  const summary = useMemo(
    () =>
      summarizeProductReviews(
        toProductReviews(
          productDTag
            ? productReviewsData.get(merchantPubkey)?.get(productDTag)
            : undefined
        )
      ),
    [productReviewsData, merchantPubkey, productDTag]
  );

  if (summary.count === 0) return null;

  const starsText = summary.stars.toFixed(1);
  const countText = `${summary.count} ${
    summary.count === 1 ? "review" : "reviews"
  }`;

  return (
    <button
      type="button"
      onClick={scrollToReviews}
      aria-label={`Rated ${starsText} out of 5 from ${countText}. Go to reviews`}
      className="group mt-2 flex flex-wrap items-center gap-x-2 text-left"
    >
      <ReviewStars stars={summary.stars} className="text-lg" />
      <span className="text-light-text dark:text-dark-text font-bold">
        {starsText}
      </span>
      <span className="text-sm text-purple-500 group-hover:text-purple-700 group-hover:underline dark:text-yellow-500 dark:group-hover:text-yellow-700">
        {`(${countText})`}
      </span>
    </button>
  );
}
