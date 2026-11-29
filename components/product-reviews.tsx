import { useContext, useMemo, useRef, useState } from "react";
import { Button, Select, SelectItem } from "@heroui/react";
import { ReviewsContext } from "@/utils/context/context";
import { SignerContext } from "@/components/utility-components/nostr-context-provider";
import ShopstrSpinner from "@/components/utility-components/shopstr-spinner";
import ProductReviewCard from "./product-review-card";
import {
  INITIAL_VISIBLE_REVIEWS,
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
  const { pubkey: userPubkey } = useContext(SignerContext);

  const [sortOrder, setSortOrder] = useState<ReviewSortOrder>("newest");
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
  const summary = useMemo(() => summarizeProductReviews(reviews), [reviews]);
  const sortedReviews = useMemo(
    () => sortProductReviews(reviews, sortOrder),
    [reviews, sortOrder]
  );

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
  const litStars = Math.round(summary.stars);
  const countText = `${summary.count} ${
    summary.count === 1 ? "review" : "reviews"
  }`;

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
        <div className="md:sticky md:top-24 md:self-start md:rounded-lg md:border-2 md:border-black md:p-4 md:dark:border-white">
          <div className="flex items-center gap-2">
            <div
              role="img"
              aria-label={`${starsText} out of 5 stars`}
              className="flex gap-0.5 text-xl"
            >
              {Array.from({ length: 5 }).map((_, i) => (
                <span
                  key={i}
                  aria-hidden="true"
                  className={
                    i < litStars
                      ? "text-shopstr-purple dark:text-shopstr-yellow"
                      : "text-gray-300 dark:text-gray-600"
                  }
                >
                  ★
                </span>
              ))}
            </div>
            <span className="text-light-text dark:text-dark-text text-lg font-bold">
              {starsText}
            </span>
          </div>
          <p className="text-light-text dark:text-dark-text mt-1">
            {summary.thumbsUpPercent !== null
              ? `${summary.thumbsUpPercent}% 👍 · ${countText}`
              : countText}
          </p>
          {summary.traits.length > 0 && (
            <ul className="mt-4 space-y-2">
              {summary.traits.map((trait) => (
                <li key={trait.key} className="flex items-center gap-3">
                  <span className="text-light-text dark:text-dark-text w-28 shrink-0 text-sm">
                    {trait.label}
                  </span>
                  <div
                    aria-hidden="true"
                    className="dark:bg-dark-fg h-2 flex-1 overflow-hidden rounded-full bg-gray-300"
                  >
                    <div
                      className="bg-shopstr-purple dark:bg-shopstr-yellow h-full rounded-full"
                      style={{ width: `${trait.percent}%` }}
                    />
                  </div>
                  <span className="text-light-text dark:text-dark-text w-10 shrink-0 text-right text-sm">
                    {`${trait.percent}%`}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div>
          {summary.count >= 2 && (
            <div className="mb-3 flex items-center gap-2 md:justify-end">
              <span className="text-light-text dark:text-dark-text shrink-0 text-sm">
                Sort by
              </span>
              <Select
                aria-label="Sort reviews"
                size="sm"
                className="text-light-text dark:text-dark-text w-full md:w-48"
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
          )}
          <div className="space-y-3">
            {visibleReviews.map((review) => (
              <ProductReviewCard
                key={review.reviewerPubkey}
                review={review}
                userPubkey={userPubkey}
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
                  : `Show all ${summary.count} reviews`}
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
      id="reviews"
      aria-labelledby="product-reviews-heading"
      className="mx-3 mt-4 mb-12 md:mx-6"
    >
      <h2
        id="product-reviews-heading"
        className="text-light-text dark:text-dark-text mb-4 text-2xl font-bold"
      >
        Product reviews
      </h2>
      {content}
    </section>
  );
}
