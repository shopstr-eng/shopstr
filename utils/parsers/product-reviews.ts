import { getCountedRatings, getReviewScore } from "./review-parser-functions";

export const INITIAL_VISIBLE_REVIEWS = 3;

// The id of the reviews section on the listing page. The rating summary near
// the title scrolls to it.
export const PRODUCT_REVIEWS_SECTION_ID = "reviews";

// The traits the Shopstr review form asks about, in form and display order.
// Other categories (from other clients, or "communication" from the old form)
// still show on their review, but are left out of the summary. The keys are
// published in review events, so they must never be renamed.
export const REVIEW_TRAITS = [
  {
    key: "quality",
    label: "Quality",
    description: "Well made and works as it should",
  },
  {
    key: "accuracy",
    label: "As described",
    description: "Matches the photos and the listing",
  },
  { key: "value", label: "Value", description: "Worth the price" },
  {
    key: "delivery",
    label: "Delivery",
    description: "Arrived on time and in good condition",
  },
] as const;

export type ReviewTraitKey = (typeof REVIEW_TRAITS)[number]["key"];

export const TRAITS: readonly ReviewTraitKey[] = REVIEW_TRAITS.map(
  (trait) => trait.key
);

export const TRAIT_LABELS: Record<string, string> = {
  thumb: "Overall",
  ...Object.fromEntries(REVIEW_TRAITS.map((trait) => [trait.key, trait.label])),
  // Only on reviews from the old form.
  communication: "Communication",
};

// The label of a rating category. Unknown categories are shown with a capital
// first letter.
export const ratingLabel = (category: string): string =>
  TRAIT_LABELS[category] ??
  category.charAt(0).toUpperCase() + category.slice(1);

export type ThumbChoice = "up" | "down";

// Which thumb a stored rating (0 to 1) is shown as. Shopstr's own form only
// publishes 0 or 1, but other clients may send values in between.
export const isThumbUp = (rating: number): boolean => rating >= 0.5;

export type ProductAddress = {
  kind: string;
  merchantPubkey: string;
  // The listing's d tag. It may contain ":".
  d: string;
};

/**
 * Parses a product address "<kind>:<merchantPubkey>:<d>". The d tag is the
 * rest of the address, the same way fetchReviews reads review addresses.
 * Returns undefined when a part is missing.
 */
export const parseProductAddress = (
  address: string | undefined
): ProductAddress | undefined => {
  if (!address) return undefined;
  const [kind, merchantPubkey, ...dParts] = address.split(":");
  const d = dParts.join(":");
  if (!kind || !merchantPubkey || !d) return undefined;
  return { kind, merchantPubkey, d };
};

/**
 * The tags of a review event: the d tag, the overall thumb, then only the
 * rated traits in TRAITS order. A trait that was not rated gets no tag.
 */
export const buildReviewTags = (
  productAddress: string,
  overall: ThumbChoice,
  traits: Partial<Record<ReviewTraitKey, ThumbChoice>>
): string[][] => {
  const tags: string[][] = [
    ["d", `a:${productAddress}`],
    ["rating", overall === "up" ? "1" : "0", "thumb"],
  ];
  for (const key of TRAITS) {
    const choice = traits[key];
    if (choice) tags.push(["rating", choice === "up" ? "1" : "0", key]);
  }
  return tags;
};

/**
 * The score (0 to 1) of the user's own saved review of a product, or
 * undefined when they have none.
 */
export const getOwnReviewScore = (
  productReviewsData: Map<string, Map<string, Map<string, string[][]>>>,
  productAddress: string | undefined,
  userPubkey: string | undefined
): number | undefined => {
  if (!userPubkey) return undefined;
  const address = parseProductAddress(productAddress);
  if (!address) return undefined;
  const entries = productReviewsData
    .get(address.merchantPubkey)
    ?.get(address.d)
    ?.get(userPubkey);
  if (!entries) return undefined;
  return getReviewScore(entries) ?? undefined;
};

export type ProductReview = {
  reviewerPubkey: string;
  // "" when there is no comment entry.
  comment: string;
  // Unix seconds. Undefined for a review added locally right after posting.
  createdAt?: number;
  // The review event's id. Undefined only for entries without one.
  eventId?: string;
  ratings: Map<string, number>;
  // Between 0 and 1.
  score: number;
};

export type ReviewSortOrder = "newest" | "positive" | "negative";

// Which reviews the reviews section shows: all of them, or only those from
// verified purchases.
export type ReviewFilter = "all" | "verified";

/** The reviews whose author is in `verifiedReviewers`, in the same order. */
export const filterVerifiedReviews = (
  reviews: ProductReview[],
  verifiedReviewers: ReadonlySet<string>
): ProductReview[] =>
  reviews.filter((review) => verifiedReviewers.has(review.reviewerPubkey));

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

    const eventId = entries.find((entry) => entry[0] === "event_id")?.[1];

    result.push({
      reviewerPubkey,
      comment,
      createdAt,
      eventId: eventId ? eventId : undefined,
      ratings: getCountedRatings(entries),
      score,
    });
  }
  return result;
};

/**
 * Returns a copy of the stored reviews with the given reviews of one product
 * added. Reviews by other reviewers of that product are kept; a reviewer's
 * earlier review of it is replaced. The input maps are not changed.
 */
export const mergeProductReviewsData = (
  productReviewsData: Map<string, Map<string, Map<string, string[][]>>>,
  merchantPubkey: string,
  productDTag: string,
  reviews: Map<string, string[][]>
): Map<string, Map<string, Map<string, string[][]>>> => {
  const merged = new Map(productReviewsData);
  const products = new Map(productReviewsData.get(merchantPubkey));
  const reviewers = new Map(products.get(productDTag));
  for (const [reviewerPubkey, entries] of reviews) {
    reviewers.set(reviewerPubkey, entries);
  }
  products.set(productDTag, reviewers);
  merged.set(merchantPubkey, products);
  return merged;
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
