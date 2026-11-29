import { Chip } from "@heroui/react";
import { ProfileWithDropdown } from "@/components/utility-components/profile/profile-dropdown";
import { ProductReview, ratingLabel } from "@/utils/parsers/product-reviews";
import VerifiedPurchaseBadge from "./verified-purchase-badge";

type ProductReviewCardProps = {
  review: ProductReview;
  userPubkey?: string;
  isVerified?: boolean;
};

export default function ProductReviewCard({
  review,
  userPubkey,
  isVerified = false,
}: ProductReviewCardProps) {
  const { reviewerPubkey, comment, createdAt, ratings } = review;

  return (
    <div
      data-testid="review-card"
      className="flex flex-col gap-3 rounded-2xl bg-white p-5 shadow-md dark:bg-neutral-900"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <ProfileWithDropdown
            pubkey={reviewerPubkey}
            dropDownKeys={
              reviewerPubkey === userPubkey
                ? ["shop_profile"]
                : ["shop", "inquiry", "copy_npub", "report_profile", "follow"]
            }
          />
          {isVerified && <VerifiedPurchaseBadge />}
        </div>
        {createdAt !== undefined && (
          // leading-11 matches the reviewer row (40px avatar + padding), so
          // the date stays centred on the first line when the badge wraps.
          <span className="shrink-0 text-sm leading-11 text-gray-500 dark:text-gray-400">
            {new Date(createdAt * 1000).toLocaleDateString()}
          </span>
        )}
      </div>
      <div className="flex flex-col gap-2">
        {ratings.size > 0 && (
          <div className="flex flex-wrap gap-2">
            {[...ratings.entries()].map(([category, value]) => (
              <Chip
                key={category}
                size="sm"
                variant="flat"
                color={value === 1 ? "success" : "danger"}
                className="h-auto max-w-full"
                classNames={{ content: "break-words whitespace-normal" }}
              >
                {`${ratingLabel(category)} ${value === 1 ? "👍" : "👎"}`}
              </Chip>
            ))}
          </div>
        )}
        {comment !== "" && (
          <p className="text-light-text dark:text-dark-text break-words whitespace-pre-wrap italic">
            &ldquo;{comment}&rdquo;
          </p>
        )}
      </div>
    </div>
  );
}
