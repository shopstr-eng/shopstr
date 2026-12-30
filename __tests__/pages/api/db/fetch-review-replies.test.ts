const fetchReviewRepliesMock = jest.fn();
const applyRateLimitMock = jest.fn();

jest.mock("@/utils/db/db-service", () => ({
  fetchReviewRepliesFromDb: (...args: unknown[]) =>
    fetchReviewRepliesMock(...args),
}));

jest.mock("@/utils/rate-limit", () => ({
  applyRateLimit: (...args: unknown[]) => applyRateLimitMock(...args),
}));

import type { NextApiRequest, NextApiResponse } from "next";
import handler from "@/pages/api/db/fetch-review-replies";

type MockApiResponse = NextApiResponse & {
  body: unknown;
  statusCode: number;
  headers: Record<string, string>;
};

const createResponse = () => {
  const response = {
    statusCode: 200,
    body: undefined as unknown,
    headers: {} as Record<string, string>,
    setHeader(name: string, value: string) {
      this.headers[name] = value;
      return this;
    },
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.body = payload;
      return this;
    },
  };

  return response as unknown as MockApiResponse;
};

const makeRequest = (
  query: NextApiRequest["query"],
  method = "GET"
): NextApiRequest =>
  ({
    method,
    query,
    headers: {},
  }) as Partial<NextApiRequest> as NextApiRequest;

const MERCHANT = "a".repeat(64);

describe("/api/db/fetch-review-replies", () => {
  beforeEach(() => {
    fetchReviewRepliesMock.mockReset();
    applyRateLimitMock.mockReset();
    applyRateLimitMock.mockReturnValue(true);
  });

  it("returns 405 for non-GET requests", async () => {
    const res = createResponse();

    await handler(
      makeRequest({ merchantPubkey: MERCHANT, d: "listing" }, "POST"),
      res
    );

    expect(res.statusCode).toBe(405);
    expect(res.body).toEqual({ error: "Method not allowed" });
    expect(fetchReviewRepliesMock).not.toHaveBeenCalled();
  });

  it("stops when rate limited", async () => {
    applyRateLimitMock.mockReturnValue(false);
    const res = createResponse();

    await handler(makeRequest({ merchantPubkey: MERCHANT, d: "listing" }), res);

    expect(applyRateLimitMock).toHaveBeenCalledWith(
      expect.anything(),
      res,
      "fetch-review-replies",
      { limit: 300, windowMs: 60_000 }
    );
    expect(fetchReviewRepliesMock).not.toHaveBeenCalled();
  });

  it.each([
    ["a missing merchantPubkey", { d: "listing" }],
    ["an uppercase merchantPubkey", { merchantPubkey: "A".repeat(64), d: "x" }],
    ["a short merchantPubkey", { merchantPubkey: "a".repeat(63), d: "x" }],
    ["a non-hex merchantPubkey", { merchantPubkey: "g".repeat(64), d: "x" }],
    [
      "an array merchantPubkey",
      { merchantPubkey: [MERCHANT, MERCHANT], d: "x" },
    ],
    ["a missing d", { merchantPubkey: MERCHANT }],
    ["an empty d", { merchantPubkey: MERCHANT, d: "" }],
    ["an array d", { merchantPubkey: MERCHANT, d: ["x", "y"] }],
    // 30402: + 64 + : = 71 characters, so 442 more is one over 512.
    ["a too-long d", { merchantPubkey: MERCHANT, d: "x".repeat(442) }],
  ])("returns 400 for %s", async (_label, query) => {
    const res = createResponse();

    await handler(makeRequest(query), res);

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: "Invalid listing" });
    expect(fetchReviewRepliesMock).not.toHaveBeenCalled();
  });

  it("accepts a d at the address length limit", async () => {
    fetchReviewRepliesMock.mockResolvedValue([]);
    const res = createResponse();

    await handler(
      makeRequest({ merchantPubkey: MERCHANT, d: "x".repeat(441) }),
      res
    );

    expect(res.statusCode).toBe(200);
  });

  it("passes on only the listing and returns the replies, with no Cache-Control", async () => {
    const replies = [{ id: "reply-1", kind: 1111 }];
    fetchReviewRepliesMock.mockResolvedValue(replies);
    const res = createResponse();

    await handler(
      makeRequest({
        merchantPubkey: MERCHANT,
        d: "mug:blue",
        kind: "34550",
        pubkey: "c".repeat(64),
      }),
      res
    );

    expect(fetchReviewRepliesMock).toHaveBeenCalledTimes(1);
    expect(fetchReviewRepliesMock).toHaveBeenCalledWith(MERCHANT, "mug:blue");
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ replies });
    // A reload right after an edit or delete must not get a cached copy.
    expect(res.headers["Cache-Control"]).toBeUndefined();
  });

  it("returns 500 on a DB error", async () => {
    fetchReviewRepliesMock.mockRejectedValue(new Error("db down"));
    const consoleError = jest
      .spyOn(console, "error")
      .mockImplementation(() => {});
    const res = createResponse();

    await handler(makeRequest({ merchantPubkey: MERCHANT, d: "listing" }), res);

    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ error: "Failed to fetch review replies" });
    consoleError.mockRestore();
  });
});
