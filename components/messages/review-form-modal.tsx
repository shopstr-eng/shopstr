import {
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type Ref,
} from "react";
import { Controller, useForm } from "react-hook-form";
import {
  Button,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
} from "@heroui/react";
import {
  HandThumbDownIcon,
  HandThumbUpIcon,
} from "@heroicons/react/24/outline";
import {
  HandThumbDownIcon as HandThumbDownSolidIcon,
  HandThumbUpIcon as HandThumbUpSolidIcon,
} from "@heroicons/react/24/solid";
import { ReviewsContext } from "@/utils/context/context";
import {
  NostrContext,
  SignerContext,
} from "@/components/utility-components/nostr-context-provider";
import { publishReviewEvent } from "@/utils/nostr/nostr-helper-functions";
import { getReviewScore } from "@/utils/parsers/review-parser-functions";
import {
  buildReviewTags,
  parseProductAddress,
  REVIEW_TRAITS,
  ReviewTraitKey,
  ThumbChoice,
} from "@/utils/parsers/product-reviews";
import { SHOPSTRBUTTONCLASSNAMES } from "@/utils/STATIC-VARIABLES";

type ReviewFormModalProps = {
  isOpen: boolean;
  onClose: () => void;
  // "30402:<merchantPubkey>:<d>"
  productAddress: string;
  // Called with the new review's score (0 to 1) once it is published.
  onPublished?: (score: number) => void;
};

const NO_PRODUCT_ERROR = "This order has no product to review.";
const OWN_PRODUCT_ERROR = "You can't review your own product.";
const PUBLISH_ERROR = "Your review could not be posted. Please try again.";

const SEGMENT_BASE =
  "inline-flex items-center justify-center gap-2 rounded-lg border border-transparent text-sm font-medium [-webkit-tap-highlight-color:transparent] transition-[color,background-color,box-shadow,scale] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-shopstr-purple motion-safe:enabled:active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50 dark:focus-visible:outline-shopstr-yellow";
const SEGMENT_IDLE =
  "text-gray-500 hover:text-light-text dark:text-gray-400 dark:hover:text-dark-text";
const SEGMENT_SELECTED_UP =
  "bg-white text-green-600 shadow-sm dark:bg-neutral-900 dark:text-green-400";
const SEGMENT_SELECTED_DOWN =
  "bg-white text-red-600 shadow-sm dark:bg-neutral-900 dark:text-red-400";

type ThumbChoiceGroupProps = {
  variant: "overall" | "trait";
  // The trait's label, used to name the icon-only buttons.
  name: string;
  labelledBy: string;
  describedBy?: string;
  value: ThumbChoice | undefined;
  onChange: (value: ThumbChoice | undefined) => void;
  disabled: boolean;
  invalid?: boolean;
  firstOptionRef?: Ref<HTMLButtonElement>;
};

// A two-option segmented control. Each option is a toggle button. For traits,
// pressing the selected option again clears it ("not rated").
function ThumbChoiceGroup({
  variant,
  name,
  labelledBy,
  describedBy,
  value,
  onChange,
  disabled,
  invalid = false,
  firstOptionRef,
}: ThumbChoiceGroupProps) {
  const isOverall = variant === "overall";
  const options: {
    choice: ThumbChoice;
    text: string;
    Icon: typeof HandThumbUpIcon;
    SelectedIcon: typeof HandThumbUpIcon;
  }[] = [
    {
      choice: "up",
      text: "Good",
      Icon: HandThumbUpIcon,
      SelectedIcon: HandThumbUpSolidIcon,
    },
    {
      choice: "down",
      text: "Not good",
      Icon: HandThumbDownIcon,
      SelectedIcon: HandThumbDownSolidIcon,
    },
  ];

  return (
    <div
      role="group"
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      className={`shrink-0 rounded-xl bg-gray-100 p-1 dark:bg-neutral-800 ${
        isOverall
          ? "grid w-full grid-cols-2 sm:inline-grid sm:w-auto"
          : "inline-flex"
      } ${invalid ? "ring-1 ring-red-500" : ""}`}
    >
      {options.map(({ choice, text, Icon, SelectedIcon }, index) => {
        const isSelected = value === choice;
        const DisplayIcon = isSelected ? SelectedIcon : Icon;
        return (
          <button
            key={choice}
            ref={index === 0 ? firstOptionRef : undefined}
            type="button"
            aria-pressed={isSelected}
            aria-label={
              isOverall ? undefined : `${name}: ${text.toLowerCase()}`
            }
            disabled={disabled}
            onClick={() => {
              if (isSelected) {
                if (!isOverall) onChange(undefined);
              } else {
                onChange(choice);
              }
            }}
            className={`${SEGMENT_BASE} ${
              isOverall ? "h-11 px-4 sm:min-w-36" : "h-10 w-12"
            } ${
              isSelected
                ? choice === "up"
                  ? SEGMENT_SELECTED_UP
                  : SEGMENT_SELECTED_DOWN
                : SEGMENT_IDLE
            }`}
          >
            <DisplayIcon aria-hidden="true" className="h-5 w-5" />
            {isOverall && <span>{text}</span>}
          </button>
        );
      })}
    </div>
  );
}

function ReviewForm({
  onClose,
  productAddress,
  onPublished,
}: Omit<ReviewFormModalProps, "isOpen">) {
  const { signer, pubkey: userPubkey } = useContext(SignerContext);
  const { nostr } = useContext(NostrContext);
  const reviewsContext = useContext(ReviewsContext);

  const [overall, setOverall] = useState<ThumbChoice | undefined>();
  const [traits, setTraits] = useState<
    Partial<Record<ReviewTraitKey, ThumbChoice>>
  >({});
  const [showOverallError, setShowOverallError] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");

  // Guards against a second submit before the state update lands.
  const isSubmittingRef = useRef(false);
  // The form unmounts when the modal closes. A publish that was already in
  // flight still finishes, but must not close a modal opened since.
  const isMountedRef = useRef(true);
  const firstOverallOptionRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const id = useId();
  const overallLabelId = `${id}-overall-label`;
  const overallHintId = `${id}-overall-hint`;
  const overallErrorId = `${id}-overall-error`;
  const detailsLabelId = `${id}-details-label`;
  const commentId = `${id}-comment`;
  const commentErrorId = `${id}-comment-error`;

  const { control, handleSubmit, setFocus } = useForm({
    defaultValues: { comment: "" },
    shouldFocusError: false,
  });

  const publish = async (comment: string) => {
    if (!overall) return;

    const address = parseProductAddress(productAddress);
    if (!address) {
      setSubmitError(NO_PRODUCT_ERROR);
      return;
    }
    if (address.merchantPubkey === userPubkey) {
      setSubmitError(OWN_PRODUCT_ERROR);
      return;
    }
    if (!signer || !nostr || !userPubkey) {
      setSubmitError(PUBLISH_ERROR);
      return;
    }

    isSubmittingRef.current = true;
    setIsSubmitting(true);
    setSubmitError("");
    try {
      const tags = buildReviewTags(productAddress, overall, traits);
      await publishReviewEvent(nostr, signer, comment, tags);

      const score = getReviewScore(tags) ?? 0;
      reviewsContext.updateProductReviewsData(
        address.merchantPubkey,
        address.d,
        new Map([[userPubkey, [["comment", comment], ...tags]]])
      );
      reviewsContext.updateMerchantReviewsData(address.merchantPubkey, [
        ...(reviewsContext.merchantReviewsData.get(address.merchantPubkey) ??
          []),
        score,
      ]);

      onPublished?.(score);
      if (isMountedRef.current) onClose();
    } catch (error) {
      console.error("Error submitting review:", error);
      if (isMountedRef.current) setSubmitError(PUBLISH_ERROR);
    } finally {
      isSubmittingRef.current = false;
      if (isMountedRef.current) setIsSubmitting(false);
    }
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    if (isSubmittingRef.current) {
      event.preventDefault();
      return;
    }
    setShowOverallError(!overall);
    return handleSubmit(
      async ({ comment }) => {
        if (!overall) {
          firstOverallOptionRef.current?.focus();
          return;
        }
        await publish(comment.trim());
      },
      () => {
        if (!overall) firstOverallOptionRef.current?.focus();
        else setFocus("comment");
      }
    )(event);
  };

  const overallInvalid = showOverallError && !overall;

  return (
    <>
      <ModalHeader className="text-light-text dark:text-dark-text flex flex-col gap-1">
        Leave a review
      </ModalHeader>
      <form noValidate onSubmit={onSubmit}>
        <ModalBody>
          <div className="flex flex-col gap-6">
            <div className="flex flex-col gap-3">
              <div className="flex flex-col gap-1">
                <h3
                  id={overallLabelId}
                  className="text-light-text dark:text-dark-text text-base font-semibold"
                >
                  Overall
                </h3>
                <p
                  id={overallHintId}
                  className="text-sm text-gray-500 dark:text-gray-400"
                >
                  Would you recommend this product?
                </p>
              </div>
              <div>
                <ThumbChoiceGroup
                  variant="overall"
                  name="Overall"
                  labelledBy={overallLabelId}
                  describedBy={
                    overallInvalid
                      ? `${overallHintId} ${overallErrorId}`
                      : overallHintId
                  }
                  value={overall}
                  onChange={(value) => {
                    setOverall(value);
                    if (value) setShowOverallError(false);
                  }}
                  disabled={isSubmitting}
                  invalid={overallInvalid}
                  firstOptionRef={firstOverallOptionRef}
                />
                {overallInvalid && (
                  <p id={overallErrorId} className="mt-1 text-sm text-red-500">
                    Choose thumbs up or thumbs down.
                  </p>
                )}
              </div>
            </div>

            <div className="flex flex-col gap-3">
              <div className="flex flex-col gap-1">
                <h3
                  id={detailsLabelId}
                  className="text-light-text dark:text-dark-text text-base font-semibold"
                >
                  Details{" "}
                  <span className="font-normal text-gray-500">(optional)</span>
                </h3>
                <p className="text-sm text-gray-500 dark:text-gray-400">
                  Rate only what applies. Press a selected thumb again to clear.
                </p>
              </div>
              <ul className="flex flex-col gap-3">
                {REVIEW_TRAITS.map((trait) => {
                  const labelId = `${id}-trait-${trait.key}`;
                  return (
                    <li key={trait.key} className="flex items-center gap-4">
                      <div className="flex min-w-0 flex-1 flex-col gap-1">
                        <span
                          id={labelId}
                          className="text-light-text dark:text-dark-text text-sm font-medium"
                        >
                          {trait.label}
                        </span>
                        <span className="text-sm text-gray-500 dark:text-gray-400">
                          {trait.description}
                        </span>
                      </div>
                      <ThumbChoiceGroup
                        variant="trait"
                        name={trait.label}
                        labelledBy={labelId}
                        value={traits[trait.key]}
                        onChange={(value) =>
                          setTraits((prev) => ({ ...prev, [trait.key]: value }))
                        }
                        disabled={isSubmitting}
                      />
                    </li>
                  );
                })}
              </ul>
            </div>

            <div className="flex flex-col gap-2">
              <label
                htmlFor={commentId}
                className="text-light-text dark:text-dark-text text-base font-semibold"
              >
                Your review
              </label>
              <Controller
                name="comment"
                control={control}
                rules={{
                  validate: (value) =>
                    value.trim() !== "" || "Write a short review.",
                }}
                render={({ field, fieldState: { error } }) => (
                  <div>
                    <textarea
                      {...field}
                      id={commentId}
                      rows={4}
                      disabled={isSubmitting}
                      aria-invalid={error ? true : undefined}
                      aria-describedby={error ? commentErrorId : undefined}
                      placeholder="What should other buyers know?"
                      className={`bg-light-bg text-light-text dark:bg-dark-bg dark:text-dark-text focus-visible:outline-shopstr-purple dark:focus-visible:outline-shopstr-yellow w-full rounded-md border-2 p-2 focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-50 ${
                        error
                          ? "border-red-500"
                          : "border-light-fg dark:border-dark-fg"
                      }`}
                    />
                    {error && (
                      <p
                        id={commentErrorId}
                        className="mt-1 text-sm text-red-500"
                      >
                        {error.message}
                      </p>
                    )}
                  </div>
                )}
              />
            </div>

            {submitError !== "" && (
              <p role="alert" className="text-sm text-red-500">
                {submitError}
              </p>
            )}
          </div>
        </ModalBody>
        <ModalFooter>
          <Button color="danger" variant="light" onPress={onClose}>
            Cancel
          </Button>
          <Button
            className={SHOPSTRBUTTONCLASSNAMES}
            type="submit"
            isLoading={isSubmitting}
          >
            {isSubmitting ? "Posting…" : "Post review"}
          </Button>
        </ModalFooter>
      </form>
    </>
  );
}

export default function ReviewFormModal({
  isOpen,
  onClose,
  productAddress,
  onPublished,
}: ReviewFormModalProps) {
  return (
    <Modal
      backdrop="blur"
      isOpen={isOpen}
      onClose={onClose}
      classNames={{
        wrapper: "overscroll-contain",
        body: "py-6",
        backdrop: "bg-[#292f46]/50 backdrop-opacity-60",
        header: "border-b-[1px] border-[#292f46]",
        footer: "border-t-[1px] border-[#292f46]",
        closeButton: "hover:bg-black/5 active:bg-white/10",
      }}
      scrollBehavior="outside"
      size="2xl"
    >
      <ModalContent>
        {/* Mounted only while the modal is open, so each open starts empty. */}
        <ReviewForm
          onClose={onClose}
          productAddress={productAddress}
          onPublished={onPublished}
        />
      </ModalContent>
    </Modal>
  );
}
