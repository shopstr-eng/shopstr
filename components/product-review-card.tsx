import { Chip } from "@heroui/react";
import { ProfileWithDropdown } from "@/components/utility-components/profile/profile-dropdown";
import { ProductReview } from "@/utils/parsers/product-reviews";

type ProductReviewCardProps = {
  review: ProductReview;
  userPubkey?: string;
};

// "thumb" is the overall rating; other categories are shown capitalized.
const ratingLabel = (category: string) =>
  category === "thumb"
    ? "Overall"
    : category.charAt(0).toUpperCase() + category.slice(1);

export default function ProductReviewCard({
  review,
  userPubkey,
}: ProductReviewCardProps) {
  const { reviewerPubkey, comment, createdAt, ratings } = review;

  return (
    <div
      data-testid="review-card"
      className="flex flex-col gap-3 rounded-2xl bg-white p-5 shadow-md dark:bg-neutral-900"
    >
      <div className="flex items-center justify-between gap-2">
        <ProfileWithDropdown
          pubkey={reviewerPubkey}
          dropDownKeys={
            reviewerPubkey === userPubkey
              ? ["shop_profile"]
              : ["shop", "inquiry", "copy_npub", "report_profile", "follow"]
          }
        />
        {createdAt !== undefined && (
          <span className="shrink-0 text-sm text-gray-500">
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
