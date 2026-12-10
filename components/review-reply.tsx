import { useContext, useEffect, useRef, useState } from "react";
import { Button } from "@heroui/react";
import { PencilSquareIcon, TrashIcon } from "@heroicons/react/24/outline";
import {
  NostrContext,
  SignerContext,
} from "@/components/utility-components/nostr-context-provider";
import { ProfileAvatar } from "@/components/utility-components/profile/profile-avatar";
import type { NostrEvent } from "@/utils/types/types";
import type { ProductReview } from "@/utils/parsers/product-reviews";
import {
  displayReplyContent,
  repliedToEarlierVersion,
  ReviewReply as ReviewReplyData,
} from "@/utils/parsers/review-replies";
import { deleteReviewReplies } from "@/utils/nostr/review-replies";
import ReviewReplyComposer, {
  isOffline,
  OFFLINE_ERROR,
} from "./review-reply-composer";

const DELETE_ERROR = "Your reply could not be deleted. Please try again.";

const LINK_BUTTON_CLASSES =
  "text-purple-500 hover:text-purple-700 dark:text-yellow-500 dark:hover:text-yellow-700";

type ReviewReplyProps = {
  reply: ReviewReplyData;
  review: ProductReview;
  merchantPubkey: string;
  productDTag?: string;
  // The viewer is the listing's seller and may edit or delete the reply.
  canManage?: boolean;
  onReplyPublished?: (event: NostrEvent) => void;
  onRepliesDeleted?: (ids: string[]) => void;
  // Focus the block when it appears (right after the seller posted it).
  focusOnMount?: boolean;
};

type View = "show" | "editing" | "confirmingDelete";
type FocusTarget = "block" | "edit" | "delete" | "keep";

/** The seller's reply under a review, with the seller's Edit and Delete. */
export default function ReviewReply({
  reply,
  review,
  merchantPubkey,
  productDTag,
  canManage = false,
  onReplyPublished,
  onRepliesDeleted,
  focusOnMount = false,
}: ReviewReplyProps) {
  const { signer } = useContext(SignerContext);
  const { nostr } = useContext(NostrContext);

  const [view, setView] = useState<View>("show");
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");

  const isMountedRef = useRef(true);
  const isDeletingRef = useRef(false);
  const blockRef = useRef<HTMLDivElement>(null);
  const editButtonRef = useRef<HTMLButtonElement>(null);
  const deleteButtonRef = useRef<HTMLButtonElement>(null);
  const keepButtonRef = useRef<HTMLButtonElement>(null);
  const pendingFocusRef = useRef<FocusTarget | null>(
    focusOnMount ? "block" : null
  );

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  // Moves focus once the view it targets has rendered.
  useEffect(() => {
    const target = pendingFocusRef.current;
    if (!target) return;
    pendingFocusRef.current = null;
    const element = {
      block: blockRef,
      edit: editButtonRef,
      delete: deleteButtonRef,
      keep: keepButtonRef,
    }[target].current;
    element?.focus();
  }, [view]);

  const changeView = (next: View, focus: FocusTarget | null) => {
    pendingFocusRef.current = focus;
    setView(next);
  };

  const showManage = canManage && productDTag !== undefined;
  const date = new Date(reply.createdAt * 1000);

  const confirmDelete = async () => {
    if (isDeletingRef.current) return;
    if (isOffline()) {
      setDeleteError(OFFLINE_ERROR);
      return;
    }
    if (!signer || !nostr) {
      setDeleteError(DELETE_ERROR);
      return;
    }
    isDeletingRef.current = true;
    setIsDeleting(true);
    setDeleteError("");
    const ids = reply.versionIds;
    try {
      await deleteReviewReplies(nostr, signer, ids);
      onRepliesDeleted?.(ids);
    } catch (error) {
      console.error("Failed to delete review reply:", error);
      if (isMountedRef.current) setDeleteError(DELETE_ERROR);
    } finally {
      isDeletingRef.current = false;
      if (isMountedRef.current) setIsDeleting(false);
    }
  };

  return (
    <div
      ref={blockRef}
      tabIndex={-1}
      role="group"
      aria-label="Seller reply"
      data-testid="review-reply"
      className="focus-visible:outline-shopstr-purple dark:focus-visible:outline-shopstr-yellow rounded-xl bg-gray-50 p-3 transition-opacity duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] outline-none focus-visible:outline-2 focus-visible:outline-offset-2 sm:p-4 dark:bg-neutral-800 starting:opacity-0"
    >
      <div className="flex items-start justify-between gap-2">
        <ProfileAvatar
          pubkey={merchantPubkey}
          description="Seller reply"
          avatarSize="sm"
          baseClassname="min-w-0 justify-start"
          descriptionClassname="text-gray-500 dark:text-gray-400"
        />
        <time
          dateTime={date.toISOString()}
          className="shrink-0 text-sm leading-8 text-gray-500 dark:text-gray-400"
        >
          {date.toLocaleDateString()}
        </time>
      </div>

      {view === "editing" && productDTag !== undefined ? (
        <div className="mt-3">
          <ReviewReplyComposer
            review={review}
            merchantPubkey={merchantPubkey}
            productDTag={productDTag}
            initialContent={reply.content}
            previousIds={reply.versionIds}
            onPublished={(event) => {
              onReplyPublished?.(event);
              if (isMountedRef.current) changeView("show", "block");
            }}
            onPreviousDeleted={onRepliesDeleted}
            onCancel={() => changeView("show", "edit")}
          />
        </div>
      ) : (
        <>
          <p className="text-light-text dark:text-dark-text mt-2 text-sm break-words whitespace-pre-wrap">
            {displayReplyContent(reply.content)}
          </p>
          {repliedToEarlierVersion(reply, review) && (
            <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">
              Replied to an earlier version of this review.
            </p>
          )}
          {showManage &&
            (view === "confirmingDelete" ? (
              <div className="mt-3 flex flex-wrap items-center justify-end gap-x-3 gap-y-2">
                <p className="text-light-text dark:text-dark-text mr-auto text-sm">
                  Delete this reply?
                </p>
                <div className="flex gap-2">
                  <Button
                    ref={keepButtonRef}
                    size="sm"
                    variant="light"
                    isDisabled={isDeleting}
                    onPress={() => {
                      setDeleteError("");
                      changeView("show", "delete");
                    }}
                    className="text-light-text dark:text-dark-text"
                  >
                    Keep
                  </Button>
                  <Button
                    size="sm"
                    color="danger"
                    variant="flat"
                    isLoading={isDeleting}
                    onPress={confirmDelete}
                  >
                    Delete
                  </Button>
                </div>
              </div>
            ) : (
              <div className="mt-2 -mr-2 flex justify-end gap-1">
                <Button
                  ref={editButtonRef}
                  size="sm"
                  variant="light"
                  startContent={
                    <PencilSquareIcon aria-hidden="true" className="h-4 w-4" />
                  }
                  onPress={() => changeView("editing", null)}
                  className={LINK_BUTTON_CLASSES}
                >
                  Edit
                </Button>
                <Button
                  ref={deleteButtonRef}
                  size="sm"
                  variant="light"
                  startContent={
                    <TrashIcon aria-hidden="true" className="h-4 w-4" />
                  }
                  onPress={() => changeView("confirmingDelete", "keep")}
                  className="text-red-600 dark:text-red-400"
                >
                  Delete
                </Button>
              </div>
            ))}
          {deleteError !== "" && (
            <p role="alert" className="mt-2 text-sm text-red-500">
              {deleteError}
            </p>
          )}
        </>
      )}
    </div>
  );
}
