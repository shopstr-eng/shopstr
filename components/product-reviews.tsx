import { useContext, useMemo, useRef, useState } from "react";
import { Button, Select, SelectItem } from "@heroui/react";
import { CheckBadgeIcon } from "@heroicons/react/24/outline";
import { ReviewsContext } from "@/utils/context/context";
import { SignerContext } from "@/components/utility-components/nostr-context-provider";
import ShopstrSpinner from "@/components/utility-components/shopstr-spinner";
import ReviewStars from "@/components/utility-components/review-stars";
import ProductReviewCard from "./product-review-card";
import ProductReviewFilter from "./product-review-filter";
import { useVerifiedReviewers } from "@/components/hooks/use-verified-reviewers";
import { useReviewReplies } from "@/components/hooks/use-review-replies";
import {
  filterVerifiedReviews,
  INITIAL_VISIBLE_REVIEWS,
  PRODUCT_REVIEWS_SECTION_ID,
  ReviewFilter,
  ReviewSortOrder,
  sortProductReviews,
  summarizeProductReviews,
  toProductReviews,
} from "@/utils/parsers/product-reviews";

type ProductReviewsProps = {
  merchantPubkey: string;
  productDTag?: string;
};

const SORT_OPTIONS: { key: ReviewSortOrder; label: string }[] = [
  { key: "newest", label: "Newest" },
  { key: "positive", label: "Most positive" },
  { key: "negative", label: "Most negative" },
];

const isSortOrder = (value: string): value is ReviewSortOrder =>
  SORT_OPTIONS.some((option) => option.key === value);

export default function ProductReviews({
  merchantPubkey,
  productDTag,
}: ProductReviewsProps) {
  const { productReviewsData, isLoading } = useContext(ReviewsContext);
  const { pubkey: userPubkey, signer } = useContext(SignerContext);

  const [sortOrder, setSortOrder] = useState<ReviewSortOrder>("newest");
  const [filter, setFilter] = useState<ReviewFilter>("all");
  const [isExpanded, setIsExpanded] = useState(false);
  const sectionRef = useRef<HTMLElement>(null);

  const reviews = useMemo(
    () =>
      toProductReviews(
        productDTag
          ? productReviewsData.get(merchantPubkey)?.get(productDTag)
          : undefined
      ),
    [productReviewsData, merchantPubkey, productDTag]
  );
  const verifiedReviewers = useVerifiedReviewers(
    merchantPubkey,
    productDTag,
    reviews
  );
  // From the reviews shown, so a pubkey without a review here never counts.
  const verifiedReviews = useMemo(
    () => filterVerifiedReviews(reviews, verifiedReviewers),
    [reviews, verifiedReviewers]
  );
  const verifiedCount = verifiedReviews.length;

  // Seller replies. Who the seller is comes only from the listing's pubkey.
  const { replies, isSettled, addLocalReply, removeLocalReplies } =
    useReviewReplies(merchantPubkey, productDTag, reviews);
  const isSeller =
    Boolean(signer) && !!userPubkey && userPubkey === merchantPubkey;

  // The verified list became empty (a later fetch failed or found none):
  // fall back to all reviews for good, instead of jumping back later.
  if (filter === "verified" && verifiedCount === 0) {
    setFilter("all");
    setIsExpanded(false);
  }
  const isVerifiedOnly = filter === "verified" && verifiedCount > 0;
  const shownReviews = isVerifiedOnly ? verifiedReviews : reviews;

  // The summary box describes the reviews in the list.
  const summary = useMemo(
    () => summarizeProductReviews(shownReviews),
    [shownReviews]
  );
  const sortedReviews = useMemo(
    () => sortProductReviews(shownReviews, sortOrder),
    [shownReviews, sortOrder]
  );

  const changeFilter = (next: ReviewFilter) => {
    setFilter(next);
    setIsExpanded(false);
  };

  const visibleReviews = isExpanded
    ? sortedReviews
    : sortedReviews.slice(0, INITIAL_VISIBLE_REVIEWS);

  const toggleExpanded = () => {
    if (isExpanded) {
      setIsExpanded(false);
      sectionRef.current?.scrollIntoView({ block: "start" });
    } else {
      setIsExpanded(true);
    }
  };

  const starsText = summary.stars.toFixed(1);
  const countText = `${summary.count} ${
    summary.count === 1 ? "review" : "reviews"
  }`;

  // Based on all reviews, so the heading row doesn't change when filtering.
  const sortControl =
    reviews.length >= 2 ? (
      <div className="flex items-center gap-2">
        <span className="text-light-text dark:text-dark-text shrink-0 text-sm">
          Sort by
        </span>
        <Select
          aria-label="Sort reviews"
          size="sm"
          className="text-light-text dark:text-dark-text w-48"
          selectedKeys={[sortOrder]}
          disallowEmptySelection
          onChange={(event) => {
            if (isSortOrder(event.target.value)) {
              setSortOrder(event.target.value);
            }
          }}
        >
          {SORT_OPTIONS.map((option) => (
            <SelectItem key={option.key}>{option.label}</SelectItem>
          ))}
        </Select>
      </div>
    ) : null;

  let content;
  if (reviews.length === 0) {
    content = isLoading ? (
      <div className="flex min-h-[8rem] items-center justify-center">
        <ShopstrSpinner />
      </div>
    ) : (
      <div className="bg-light-fg dark:bg-dark-fg rounded-lg p-6 text-center">
        <p className="text-light-text dark:text-dark-text">No reviews yet</p>
      </div>
    );
  } else {
    content = (
      <div className="grid grid-cols-1 gap-6 md:grid-cols-[minmax(240px,1fr)_2fr] md:gap-8">
        <div className="md:sticky md:top-24 md:self-start md:rounded-2xl md:bg-white md:p-5 md:shadow-md md:dark:bg-neutral-900">
          <div className="flex items-center gap-2">
            <ReviewStars
              stars={summary.stars}
              label={`${starsText} out of 5 stars`}
              className="text-xl"
            />
            <span className="text-light-text dark:text-dark-text text-lg font-bold">
              {starsText}
            </span>
          </div>
          <p className="text-light-text dark:text-dark-text mt-1">
            {summary.thumbsUpPercent !== null
              ? `${summary.thumbsUpPercent}% 👍 · ${countText}`
              : countText}
          </p>
          {verifiedCount > 0 && (
            <p className="mt-1 flex items-center gap-1 text-sm text-gray-500 transition-opacity duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] dark:text-gray-400 starting:opacity-0">
              <CheckBadgeIcon
                aria-hidden="true"
                className="text-shopstr-purple dark:text-shopstr-yellow h-4 w-4 shrink-0"
              />
              {isVerifiedOnly
                ? "Verified purchases only"
                : `${verifiedCount} verified ${
                    verifiedCount === 1 ? "purchase" : "purchases"
                  }`}
            </p>
          )}
          {summary.traits.length > 0 && (
            <ul className="mt-4 space-y-2">
              {summary.traits.map((trait) => (
                <li key={trait.key} className="flex items-center gap-3">
                  <span className="text-light-text dark:text-dark-text w-24 shrink-0 text-sm">
                    {trait.label}
                  </span>
                  <div
                    aria-hidden="true"
                    className="h-2 flex-1 overflow-hidden rounded-full bg-gray-200 dark:bg-neutral-700"
                  >
                    <div
                      className="bg-shopstr-purple dark:bg-shopstr-yellow h-full rounded-full"
                      style={{ width: `${trait.percent}%` }}
                    />
                  </div>
                  <span className="text-light-text dark:text-dark-text w-[4.5rem] shrink-0 text-right text-sm whitespace-nowrap tabular-nums">
                    {`${trait.percent}%`}
                    <span className="text-gray-500 dark:text-gray-400">{` · ${trait.count}`}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div>
          <div className="space-y-3">
            {visibleReviews.map((review) => (
              <ProductReviewCard
                key={review.reviewerPubkey}
                review={review}
                userPubkey={userPubkey}
                isVerified={verifiedReviewers.has(review.reviewerPubkey)}
                reply={replies.get(review.reviewerPubkey)}
                merchantPubkey={merchantPubkey}
                productDTag={productDTag}
                canReply={isSeller && isSettled}
                onReplyPublished={addLocalReply}
                onRepliesDeleted={removeLocalReplies}
              />
            ))}
          </div>
          {summary.count > INITIAL_VISIBLE_REVIEWS && (
            <div className="mt-4 flex justify-center">
              <Button
                variant="light"
                className="text-purple-500 hover:text-purple-700 dark:text-yellow-500 dark:hover:text-yellow-700"
                onPress={toggleExpanded}
              >
                {isExpanded
                  ? "Show fewer"
                  : `Show all ${summary.count} ${
                      isVerifiedOnly ? "verified reviews" : "reviews"
                    }`}
              </Button>
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <section
      ref={sectionRef}
      id={PRODUCT_REVIEWS_SECTION_ID}
      aria-labelledby="product-reviews-heading"
      className="mx-3 mt-4 mb-12 scroll-mt-24 md:mx-6"
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2
          id="product-reviews-heading"
          className="text-light-text dark:text-dark-text text-2xl font-bold"
        >
          Product reviews
        </h2>
        {(verifiedCount > 0 || sortControl) && (
          <div className="flex w-full flex-wrap items-center gap-3 sm:w-auto">
            {verifiedCount > 0 && (
              <ProductReviewFilter
                value={isVerifiedOnly ? "verified" : "all"}
                onChange={changeFilter}
              />
            )}
            {sortControl}
          </div>
        )}
      </div>
      {content}
    </section>
  );
}
