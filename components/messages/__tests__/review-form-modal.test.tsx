import { useState } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";

import ReviewFormModal from "../review-form-modal";
import {
  NostrContext,
  SignerContext,
} from "@/components/utility-components/nostr-context-provider";
import { ReviewsContext } from "@/utils/context/context";
import { publishReviewEvent } from "@/utils/nostr/nostr-helper-functions";

jest.mock("@/utils/nostr/nostr-helper-functions", () => ({
  publishReviewEvent: jest.fn(),
}));

const publishMock = publishReviewEvent as jest.Mock;
// What publishReviewEvent resolves with: the signed review.
const SIGNED_REVIEW = { id: "signed-review-id", created_at: 1700000000 };

const BUYER = "buyer-pubkey";
const MERCHANT = "merchant-pubkey";
const ADDRESS = `30402:${MERCHANT}:listing-1`;

type HarnessProps = {
  productAddress?: string;
  userPubkey?: string;
  merchantScores?: number[];
  onPublished?: (score: number) => void;
};

function setup({
  productAddress = ADDRESS,
  userPubkey = BUYER,
  merchantScores,
  onPublished,
}: HarnessProps = {}) {
  const reviewsContext = {
    merchantReviewsData: new Map(
      merchantScores ? [[MERCHANT, merchantScores]] : []
    ),
    productReviewsData: new Map(),
    isLoading: false,
    updateMerchantReviewsData: jest.fn(),
    updateProductReviewsData: jest.fn(),
  };

  function Harness() {
    const [isOpen, setIsOpen] = useState(true);
    return (
      <>
        <button type="button" onClick={() => setIsOpen(true)}>
          Open form
        </button>
        <ReviewFormModal
          isOpen={isOpen}
          onClose={() => setIsOpen(false)}
          productAddress={productAddress}
          onPublished={onPublished}
        />
      </>
    );
  }

  render(
    <NostrContext.Provider value={{ nostr: {} } as any}>
      <SignerContext.Provider
        value={{ signer: {}, pubkey: userPubkey, isLoggedIn: true } as any}
      >
        <ReviewsContext.Provider value={reviewsContext as any}>
          <Harness />
        </ReviewsContext.Provider>
      </SignerContext.Provider>
    </NostrContext.Provider>
  );

  return { reviewsContext };
}

const button = (name: string) => screen.getByRole("button", { name });
const comment = () => screen.getByLabelText("Your review");

async function fillAndPost(text = "Lovely mug") {
  await userEvent.click(button("Good"));
  await userEvent.type(comment(), text);
  await userEvent.click(button("Post review"));
}

describe("ReviewFormModal", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    publishMock.mockResolvedValue(SIGNED_REVIEW);
  });

  it("uses toggle buttons, and pressing a selected trait clears it", async () => {
    setup();

    const good = button("Good");
    expect(good).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(good);
    expect(good).toHaveAttribute("aria-pressed", "true");
    // The overall choice can't be cleared, only changed.
    await userEvent.click(good);
    expect(good).toHaveAttribute("aria-pressed", "true");

    const quality = button("Quality: good");
    await userEvent.click(quality);
    expect(quality).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(quality);
    expect(quality).toHaveAttribute("aria-pressed", "false");

    expect(
      screen.getByRole("group", { name: "As described" })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("group", { name: "Communication" })
    ).not.toBeInTheDocument();
  });

  it("asks for the overall thumb and doesn't publish without it", async () => {
    setup();

    await userEvent.type(comment(), "Nice");
    await userEvent.click(button("Post review"));

    expect(
      await screen.findByText("Choose thumbs up or thumbs down.")
    ).toBeInTheDocument();
    expect(button("Good")).toHaveFocus();
    expect(publishMock).not.toHaveBeenCalled();
  });

  it("asks for a comment that isn't blank", async () => {
    setup();

    await userEvent.click(button("Good"));
    await userEvent.type(comment(), "   ");
    await userEvent.click(button("Post review"));

    expect(await screen.findByText("Write a short review.")).toBeVisible();
    expect(comment()).toHaveAttribute("aria-invalid", "true");
    expect(publishMock).not.toHaveBeenCalled();
  });

  it("publishes only the rated traits, in order", async () => {
    setup();

    await userEvent.click(button("Delivery: not good"));
    await userEvent.click(button("Quality: good"));
    await fillAndPost("Lovely mug, but the box was crushed.");

    await waitFor(() => expect(publishMock).toHaveBeenCalledTimes(1));
    expect(publishMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      "Lovely mug, but the box was crushed.",
      [
        ["d", `a:${ADDRESS}`],
        ["rating", "1", "thumb"],
        ["rating", "1", "quality"],
        ["rating", "0", "delivery"],
      ]
    );
  });

  it("disables the form while publishing and publishes once", async () => {
    let resolvePublish: () => void = () => {};
    publishMock.mockImplementation(
      () =>
        new Promise(
          (resolve) => (resolvePublish = () => resolve(SIGNED_REVIEW))
        )
    );
    setup();

    await fillAndPost();

    await waitFor(() => expect(button("Good")).toBeDisabled());
    expect(button("Quality: good")).toBeDisabled();
    expect(comment()).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: /Posting/ }));
    expect(publishMock).toHaveBeenCalledTimes(1);

    resolvePublish();
    await waitFor(() =>
      expect(screen.queryByLabelText("Your review")).not.toBeInTheDocument()
    );
  });

  it("shows an alert and keeps the answers when publishing fails", async () => {
    jest.spyOn(console, "error").mockImplementation(() => {});
    publishMock.mockRejectedValueOnce(new Error("relay down"));
    const { reviewsContext } = setup();

    await userEvent.click(button("Value: good"));
    await fillAndPost();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Your review could not be posted. Please try again."
    );
    expect(button("Good")).toHaveAttribute("aria-pressed", "true");
    expect(button("Value: good")).toHaveAttribute("aria-pressed", "true");
    expect(comment()).toHaveValue("Lovely mug");
    expect(button("Post review")).toBeEnabled();
    expect(reviewsContext.updateProductReviewsData).not.toHaveBeenCalled();
    (console.error as jest.Mock).mockRestore();
  });

  it("stores the review under the real seller and d tag, with its comment", async () => {
    const onPublished = jest.fn();
    const { reviewsContext } = setup({
      productAddress: `30402:${MERCHANT}:shop:item`,
      merchantScores: [0.5],
      onPublished,
    });

    await userEvent.click(button("Quality: not good"));
    await fillAndPost();

    await waitFor(() => expect(onPublished).toHaveBeenCalledWith(0.5));
    expect(reviewsContext.updateProductReviewsData).toHaveBeenCalledWith(
      MERCHANT,
      "shop:item",
      new Map([
        [
          BUYER,
          [
            ["comment", "Lovely mug"],
            // The date and event id of the signed review, so it sorts by
            // date, shows it, and can be replied to.
            ["created_at", "1700000000"],
            ["event_id", "signed-review-id"],
            ["d", `a:30402:${MERCHANT}:shop:item`],
            ["rating", "1", "thumb"],
            ["rating", "0", "quality"],
          ],
        ],
      ])
    );
    expect(reviewsContext.updateMerchantReviewsData).toHaveBeenCalledWith(
      MERCHANT,
      [0.5, 0.5]
    );
    // The context's own array is not changed in place.
    expect(reviewsContext.merchantReviewsData.get(MERCHANT)).toEqual([0.5]);
  });

  it("gives onPublished the score of a thumbs up with no traits", async () => {
    const onPublished = jest.fn();
    setup({ onPublished });

    await fillAndPost();

    await waitFor(() => expect(onPublished).toHaveBeenCalledWith(1));
  });

  it("refuses a review of the user's own product", async () => {
    setup({ userPubkey: MERCHANT });

    await fillAndPost();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "You can't review your own product."
    );
    expect(publishMock).not.toHaveBeenCalled();
  });

  it("refuses an order without a product address", async () => {
    setup({ productAddress: "1:zapsnag-seller" });

    await fillAndPost();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This order has no product to review."
    );
    expect(publishMock).not.toHaveBeenCalled();
  });

  it("starts empty when it is opened again", async () => {
    setup();

    await userEvent.click(button("Good"));
    await userEvent.click(button("Value: good"));
    await userEvent.type(comment(), "Draft");
    await userEvent.click(button("Cancel"));
    await waitFor(() =>
      expect(screen.queryByLabelText("Your review")).not.toBeInTheDocument()
    );

    await userEvent.click(button("Open form"));

    expect(await screen.findByLabelText("Your review")).toHaveValue("");
    expect(button("Good")).toHaveAttribute("aria-pressed", "false");
    expect(button("Value: good")).toHaveAttribute("aria-pressed", "false");
  });
});
