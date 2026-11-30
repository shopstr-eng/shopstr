import assert from "node:assert/strict";
import test from "node:test";

import {
  calculateReputationStats,
  isLegacyFormReview,
  scoreReview,
} from "../dist/tools/utils/rating-stats.js";

function review(ratings) {
  return {
    id: "a".repeat(64),
    pubkey: "b".repeat(64),
    content: "",
    ratings,
    createdAt: 1,
  };
}

const legacy = (thumb, value, quality, delivery, communication) => ({
  thumb,
  value,
  quality,
  delivery,
  communication,
});

test("an old Shopstr form review counts its unticked 0s as not rated", () => {
  const scored = scoreReview(review(legacy(1, 0, 0, 0, 0)));
  assert.equal(scored.score, 1);
  assert.deepEqual(scored.ratings, { thumb: 1 });

  const ticked = scoreReview(review(legacy(1, 1, 0, 0, 0)));
  assert.equal(ticked.score, 1);
  assert.deepEqual(ticked.ratings, { thumb: 1, value: 1 });
});

test("an old form review keeps its overall thumbs down", () => {
  assert.equal(scoreReview(review(legacy(0, 0, 0, 0, 0))).score, 0);
  const scored = scoreReview(review(legacy(0, 0, 1, 0, 0)));
  assert.equal(scored.score, 0.5);
  assert.deepEqual(scored.ratings, { thumb: 0, quality: 1 });
});

test("reviews of any other shape are scored as published", () => {
  const extraKey = scoreReview(
    review({ ...legacy(1, 0, 0, 0, 0), packaging: 1 })
  );
  assert.equal(extraKey.score, 0.6);
  assert.equal(extraKey.ratings.value, 0);

  const fractional = scoreReview(review(legacy(1, 0.5, 0, 0, 0)));
  assert.equal(fractional.score, 0.563);

  const newForm = scoreReview(review({ thumb: 1, quality: 1, delivery: 0 }));
  assert.equal(newForm.score, 0.75);
  assert.deepEqual(newForm.ratings, { thumb: 1, quality: 1, delivery: 0 });

  assert.equal(isLegacyFormReview(Object.entries(legacy(1, 0, 0, 0))), false);
});

test("the breakdown of old form reviews has no unticked zeros", () => {
  const stats = calculateReputationStats([
    review(legacy(1, 1, 0, 0, 0)),
    review(legacy(1, 0, 1, 0, 0)),
  ]);

  assert.equal(stats.averageScore, 1);
  assert.deepEqual(stats.ratingBreakdown, {
    thumb: { average: 1, count: 2 },
    value: { average: 1, count: 1 },
    quality: { average: 1, count: 1 },
  });
  assert.match(stats.formula, /Shopstr's old form/);
  assert.match(stats.formula, /unticked 0 as not rated/);
});
