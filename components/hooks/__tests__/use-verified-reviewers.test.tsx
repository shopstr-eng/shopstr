import { act, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { useVerifiedReviewers } from "../use-verified-reviewers";
import { clearVerifiedReviewersCache } from "@/utils/db/verified-reviewers-client";
import type { ProductReview } from "@/utils/parsers/product-reviews";

const MERCHANT = "a".repeat(64);

const reviewBy = (reviewerPubkey: string): ProductReview => ({
  reviewerPubkey,
  comment: "",
  ratings: new Map([["thumb", 1]]),
  score: 1,
});

function Consumer({
  name,
  merchantPubkey = MERCHANT,
  productDTag = "listing",
  reviews,
}: {
  name: string;
  merchantPubkey?: string;
  productDTag?: string;
  reviews: ProductReview[];
}) {
  const verified = useVerifiedReviewers(merchantPubkey, productDTag, reviews);
  return <p data-testid={name}>{[...verified].sort().join(",")}</p>;
}

describe("useVerifiedReviewers", () => {
  const fetchMock = jest.fn();
  const ok = (body: unknown) => ({ ok: true, json: async () => body });

  beforeEach(() => {
    clearVerifiedReviewersCache();
    fetchMock.mockReset();
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  it("sends one request for the title summary and the section together", async () => {
    fetchMock.mockResolvedValue(ok({ verifiedReviewers: ["r1"] }));
    const reviews = [reviewBy("r1"), reviewBy("r2")];

    render(
      <>
        <Consumer name="title" reviews={reviews} />
        <Consumer name="section" reviews={[...reviews].reverse()} />
      </>
    );

    expect(await screen.findAllByText("r1")).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not fetch without reviews or without a d tag", async () => {
    render(
      <>
        <Consumer name="none" reviews={[]} />
        <Consumer name="no-d" productDTag="" reviews={[reviewBy("r1")]} />
      </>
    );
    await act(async () => {});

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not return a set fetched for another listing", async () => {
    fetchMock.mockResolvedValueOnce(ok({ verifiedReviewers: ["r1"] }));
    const reviews = [reviewBy("r1")];
    const { rerender } = render(<Consumer name="c" reviews={reviews} />);
    expect(await screen.findByText("r1")).toBeInTheDocument();

    // The next listing's answer is still pending.
    fetchMock.mockReturnValue(new Promise(() => {}));
    rerender(<Consumer name="c" productDTag="other" reviews={reviews} />);

    expect(screen.getByTestId("c")).toBeEmptyDOMElement();
  });
});
