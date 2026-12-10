import { useEffect, useRef, useState } from "react";
import { Button, Chip } from "@heroui/react";
import { ChatBubbleLeftIcon } from "@heroicons/react/24/outline";
import { ProfileWithDropdown } from "@/components/utility-components/profile/profile-dropdown";
import {
  isThumbUp,
  ProductReview,
  ratingLabel,
} from "@/utils/parsers/product-reviews";
import type { ReviewReply as ReviewReplyData } from "@/utils/parsers/review-replies";
import type { NostrEvent } from "@/utils/types/types";
import VerifiedPurchaseBadge from "./verified-purchase-badge";
import ReviewReply from "./review-reply";
import ReviewReplyComposer from "./review-reply-composer";

type ProductReviewCardProps = {
  review: ProductReview;
  userPubkey?: string;
  isVerified?: boolean;
  // The listing seller's reply to this review, if any.
  reply?: ReviewReplyData;
  // The listing's pubkey and d tag. The seller is always the listing's
  // pubkey, never a tag of the reply.
  merchantPubkey?: string;
  productDTag?: string;
  // The viewer is the listing's seller and the replies have loaded.
  canReply?: boolean;
  onReplyPublished?: (event: NostrEvent) => void;
  onRepliesDeleted?: (ids: string[]) => void;
};

export default function ProductReviewCard({
  review,
  userPubkey,
  isVerified = false,
  reply,
  merchantPubkey,
  productDTag,
  canReply = false,
  onReplyPublished,
  onRepliesDeleted,
}: ProductReviewCardProps) {
  const { reviewerPubkey, comment, createdAt, ratings } = review;

  const [isComposing, setIsComposing] = useState(false);
  const [focusNewReply, setFocusNewReply] = useState(false);
  const replyButtonRef = useRef<HTMLButtonElement>(null);
  // Set when the Reply button should get focus once it renders again
  // (after Cancel, or after the reply was deleted).
  const restoreFocusRef = useRef(false);

  useEffect(() => {
    if (!restoreFocusRef.current || isComposing || reply) return;
    restoreFocusRef.current = false;
    replyButtonRef.current?.focus();
  }, [isComposing, reply]);

  const canStartReply =
    canReply &&
    !reply &&
    merchantPubkey !== undefined &&
    productDTag !== undefined &&
    review.eventId !== undefined;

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
                color={isThumbUp(value) ? "success" : "danger"}
                className="h-auto max-w-full"
                classNames={{ content: "break-words whitespace-normal" }}
              >
                {`${ratingLabel(category)} ${isThumbUp(value) ? "👍" : "👎"}`}
              </Chip>
            ))}
          </div>
        )}
        {comment !== "" && (
          <p className="text-light-text dark:text-dark-text break-words whitespace-pre-wrap italic">
            &ldquo;{comment}&rdquo;
          </p>
        )}
        {canStartReply &&
          (isComposing ? (
            <div className="mt-1">
              <ReviewReplyComposer
                review={review}
                merchantPubkey={merchantPubkey}
                productDTag={productDTag}
                onPublished={(event) => {
                  setFocusNewReply(true);
                  setIsComposing(false);
                  onReplyPublished?.(event);
                }}
                onCancel={() => {
                  restoreFocusRef.current = true;
                  setIsComposing(false);
                }}
              />
            </div>
          ) : (
            <Button
              ref={replyButtonRef}
              size="sm"
              variant="light"
              aria-label="Reply to this review"
              startContent={
                <ChatBubbleLeftIcon aria-hidden="true" className="h-4 w-4" />
              }
              onPress={() => setIsComposing(true)}
              className="-ml-3 self-start text-purple-500 hover:text-purple-700 dark:text-yellow-500 dark:hover:text-yellow-700"
            >
              Reply
            </Button>
          ))}
      </div>
      {reply && merchantPubkey !== undefined && (
        <ReviewReply
          reply={reply}
          review={review}
          merchantPubkey={merchantPubkey}
          productDTag={productDTag}
          canManage={canReply}
          onReplyPublished={onReplyPublished}
          onRepliesDeleted={(ids) => {
            restoreFocusRef.current = true;
            onRepliesDeleted?.(ids);
          }}
          focusOnMount={focusNewReply}
        />
      )}
    </div>
  );
}
