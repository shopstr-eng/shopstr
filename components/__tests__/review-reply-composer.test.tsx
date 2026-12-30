import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";
import ReviewReplyComposer from "../review-reply-composer";
import {
  NostrContext,
  SignerContext,
} from "@/components/utility-components/nostr-context-provider";
import {
  deleteReviewReplies,
  publishReviewReply,
} from "@/utils/nostr/review-replies";
import type { ProductReview } from "@/utils/parsers/product-reviews";

jest.mock("@/utils/nostr/review-replies", () => ({
  publishReviewReply: jest.fn(),
  deleteReviewReplies: jest.fn(),
}));

const publishMock = publishReviewReply as jest.Mock;
const deleteMock = deleteReviewReplies as jest.Mock;

const SELLER = "5".repeat(64);
const REVIEW: ProductReview = {
  reviewerPubkey: "a".repeat(64),
  comment: "Arrived scratched.",
  eventId: "review-1",
  ratings: new Map([["thumb", 0]]),
  score: 0,
};
const SIGNED = { id: "signed-reply", created_at: 1700000000 };
const NOSTR = { nostr: {} as any };
const SIGNER = { signer: {} as any, pubkey: SELLER, isLoggedIn: true };

function setup(props: Partial<Parameters<typeof ReviewReplyComposer>[0]> = {}) {
  const onPublished = jest.fn();
  const onCancel = jest.fn();
  const onPreviousDeleted = jest.fn();
  render(
    <NostrContext.Provider value={NOSTR}>
      <SignerContext.Provider value={SIGNER}>
        <ReviewReplyComposer
          review={REVIEW}
          merchantPubkey={SELLER}
          productDTag="listing"
          onPublished={onPublished}
          onCancel={onCancel}
          onPreviousDeleted={onPreviousDeleted}
          {...props}
        />
      </SignerContext.Provider>
    </NostrContext.Provider>
  );
  return { onPublished, onCancel, onPreviousDeleted };
}

const textarea = () => screen.getByLabelText("Your reply");
const setText = (value: string) =>
  fireEvent.change(textarea(), { target: { value } });

describe("ReviewReplyComposer", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    publishMock.mockResolvedValue(SIGNED);
    deleteMock.mockResolvedValue(undefined);
  });

  it("focuses the textarea, with the hint as its description", () => {
    setup();
    expect(textarea()).toHaveFocus();
    expect(textarea()).toHaveAccessibleDescription(
      "Public. Shown under this review."
    );
    expect(textarea()).not.toHaveAttribute("maxLength");
    expect(
      screen.getByRole("button", { name: "Post reply" })
    ).toBeInTheDocument();
  });

  it("shows an error for an empty reply and doesn't publish", async () => {
    setup();
    setText("   ");
    await userEvent.click(screen.getByRole("button", { name: "Post reply" }));
    expect(screen.getByText("Write a reply.")).toBeInTheDocument();
    expect(textarea()).toHaveAttribute("aria-invalid", "true");
    expect(publishMock).not.toHaveBeenCalled();
  });

  it("counts down from 900 characters and refuses more than 1000", async () => {
    setup();
    setText("x".repeat(899));
    expect(screen.queryByText(/characters left/)).not.toBeInTheDocument();

    setText("x".repeat(900));
    expect(screen.getByText("100 characters left")).toHaveClass(
      "text-gray-500"
    );

    setText("x".repeat(1000));
    expect(screen.getByText("0 characters left")).toBeInTheDocument();

    setText("x".repeat(1003));
    expect(screen.getByText("3 characters over the limit")).toHaveClass(
      "text-red-500"
    );
    await userEvent.click(screen.getByRole("button", { name: "Post reply" }));
    expect(
      screen.getByText("Keep your reply under 1,000 characters.")
    ).toBeInTheDocument();
    expect(publishMock).not.toHaveBeenCalled();

    // Exactly 1000 is allowed.
    setText("x".repeat(1000));
    expect(
      screen.queryByText("Keep your reply under 1,000 characters.")
    ).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Post reply" }));
    await waitFor(() => expect(publishMock).toHaveBeenCalledTimes(1));
  });

  it("publishes the reply and hands over the signed event", async () => {
    const { onPublished } = setup();
    await userEvent.type(textarea(), "Sorry, a replacement is on its way.");
    await userEvent.click(screen.getByRole("button", { name: "Post reply" }));

    await waitFor(() => expect(onPublished).toHaveBeenCalledWith(SIGNED));
    expect(publishMock).toHaveBeenCalledWith(NOSTR.nostr, SIGNER.signer, {
      review: REVIEW,
      merchantPubkey: SELLER,
      d: "listing",
      content: "Sorry, a replacement is on its way.",
    });
    expect(deleteMock).not.toHaveBeenCalled();
  });

  it("submits with Cmd+Enter and Ctrl+Enter", async () => {
    setup();
    setText("Thanks!");
    fireEvent.keyDown(textarea(), { key: "Enter", metaKey: true });
    await waitFor(() => expect(publishMock).toHaveBeenCalledTimes(1));
    fireEvent.keyDown(textarea(), { key: "Enter", ctrlKey: true });
    await waitFor(() => expect(publishMock).toHaveBeenCalledTimes(2));
  });

  it("is disabled while posting and never publishes twice", async () => {
    let resolvePublish: (value: unknown) => void = () => {};
    publishMock.mockImplementation(
      () => new Promise((resolve) => (resolvePublish = resolve))
    );
    const { onPublished } = setup();
    setText("Thanks!");

    await userEvent.click(screen.getByRole("button", { name: "Post reply" }));
    await waitFor(() => expect(textarea()).toBeDisabled());
    expect(screen.getByRole("button", { name: /Posting/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    fireEvent.keyDown(textarea(), { key: "Enter", metaKey: true });
    fireEvent.submit(textarea().closest("form")!);
    expect(publishMock).toHaveBeenCalledTimes(1);

    resolvePublish(SIGNED);
    await waitFor(() => expect(onPublished).toHaveBeenCalledTimes(1));
  });

  it("keeps the text and shows an alert when publishing fails", async () => {
    jest.spyOn(console, "error").mockImplementation(() => {});
    publishMock.mockRejectedValueOnce(new Error("signer refused"));
    const { onPublished } = setup();
    setText("Thanks!");

    await userEvent.click(screen.getByRole("button", { name: "Post reply" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Your reply could not be posted. Please try again."
    );
    expect(textarea()).toHaveValue("Thanks!");
    expect(textarea()).toBeEnabled();
    expect(onPublished).not.toHaveBeenCalled();
    (console.error as jest.Mock).mockRestore();
  });

  it("publishes nothing while offline", async () => {
    const onLine = jest.spyOn(window.navigator, "onLine", "get");
    onLine.mockReturnValue(false);
    setup();
    setText("Thanks!");

    await userEvent.click(screen.getByRole("button", { name: "Post reply" }));

    expect(screen.getByRole("alert")).toHaveTextContent(
      "You're offline. Connect and try again."
    );
    expect(publishMock).not.toHaveBeenCalled();
    onLine.mockRestore();
  });

  it("cancels with Cancel, and with Escape only while unchanged", async () => {
    const { onCancel } = setup();
    fireEvent.keyDown(textarea(), { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);

    setText("Draft");
    fireEvent.keyDown(textarea(), { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalledTimes(2);
  });

  describe("editing", () => {
    it("is prefilled with the cursor at the end, and saves", async () => {
      const { onPublished, onPreviousDeleted } = setup({
        initialContent: "Old reply",
        previousIds: ["v2", "v1"],
      });
      const field = textarea() as HTMLTextAreaElement;
      expect(field).toHaveValue("Old reply");
      expect(field).toHaveFocus();
      expect(field.selectionStart).toBe("Old reply".length);

      await userEvent.type(field, " and more");
      await userEvent.click(screen.getByRole("button", { name: "Save" }));

      await waitFor(() => expect(onPublished).toHaveBeenCalledWith(SIGNED));
      expect(publishMock.mock.calls[0][2].content).toBe("Old reply and more");
      // The older versions get a kind 5 after the new reply is out.
      expect(deleteMock).toHaveBeenCalledWith(NOSTR.nostr, SIGNER.signer, [
        "v2",
        "v1",
      ]);
      await waitFor(() =>
        expect(onPreviousDeleted).toHaveBeenCalledWith(["v2", "v1"])
      );
    });

    it("keeps the new reply when deleting the old versions fails", async () => {
      jest.spyOn(console, "error").mockImplementation(() => {});
      deleteMock.mockRejectedValueOnce(new Error("signer refused"));
      const { onPublished, onPreviousDeleted } = setup({
        initialContent: "Old reply",
        previousIds: ["v1"],
      });
      await userEvent.type(textarea(), "!");
      await userEvent.click(screen.getByRole("button", { name: "Save" }));

      await waitFor(() => expect(onPublished).toHaveBeenCalledWith(SIGNED));
      await waitFor(() => expect(console.error).toHaveBeenCalled());
      expect(onPreviousDeleted).not.toHaveBeenCalled();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      (console.error as jest.Mock).mockRestore();
    });
  });
});
