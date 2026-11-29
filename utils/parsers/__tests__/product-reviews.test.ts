import {
  INITIAL_VISIBLE_REVIEWS,
  ProductReview,
  sortProductReviews,
  summarizeProductReviews,
  toProductReviews,
  TRAITS,
} from "../product-reviews";

const makeReview = (overrides: Partial<ProductReview> = {}): ProductReview => ({
  reviewerPubkey: "reviewer",
  comment: "",
  createdAt: 100,
  ratings: new Map([["thumb", 1]]),
  score: 1,
  ...overrides,
});

describe("product reviews constants", () => {
  it("shows 3 reviews before Show all and lists the four known traits", () => {
    expect(INITIAL_VISIBLE_REVIEWS).toBe(3);
    expect([...TRAITS]).toEqual([
      "value",
      "quality",
      "delivery",
      "communication",
    ]);
  });
});

describe("toProductReviews", () => {
  it("reads the comment, created_at, ratings and score from fetched entries", () => {
    const reviews = toProductReviews(
      new Map([
        [
          "alice",
          [
            ["comment", "Great product"],
            ["created_at", "1700000000"],
            ["rating", "1", "thumb"],
            ["rating", "0", "value"],
          ],
        ],
      ])
    );

    expect(reviews).toEqual([
      {
        reviewerPubkey: "alice",
        comment: "Great product",
        createdAt: 1700000000,
        ratings: new Map([
          ["thumb", 1],
          ["value", 0],
        ]),
        score: 0.5,
      },
    ]);
  });

  it("accepts the optimistic shape added right after posting", () => {
    const [review] = toProductReviews(
      new Map([
        [
          "bob",
          [
            ["d", "a:30402:seller:listing"],
            ["rating", "1", "thumb"],
            ["rating", "1", "quality"],
          ],
        ],
      ])
    );

    expect(review).toEqual({
      reviewerPubkey: "bob",
      comment: "",
      createdAt: undefined,
      ratings: new Map([
        ["thumb", 1],
        ["quality", 1],
      ]),
      score: 1,
    });
  });

  it("gives an undefined createdAt for an invalid or missing created_at", () => {
    const reviews = toProductReviews(
      new Map([
        [
          "a",
          [
            ["created_at", "soon"],
            ["rating", "1", "thumb"],
          ],
        ],
        [
          "b",
          [
            ["created_at", "0"],
            ["rating", "1", "thumb"],
          ],
        ],
        [
          "c",
          [
            ["created_at", "-5"],
            ["rating", "1", "thumb"],
          ],
        ],
        [
          "d",
          [
            ["created_at", "Infinity"],
            ["rating", "1", "thumb"],
          ],
        ],
        ["e", [["rating", "1", "thumb"]]],
      ])
    );

    expect(reviews.map((review) => review.createdAt)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("skips reviews whose score is null", () => {
    const reviews = toProductReviews(
      new Map([
        [
          "no-rating",
          [
            ["comment", "words only"],
            ["rating", "great", "thumb"],
          ],
        ],
        ["rated", [["rating", "1", "thumb"]]],
      ])
    );

    expect(reviews.map((review) => review.reviewerPubkey)).toEqual(["rated"]);
  });

  it("returns an empty list for undefined input", () => {
    expect(toProductReviews(undefined)).toEqual([]);
  });
});

describe("summarizeProductReviews", () => {
  const withScores = (scores: number[]) =>
    scores.map((score, i) =>
      makeReview({ reviewerPubkey: `r${i}`, score, ratings: new Map() })
    );

  it("uses the same star math as the storefront reviews section", () => {
    const perfect = summarizeProductReviews(withScores([1, 1, 1]));
    expect(perfect.stars.toFixed(1)).toBe("5.0");
    expect(Math.round(perfect.stars)).toBe(5);

    const mixed = summarizeProductReviews(withScores([1, 0.5]));
    expect(mixed.averageScore).toBe(0.75);
    expect(mixed.stars.toFixed(1)).toBe("3.8");
    expect(Math.round(mixed.stars)).toBe(4);

    const bad = summarizeProductReviews(withScores([0, 0]));
    expect(Math.round(bad.stars)).toBe(0);
  });

  it("computes the thumbs up percent only over reviews with a thumb", () => {
    const summary = summarizeProductReviews([
      makeReview({ reviewerPubkey: "a", ratings: new Map([["thumb", 1]]) }),
      makeReview({ reviewerPubkey: "b", ratings: new Map([["thumb", 0]]) }),
      makeReview({ reviewerPubkey: "c", ratings: new Map([["thumb", 1]]) }),
      makeReview({ reviewerPubkey: "d", ratings: new Map([["value", 1]]) }),
    ]);

    expect(summary.count).toBe(4);
    expect(summary.thumbsUpPercent).toBe(67);
  });

  it("gives a null thumbs up percent when no review has a thumb", () => {
    const summary = summarizeProductReviews([
      makeReview({ ratings: new Map([["value", 1]]) }),
    ]);

    expect(summary.thumbsUpPercent).toBeNull();
  });

  it("keeps the trait order fixed, leaves out missing traits and rounds the percents", () => {
    const summary = summarizeProductReviews([
      makeReview({
        reviewerPubkey: "a",
        ratings: new Map([
          ["communication", 1],
          ["value", 1],
          ["sparkle", 1],
        ]),
      }),
      makeReview({
        reviewerPubkey: "b",
        ratings: new Map([
          ["value", 0],
          ["communication", 1],
        ]),
      }),
      makeReview({
        reviewerPubkey: "c",
        ratings: new Map([["value", 1]]),
      }),
    ]);

    expect(summary.traits).toEqual([
      { key: "value", label: "Value", percent: 67, count: 3 },
      {
        key: "communication",
        label: "Communication",
        percent: 100,
        count: 2,
      },
    ]);
  });

  it("gives count 0 for an empty list", () => {
    expect(summarizeProductReviews([])).toEqual({
      count: 0,
      averageScore: 0,
      stars: 0,
      thumbsUpPercent: null,
      traits: [],
    });
  });
});

describe("sortProductReviews", () => {
  const old = makeReview({ reviewerPubkey: "old", createdAt: 100, score: 1 });
  const mid = makeReview({ reviewerPubkey: "mid", createdAt: 200, score: 0 });
  const recent = makeReview({
    reviewerPubkey: "recent",
    createdAt: 300,
    score: 0.5,
  });
  const reviews = [old, mid, recent];

  const order = (list: ProductReview[]) =>
    list.map((review) => review.reviewerPubkey);

  it("sorts newest first", () => {
    expect(order(sortProductReviews(reviews, "newest"))).toEqual([
      "recent",
      "mid",
      "old",
    ]);
  });

  it("sorts the most positive first", () => {
    expect(order(sortProductReviews(reviews, "positive"))).toEqual([
      "old",
      "recent",
      "mid",
    ]);
  });

  it("sorts the most negative first", () => {
    expect(order(sortProductReviews(reviews, "negative"))).toEqual([
      "mid",
      "recent",
      "old",
    ]);
  });

  it("breaks score ties by newest, then by reviewer pubkey", () => {
    const tied = [
      makeReview({ reviewerPubkey: "b", createdAt: 100, score: 1 }),
      makeReview({ reviewerPubkey: "c", createdAt: 200, score: 1 }),
      makeReview({ reviewerPubkey: "a", createdAt: 100, score: 1 }),
    ];

    expect(order(sortProductReviews(tied, "positive"))).toEqual([
      "c",
      "a",
      "b",
    ]);
    expect(order(sortProductReviews(tied, "negative"))).toEqual([
      "c",
      "a",
      "b",
    ]);
    expect(order(sortProductReviews(tied, "newest"))).toEqual(["c", "a", "b"]);
  });

  it("puts a review without a date first under newest", () => {
    const justPosted = makeReview({
      reviewerPubkey: "zzz",
      createdAt: undefined,
    });

    expect(
      order(sortProductReviews([old, justPosted, recent], "newest"))
    ).toEqual(["zzz", "recent", "old"]);
  });

  it("does not change the input array", () => {
    const input = [old, mid, recent];
    sortProductReviews(input, "newest");
    sortProductReviews(input, "negative");

    expect(order(input)).toEqual(["old", "mid", "recent"]);
  });
});
