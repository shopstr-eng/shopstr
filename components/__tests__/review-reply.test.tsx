import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";
import ProductReviewCard from "../product-review-card";
import ReviewReply from "../review-reply";
import {
  NostrContext,
  SignerContext,
} from "@/components/utility-components/nostr-context-provider";
import { ProfileMapContext } from "@/utils/context/context";
import {
  deleteReviewReplies,
  publishReviewReply,
} from "@/utils/nostr/review-replies";
import {
  buildReviewReplyTags,
  MAX_DISPLAYED_REPLY_LENGTH,
  type ReviewReply as ReviewReplyData,
} from "@/utils/parsers/review-replies";
import type { ProductReview } from "@/utils/parsers/product-reviews";

jest.mock("@/utils/nostr/review-replies", () => ({
  publishReviewReply: jest.fn(),
  deleteReviewReplies: jest.fn(),
}));

jest.mock("@/components/utility-components/profile/profile-dropdown", () => ({
  ProfileWithDropdown: ({ pubkey }: { pubkey: string }) => (
    <div data-testid="reviewer" data-pubkey={pubkey} />
  ),
}));

const publishMock = publishReviewReply as jest.Mock;
const deleteMock = deleteReviewReplies as jest.Mock;

const SELLER = "5".repeat(64);
const ALICE = "a".repeat(64);
const D = "listing";
const NOSTR = { nostr: {} as any };
const SIGNER = { signer: {} as any, pubkey: SELLER, isLoggedIn: true };
const PROFILES = {
  profileData: new Map([
    [SELLER, { content: { name: "Bob's Bikes" }, nip05Verified: false }],
  ]),
  isLoading: false,
} as any;

const REVIEW: ProductReview = {
  reviewerPubkey: ALICE,
  comment: "Arrived scratched.",
  createdAt: 1_700_000_000,
  eventId: "review-v1",
  ratings: new Map([["thumb", 0]]),
  score: 0,
};

const REPLY: ReviewReplyData = {
  id: "reply-v2",
  reviewerPubkey: ALICE,
  content: "Sorry about that, we've sent a replacement.",
  createdAt: 1_700_100_000,
  repliedToEventId: "review-v1",
  versionIds: ["reply-v2", "reply-v1"],
};

const providers = (children: React.ReactNode) => (
  <NostrContext.Provider value={NOSTR}>
    <SignerContext.Provider value={SIGNER}>
      <ProfileMapContext.Provider value={PROFILES}>
        {children}
      </ProfileMapContext.Provider>
    </SignerContext.Provider>
  </NostrContext.Provider>
);

describe("ReviewReply", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    deleteMock.mockResolvedValue(undefined);
  });

  it("shows the seller, 'Seller reply', the date and the text", () => {
    render(
      providers(
        <ReviewReply reply={REPLY} review={REVIEW} merchantPubkey={SELLER} />
      )
    );
    const block = screen.getByRole("group", { name: "Seller reply" });
    expect(block).toHaveTextContent("Bob's Bikes");
    expect(block).toHaveTextContent("Seller reply");
    expect(block).toHaveTextContent(REPLY.content);
    const time = block.querySelector("time")!;
    expect(time).toHaveAttribute(
      "datetime",
      new Date(REPLY.createdAt * 1000).toISOString()
    );
    expect(time).toHaveTextContent(
      new Date(REPLY.createdAt * 1000).toLocaleDateString()
    );
    // Not the seller's controls for a viewer who can't manage it.
    expect(
      screen.queryByRole("button", { name: "Edit" })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("Replied to an earlier version of this review.")
    ).not.toBeInTheDocument();
  });

  it("cuts a long reply from another client at 2000 characters", () => {
    render(
      providers(
        <ReviewReply
          reply={{ ...REPLY, content: "x".repeat(2500) }}
          review={REVIEW}
          merchantPubkey={SELLER}
        />
      )
    );
    expect(
      screen.getByText(`${"x".repeat(MAX_DISPLAYED_REPLY_LENGTH)}…`)
    ).toBeInTheDocument();
  });

  it("notes a reply to an earlier version of the review", () => {
    render(
      providers(
        <ReviewReply
          reply={REPLY}
          review={{
            ...REVIEW,
            eventId: "review-v2",
            createdAt: REPLY.createdAt + 10,
          }}
          merchantPubkey={SELLER}
        />
      )
    );
    expect(
      screen.getByText("Replied to an earlier version of this review.")
    ).toBeInTheDocument();
  });

  it("asks before deleting, and Keep returns focus to Delete", async () => {
    render(
      providers(
        <ReviewReply
          reply={REPLY}
          review={REVIEW}
          merchantPubkey={SELLER}
          productDTag={D}
          canManage
        />
      )
    );
    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(screen.getByText("Delete this reply?")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Keep" })).toHaveFocus();

    await userEvent.click(screen.getByRole("button", { name: "Keep" }));
    expect(screen.queryByText("Delete this reply?")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete" })).toHaveFocus();
    expect(deleteMock).not.toHaveBeenCalled();
  });

  it("deletes every version", async () => {
    const onRepliesDeleted = jest.fn();
    render(
      providers(
        <ReviewReply
          reply={REPLY}
          review={REVIEW}
          merchantPubkey={SELLER}
          productDTag={D}
          canManage
          onRepliesDeleted={onRepliesDeleted}
        />
      )
    );
    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    await userEvent.click(screen.getByRole("button", { name: "Delete" }));

    await waitFor(() =>
      expect(onRepliesDeleted).toHaveBeenCalledWith(["reply-v2", "reply-v1"])
    );
    expect(deleteMock).toHaveBeenCalledWith(NOSTR.nostr, SIGNER.signer, [
      "reply-v2",
      "reply-v1",
    ]);
  });

  it("keeps the reply and shows an error when the delete fails", async () => {
    jest.spyOn(console, "error").mockImplementation(() => {});
    deleteMock.mockRejectedValueOnce(new Error("signer refused"));
    const onRepliesDeleted = jest.fn();
    render(
      providers(
        <ReviewReply
          reply={REPLY}
          review={REVIEW}
          merchantPubkey={SELLER}
          productDTag={D}
          canManage
          onRepliesDeleted={onRepliesDeleted}
        />
      )
    );
    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    await userEvent.click(screen.getByRole("button", { name: "Delete" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Your reply could not be deleted. Please try again."
    );
    expect(screen.getByText(REPLY.content)).toBeInTheDocument();
    expect(onRepliesDeleted).not.toHaveBeenCalled();
    (console.error as jest.Mock).mockRestore();
  });

  it("edits in place: prefilled, Cancel returns focus to Edit", async () => {
    render(
      providers(
        <ReviewReply
          reply={REPLY}
          review={REVIEW}
          merchantPubkey={SELLER}
          productDTag={D}
          canManage
        />
      )
    );
    await userEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByLabelText("Your reply")).toHaveValue(REPLY.content);
    // The textarea takes the place of the reply text.
    expect(screen.queryByText(REPLY.content, { selector: "p" })).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(
      screen.getByText(REPLY.content, { selector: "p" })
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Edit" })).toHaveFocus();
  });

  it("saving an edit publishes, deletes the old versions and focuses the reply", async () => {
    const signed = { id: "reply-v3", created_at: REPLY.createdAt + 50 };
    publishMock.mockResolvedValue(signed);
    const onReplyPublished = jest.fn();
    const onRepliesDeleted = jest.fn();
    render(
      providers(
        <ReviewReply
          reply={REPLY}
          review={REVIEW}
          merchantPubkey={SELLER}
          productDTag={D}
          canManage
          onReplyPublished={onReplyPublished}
          onRepliesDeleted={onRepliesDeleted}
        />
      )
    );
    await userEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Your reply"), {
      target: { value: "A replacement shipped today." },
    });
    await userEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(onReplyPublished).toHaveBeenCalledWith(signed));
    expect(publishMock.mock.calls[0][2]).toMatchObject({
      review: REVIEW,
      merchantPubkey: SELLER,
      d: D,
      content: "A replacement shipped today.",
    });
    await waitFor(() =>
      expect(onRepliesDeleted).toHaveBeenCalledWith(["reply-v2", "reply-v1"])
    );
    expect(screen.getByRole("group", { name: "Seller reply" })).toHaveFocus();
  });
});

describe("ProductReviewCard replies", () => {
  beforeEach(() => jest.clearAllMocks());

  const card = (props: Partial<Parameters<typeof ProductReviewCard>[0]>) =>
    providers(
      <ProductReviewCard
        review={REVIEW}
        merchantPubkey={SELLER}
        productDTag={D}
        {...props}
      />
    );

  it("shows the reply to everyone, without the seller's controls", () => {
    render(card({ reply: REPLY }));
    expect(
      screen.getByRole("group", { name: "Seller reply" })
    ).toHaveTextContent(REPLY.content);
    expect(
      screen.queryByRole("button", { name: /Edit|Delete|Reply/ })
    ).not.toBeInTheDocument();
  });

  it("shows Reply only when the viewer may reply and the review has an id", () => {
    const { rerender } = render(card({ canReply: false }));
    expect(
      screen.queryByRole("button", { name: "Reply to this review" })
    ).not.toBeInTheDocument();

    rerender(
      card({ canReply: true, review: { ...REVIEW, eventId: undefined } })
    );
    expect(
      screen.queryByRole("button", { name: "Reply to this review" })
    ).not.toBeInTheDocument();

    rerender(card({ canReply: true, reply: REPLY }));
    expect(
      screen.queryByRole("button", { name: "Reply to this review" })
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Edit" })).toBeInTheDocument();

    rerender(card({ canReply: true }));
    expect(
      screen.getByRole("button", { name: "Reply to this review" })
    ).toBeInTheDocument();
  });

  it("opens the composer, and Cancel returns focus to Reply", async () => {
    render(card({ canReply: true }));
    await userEvent.click(
      screen.getByRole("button", { name: "Reply to this review" })
    );
    expect(screen.getByLabelText("Your reply")).toHaveFocus();

    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByLabelText("Your reply")).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Reply to this review" })
    ).toHaveFocus();
  });

  it("posts a reply and focuses it once it shows", async () => {
    const signed = {
      id: "new-reply",
      pubkey: SELLER,
      created_at: 1_700_200_000,
      kind: 1111,
      tags: buildReviewReplyTags({
        reviewerPubkey: ALICE,
        reviewEventId: "review-v1",
        merchantPubkey: SELLER,
        d: D,
      }),
      content: "Thanks!",
      sig: "sig",
    };
    publishMock.mockResolvedValue(signed);
    const onReplyPublished = jest.fn();
    const { rerender } = render(card({ canReply: true, onReplyPublished }));

    await userEvent.click(
      screen.getByRole("button", { name: "Reply to this review" })
    );
    await userEvent.type(screen.getByLabelText("Your reply"), "Thanks!");
    await userEvent.click(screen.getByRole("button", { name: "Post reply" }));
    await waitFor(() => expect(onReplyPublished).toHaveBeenCalledWith(signed));

    // The section passes the new reply down.
    rerender(
      card({
        canReply: true,
        onReplyPublished,
        reply: {
          id: signed.id,
          reviewerPubkey: ALICE,
          content: signed.content,
          createdAt: signed.created_at,
          repliedToEventId: "review-v1",
          versionIds: [signed.id],
        },
      })
    );
    expect(screen.getByRole("group", { name: "Seller reply" })).toHaveFocus();
    expect(screen.queryByLabelText("Your reply")).not.toBeInTheDocument();
  });
});
