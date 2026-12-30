import {
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { Button } from "@heroui/react";
import {
  NostrContext,
  SignerContext,
} from "@/components/utility-components/nostr-context-provider";
import { SHOPSTRBUTTONCLASSNAMES } from "@/utils/STATIC-VARIABLES";
import type { NostrEvent } from "@/utils/types/types";
import type { ProductReview } from "@/utils/parsers/product-reviews";
import { MAX_REPLY_LENGTH } from "@/utils/parsers/review-replies";
import {
  deleteReviewReplies,
  publishReviewReply,
} from "@/utils/nostr/review-replies";

// The counter shows from this many characters.
const COUNTER_FROM = 900;

const EMPTY_ERROR = "Write a reply.";
const TOO_LONG_ERROR = "Keep your reply under 1,000 characters.";
const PUBLISH_ERROR = "Your reply could not be posted. Please try again.";
export const OFFLINE_ERROR = "You're offline. Connect and try again.";

export const isOffline = () =>
  typeof navigator !== "undefined" && navigator.onLine === false;

type ReviewReplyComposerProps = {
  review: ProductReview;
  merchantPubkey: string;
  productDTag: string;
  // Editing: the current reply text, and the ids of the versions it replaces.
  initialContent?: string;
  previousIds?: string[];
  onPublished: (event: NostrEvent) => void;
  // The older versions were deleted (kind 5) after an edit.
  onPreviousDeleted?: (ids: string[]) => void;
  onCancel: () => void;
};

const validate = (text: string): string => {
  const trimmed = text.trim();
  if (trimmed === "") return EMPTY_ERROR;
  if (trimmed.length > MAX_REPLY_LENGTH) return TOO_LONG_ERROR;
  return "";
};

/** The seller's inline reply form, for a new reply and for an edit. */
export default function ReviewReplyComposer({
  review,
  merchantPubkey,
  productDTag,
  initialContent = "",
  previousIds = [],
  onPublished,
  onPreviousDeleted,
  onCancel,
}: ReviewReplyComposerProps) {
  const { signer } = useContext(SignerContext);
  const { nostr } = useContext(NostrContext);
  const isEditing = initialContent !== "";

  const [text, setText] = useState(initialContent);
  const [showErrors, setShowErrors] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");

  // Guards against a second submit before the state update lands.
  const isSubmittingRef = useRef(false);
  const isMountedRef = useRef(true);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    isMountedRef.current = true;
    // Editing: the cursor goes to the end of the text.
    const textarea = textareaRef.current;
    if (textarea) {
      textarea.focus();
      textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    }
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const id = useId();
  const textareaId = `${id}-reply`;
  const hintId = `${id}-hint`;
  const counterId = `${id}-counter`;
  const errorId = `${id}-error`;

  const length = text.trim().length;
  const remaining = MAX_REPLY_LENGTH - length;
  const showCounter = length >= COUNTER_FROM;
  const error = showErrors ? validate(text) : "";

  const submit = async () => {
    if (isSubmittingRef.current) return;
    if (validate(text) !== "") {
      setShowErrors(true);
      textareaRef.current?.focus();
      return;
    }
    if (isOffline()) {
      setSubmitError(OFFLINE_ERROR);
      return;
    }
    if (!signer || !nostr) {
      setSubmitError(PUBLISH_ERROR);
      return;
    }

    isSubmittingRef.current = true;
    setIsSubmitting(true);
    setSubmitError("");
    try {
      const signedEvent = await publishReviewReply(nostr, signer, {
        review,
        merchantPubkey,
        d: productDTag,
        content: text,
      });
      // The reply list lives above this form, so it is updated even if the
      // form was closed in the meantime.
      onPublished(signedEvent);
      if (previousIds.length > 0) {
        // Newest-wins already hides the old versions here. The deletion
        // keeps other NIP-22 clients from showing them as a thread.
        deleteReviewReplies(nostr, signer, previousIds)
          .then(() => onPreviousDeleted?.(previousIds))
          .catch((deleteError) =>
            console.error(
              "Failed to delete earlier review reply versions:",
              deleteError
            )
          );
      }
    } catch (publishError) {
      console.error("Failed to post review reply:", publishError);
      if (isMountedRef.current) setSubmitError(PUBLISH_ERROR);
    } finally {
      isSubmittingRef.current = false;
      if (isMountedRef.current) setIsSubmitting(false);
    }
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submit();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void submit();
    } else if (
      event.key === "Escape" &&
      !isSubmitting &&
      text === initialContent
    ) {
      event.preventDefault();
      onCancel();
    }
  };

  const describedBy = [hintId, showCounter && counterId, error && errorId]
    .filter(Boolean)
    .join(" ");

  return (
    <form
      noValidate
      onSubmit={onSubmit}
      className="flex flex-col gap-2 transition-opacity duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] starting:opacity-0"
    >
      <div className="flex flex-col gap-1">
        <label
          htmlFor={textareaId}
          className="text-light-text dark:text-dark-text text-sm font-semibold"
        >
          Your reply
        </label>
        <p id={hintId} className="text-sm text-gray-500 dark:text-gray-400">
          Public. Shown under this review.
        </p>
      </div>
      <textarea
        ref={textareaRef}
        id={textareaId}
        rows={3}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={onKeyDown}
        disabled={isSubmitting}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        placeholder="Thank the buyer or answer their concern"
        className={`bg-light-bg text-light-text dark:bg-dark-bg dark:text-dark-text focus-visible:outline-shopstr-purple dark:focus-visible:outline-shopstr-yellow w-full rounded-md border-2 p-2 focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-50 ${
          error ? "border-red-500" : "border-light-fg dark:border-dark-fg"
        }`}
      />
      {(error || showCounter) && (
        <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
          {error ? (
            <p id={errorId} className="text-sm text-red-500">
              {error}
            </p>
          ) : (
            <span />
          )}
          {showCounter && (
            <p
              id={counterId}
              className={`text-sm tabular-nums ${
                remaining < 0
                  ? "text-red-500"
                  : "text-gray-500 dark:text-gray-400"
              }`}
            >
              {remaining >= 0
                ? `${remaining} ${remaining === 1 ? "character" : "characters"} left`
                : `${-remaining} ${remaining === -1 ? "character" : "characters"} over the limit`}
            </p>
          )}
        </div>
      )}
      {submitError !== "" && (
        <p role="alert" className="text-sm text-red-500">
          {submitError}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button
          size="sm"
          variant="light"
          isDisabled={isSubmitting}
          onPress={onCancel}
          className="text-light-text dark:text-dark-text"
        >
          Cancel
        </Button>
        <Button
          size="sm"
          type="submit"
          className={SHOPSTRBUTTONCLASSNAMES}
          isLoading={isSubmitting}
        >
          {isSubmitting
            ? isEditing
              ? "Saving…"
              : "Posting…"
            : isEditing
              ? "Save"
              : "Post reply"}
        </Button>
      </div>
    </form>
  );
}
