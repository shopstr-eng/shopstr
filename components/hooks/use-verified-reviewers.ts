import { useEffect, useMemo, useState } from "react";
import { fetchVerifiedReviewers } from "@/utils/db/verified-reviewers-client";
import type { ProductReview } from "@/utils/parsers/product-reviews";

const NONE: ReadonlySet<string> = new Set();

/**
 * The reviewers of one listing whose purchase the server could verify. Empty
 * while the request is pending, after a failure, and when the listing has no
 * reviews or no d tag. The title summary and the reviews section both use it;
 * the client's cache makes them share one request.
 */
export function useVerifiedReviewers(
  merchantPubkey: string,
  productDTag: string | undefined,
  reviews: ProductReview[]
): ReadonlySet<string> {
  const listingKey = productDTag ? `${merchantPubkey}:${productDTag}` : "";
  const [result, setResult] = useState<{
    listingKey: string;
    verifiedReviewers: ReadonlySet<string>;
  }>({ listingKey: "", verifiedReviewers: NONE });

  // Changes only when the set of reviewers changes (DB pass, relay pass, a
  // just-posted review), so sorting, filtering or expanding never fetches
  // again.
  const reviewerKey = useMemo(
    () =>
      reviews
        .map((review) => review.reviewerPubkey)
        .sort()
        .join(","),
    [reviews]
  );

  useEffect(() => {
    if (!productDTag || reviewerKey === "") return;
    let cancelled = false;
    const key = `${merchantPubkey}:${productDTag}`;
    fetchVerifiedReviewers(merchantPubkey, productDTag, reviewerKey).then(
      (verifiedReviewers) => {
        if (cancelled) return;
        setResult((previous) =>
          previous.listingKey === key &&
          previous.verifiedReviewers.size === 0 &&
          verifiedReviewers.size === 0
            ? previous
            : { listingKey: key, verifiedReviewers }
        );
      }
    );
    return () => {
      cancelled = true;
    };
  }, [merchantPubkey, productDTag, reviewerKey]);

  // A set fetched for another listing (after a client-side navigation) is
  // never returned.
  return listingKey !== "" && result.listingKey === listingKey
    ? result.verifiedReviewers
    : NONE;
}
