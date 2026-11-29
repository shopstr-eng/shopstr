import { Chip } from "@heroui/react";
import { ProfileWithDropdown } from "@/components/utility-components/profile/profile-dropdown";
import { ProductReview } from "@/utils/parsers/product-reviews";

type ProductReviewCardProps = {
  review: ProductReview;
  userPubkey?: string;
};

export default function ProductReviewCard({
  review,
  userPubkey,
}: ProductReviewCardProps) {
  const { reviewerPubkey, comment, createdAt, ratings } = review;

  return (
    <div className="rounded-lg border-2 border-black p-3 dark:border-white">
      <div className="mb-2 flex items-center justify-between gap-2">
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
      <div className="flex flex-col">
        {ratings.size > 0 && (
          <div className="mb-1 flex flex-wrap gap-2">
            {[...ratings.entries()].map(([category, value]) => (
              <Chip
                key={category}
                className={`text-light-text dark:text-dark-text h-auto max-w-full ${
                  value === 1 ? "bg-green-500" : "bg-red-500"
                }`}
                classNames={{ content: "break-words whitespace-normal" }}
              >
                {`${category === "thumb" ? "overall" : category}: ${
                  value === 1 ? "👍" : "👎"
                }`}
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
