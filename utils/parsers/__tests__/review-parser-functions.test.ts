import {
  getRatingValue,
  calculateWeightedScore,
  getCountedRatings,
  getRatingsByCategory,
  getReviewScore,
  isLegacyFormReview,
  parseRatingValue,
} from "../review-parser-functions";

// A review with exactly the old Shopstr form's shape.
const legacyTags = (
  thumb: string,
  value: string,
  quality: string,
  delivery: string,
  communication: string
): string[][] => [
  ["d", "a:30402:merchant:listing"],
  ["rating", thumb, "thumb"],
  ["rating", value, "value"],
  ["rating", quality, "quality"],
  ["rating", delivery, "delivery"],
  ["rating", communication, "communication"],
];

describe("parseRatingValue", () => {
  it("keeps values between 0 and 1", () => {
    expect(parseRatingValue("0")).toBe(0);
    expect(parseRatingValue("0.25")).toBe(0.25);
    expect(parseRatingValue("1")).toBe(1);
  });

  it("clamps out of range values", () => {
    expect(parseRatingValue("5")).toBe(1);
    expect(parseRatingValue("-1e9")).toBe(0);
  });

  it("ignores values that are not finite numbers", () => {
    expect(parseRatingValue("great")).toBeUndefined();
    expect(parseRatingValue("NaN")).toBeUndefined();
    expect(parseRatingValue("Infinity")).toBeUndefined();
    expect(parseRatingValue("")).toBeUndefined();
    expect(parseRatingValue(undefined)).toBeUndefined();
  });
});

describe("getRatingValue", () => {
  const sampleTags: string[][] = [
    ["rating", "0.5", "thumb"],
    ["rating", "5", "shipping"],
    ["p", "some_pubkey_here"],
  ];

  it("returns the clamped value of an existing rating tag", () => {
    expect(getRatingValue(sampleTags, "thumb")).toBe(0.5);
    expect(getRatingValue(sampleTags, "shipping")).toBe(1);
  });

  it("returns 0 when the rating is missing", () => {
    expect(getRatingValue(sampleTags, "quality")).toBe(0);
    expect(getRatingValue([], "thumb")).toBe(0);
  });
});

describe("getReviewScore", () => {
  it("uses the thumb alone when there are no other ratings", () => {
    expect(getReviewScore([["rating", "1", "thumb"]])).toBe(1);
    expect(getReviewScore([["rating", "0", "thumb"]])).toBe(0);
  });

  it("gives the thumb half and splits the rest", () => {
    expect(
      getReviewScore([
        ["rating", "1", "thumb"],
        ["rating", "1", "quality"],
        ["rating", "0", "delivery"],
        ["rating", "0", "value"],
        ["rating", "1", "accuracy"],
      ])
    ).toBe(0.75);
    expect(
      getReviewScore([
        ["rating", "1", "thumb"],
        ["rating", "1", "quality"],
        ["rating", "0", "delivery"],
      ])
    ).toBe(0.75);
  });

  it("only averages the traits that were rated", () => {
    // Overall 👍, three traits 👍, one skipped.
    expect(
      getReviewScore([
        ["rating", "1", "thumb"],
        ["rating", "1", "quality"],
        ["rating", "1", "accuracy"],
        ["rating", "1", "value"],
      ])
    ).toBe(1);
    // Overall 👍, three traits 👍, one explicit 👎.
    expect(
      getReviewScore([
        ["rating", "1", "thumb"],
        ["rating", "1", "quality"],
        ["rating", "1", "accuracy"],
        ["rating", "1", "value"],
        ["rating", "0", "delivery"],
      ])
    ).toBe(0.875);
    // Overall 👍, every trait skipped.
    expect(getReviewScore([["rating", "1", "thumb"]])).toBe(1);
    // Overall 👎, quality 👍: one trait carries the whole other half.
    expect(
      getReviewScore([
        ["rating", "0", "thumb"],
        ["rating", "1", "quality"],
      ])
    ).toBe(0.5);
  });

  it("reads the unticked traits of an old form review as not rated", () => {
    expect(getReviewScore(legacyTags("1", "0", "0", "0", "0"))).toBe(1);
    expect(getReviewScore(legacyTags("1", "1", "0", "0", "0"))).toBe(1);
    expect(getReviewScore(legacyTags("1", "1", "1", "1", "1"))).toBe(1);
    expect(getReviewScore(legacyTags("0", "0", "0", "0", "0"))).toBe(0);
    expect(getReviewScore(legacyTags("0", "0", "1", "0", "0"))).toBe(0.5);
  });

  it("averages the ratings when there is no thumb", () => {
    expect(
      getReviewScore([
        ["rating", "1", "quality"],
        ["rating", "0", "delivery"],
      ])
    ).toBe(0.5);
  });

  it("returns null when there is no valid rating", () => {
    expect(getReviewScore([["p", "x"]])).toBeNull();
    expect(getReviewScore([["rating", "great", "thumb"]])).toBeNull();
  });

  it("stays between 0 and 1 for forged values", () => {
    expect(
      getReviewScore([
        ["rating", "-1e9", "thumb"],
        ["rating", "1e9", "quality"],
      ])
    ).toBe(0.5);
    expect(getReviewScore([["rating", "1e9", "thumb"]])).toBe(1);
  });

  it("ignores invalid categories and counts each category once", () => {
    expect(
      getReviewScore([
        ["rating", "1", "thumb"],
        ["rating", "oops", "quality"],
        ["rating", "0", "delivery"],
        ["rating", "1", "delivery"],
      ])
    ).toBe(1);
  });
});

describe("isLegacyFormReview", () => {
  it("is true for exactly the five old categories with 0 or 1 values", () => {
    expect(
      isLegacyFormReview(
        getRatingsByCategory(legacyTags("1", "0", "1", "0", "1"))
      )
    ).toBe(true);
  });

  it("is false with a missing key, an extra key or a fractional value", () => {
    const missing = legacyTags("1", "0", "0", "0", "0").slice(0, -1);
    const extra = [
      ...legacyTags("1", "0", "0", "0", "0"),
      ["rating", "1", "packaging"],
    ];
    const fractional = legacyTags("1", "0.5", "0", "0", "0");
    const replaced = [
      ...legacyTags("1", "0", "0", "0", "0").slice(0, -1),
      ["rating", "0", "accuracy"],
    ];
    for (const tags of [missing, extra, fractional, replaced]) {
      expect(isLegacyFormReview(getRatingsByCategory(tags))).toBe(false);
    }
  });
});

describe("getCountedRatings", () => {
  it("drops only the 0 valued traits of an old form review and keeps the thumb", () => {
    expect(getCountedRatings(legacyTags("0", "1", "0", "1", "0"))).toEqual(
      new Map([
        ["thumb", 0],
        ["value", 1],
        ["delivery", 1],
      ])
    );
  });

  it("leaves reviews of any other shape as published", () => {
    const tags = [
      ...legacyTags("1", "0", "0", "0", "0"),
      ["rating", "1", "packaging"],
    ];
    expect(getCountedRatings(tags)).toEqual(getRatingsByCategory(tags));
    const newForm = [
      ["rating", "1", "thumb"],
      ["rating", "0", "quality"],
      ["rating", "0", "delivery"],
    ];
    expect(getCountedRatings(newForm)).toEqual(getRatingsByCategory(newForm));
  });

  it("gives the same result when applied again", () => {
    const counted = getCountedRatings(legacyTags("1", "0", "1", "0", "0"));
    const again = getCountedRatings(
      [...counted].map(([key, value]) => ["rating", String(value), key])
    );
    expect(again).toEqual(counted);
  });
});

describe("calculateWeightedScore", () => {
  it("returns the review score", () => {
    expect(
      calculateWeightedScore([
        ["rating", "1", "thumb"],
        ["rating", "0", "quality"],
      ])
    ).toBe(0.5);
  });

  it("returns 0 when there are no valid ratings", () => {
    expect(calculateWeightedScore([["p", "x"]])).toBe(0);
  });
});
