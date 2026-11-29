import {
  getRatingsByCategory,
  getReviewScore,
} from "./review-parser-functions";

export const INITIAL_VISIBLE_REVIEWS = 3;

// The id of the reviews section on the listing page. The rating summary near
// the title scrolls to it.
export const PRODUCT_REVIEWS_SECTION_ID = "reviews";

// The traits the Shopstr review form asks about, in display order. Other
// categories (from other clients) still show on their review, but are left
// out of the summary.
export const TRAITS = [
  "value",
  "quality",
  "delivery",
  "communication",
] as const;

export const TRAIT_LABELS: Record<string, string> = {
  thumb: "Overall",
  value: "Value",
  quality: "Quality",
  delivery: "Delivery",
  communication: "Communication",
};

export type ProductReview = {
  reviewerPubkey: string;
  // "" when there is no comment entry.
  comment: string;
  // Unix seconds. Undefined for a review added locally right after posting.
  createdAt?: number;
  ratings: Map<string, number>;
  // Between 0 and 1.
  score: number;
};

export type ReviewSortOrder = "newest" | "positive" | "negative";

export type TraitSummary = {
  key: string;
  label: string;
  percent: number;
  count: number;
};

export type ReviewSummary = {
  count: number;
  // Mean review score, between 0 and 1.
  averageScore: number;
  // averageScore on a 5 star scale.
  stars: number;
  // Null when no review has a thumb rating.
  thumbsUpPercent: number | null;
  traits: TraitSummary[];
};

const mean = (values: number[]): number =>
  values.reduce((sum, value) => sum + value, 0) / values.length;

const parseCreatedAt = (raw: string | undefined): number | undefined => {
  if (raw === undefined) return undefined;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : undefined;
};

/**
 * Turns the stored reviews of one product (reviewer pubkey to entries) into a
 * list of reviews. Reviews without a valid rating are skipped.
 */
export const toProductReviews = (
  reviews?: Map<string, string[][]>
): ProductReview[] => {
  if (!reviews) return [];

  const result: ProductReview[] = [];
  for (const [reviewerPubkey, entries] of reviews) {
    const score = getReviewScore(entries);
    if (score === null) continue;

    const comment = entries.find((entry) => entry[0] === "comment")?.[1] ?? "";
    const createdAt = parseCreatedAt(
      entries.find((entry) => entry[0] === "created_at")?.[1]
    );

    result.push({
      reviewerPubkey,
      comment,
      createdAt,
      ratings: getRatingsByCategory(entries),
      score,
    });
  }
  return result;
};

export const summarizeProductReviews = (
  reviews: ProductReview[]
): ReviewSummary => {
  if (reviews.length === 0) {
    return {
      count: 0,
      averageScore: 0,
      stars: 0,
      thumbsUpPercent: null,
      traits: [],
    };
  }

  const averageScore = mean(reviews.map((review) => review.score));

  const thumbs = reviews
    .map((review) => review.ratings.get("thumb"))
    .filter((value): value is number => value !== undefined);

  const traits: TraitSummary[] = [];
  for (const key of TRAITS) {
    const values = reviews
      .map((review) => review.ratings.get(key))
      .filter((value): value is number => value !== undefined);
    if (values.length === 0) continue;
    traits.push({
      key,
      label: TRAIT_LABELS[key]!,
      percent: Math.round(mean(values) * 100),
      count: values.length,
    });
  }

  return {
    count: reviews.length,
    averageScore,
    stars: averageScore * 5,
    thumbsUpPercent: thumbs.length > 0 ? Math.round(mean(thumbs) * 100) : null,
    traits,
  };
};

// Newest first. A review without a date (only the one just posted) comes
// first. Ties go to the reviewer pubkey, so the order never reshuffles.
const compareNewest = (a: ProductReview, b: ProductReview): number => {
  if (a.createdAt !== b.createdAt) {
    if (a.createdAt === undefined) return -1;
    if (b.createdAt === undefined) return 1;
    return b.createdAt - a.createdAt;
  }
  if (a.reviewerPubkey === b.reviewerPubkey) return 0;
  return a.reviewerPubkey < b.reviewerPubkey ? -1 : 1;
};

/** Returns a new sorted array. The input is not changed. */
export const sortProductReviews = (
  reviews: ProductReview[],
  order: ReviewSortOrder
): ProductReview[] => {
  const sorted = [...reviews];
  if (order === "positive") {
    sorted.sort((a, b) => b.score - a.score || compareNewest(a, b));
  } else if (order === "negative") {
    sorted.sort((a, b) => a.score - b.score || compareNewest(a, b));
  } else {
    sorted.sort(compareNewest);
  }
  return sorted;
};
