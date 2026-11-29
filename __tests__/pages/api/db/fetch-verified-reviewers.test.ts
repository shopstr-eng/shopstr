const getVerifiedReviewersMock = jest.fn();
const applyRateLimitMock = jest.fn();

jest.mock("@/utils/db/db-service", () => ({
  getVerifiedReviewers: (...args: unknown[]) =>
    getVerifiedReviewersMock(...args),
}));

jest.mock("@/utils/rate-limit", () => ({
  applyRateLimit: (...args: unknown[]) => applyRateLimitMock(...args),
}));

import type { NextApiRequest, NextApiResponse } from "next";
import handler from "@/pages/api/db/fetch-verified-reviewers";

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

describe("/api/db/fetch-verified-reviewers", () => {
  beforeEach(() => {
    getVerifiedReviewersMock.mockReset();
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
    expect(getVerifiedReviewersMock).not.toHaveBeenCalled();
  });

  it("stops when rate limited", async () => {
    applyRateLimitMock.mockReturnValue(false);
    const res = createResponse();

    await handler(makeRequest({ merchantPubkey: MERCHANT, d: "listing" }), res);

    expect(applyRateLimitMock).toHaveBeenCalledWith(
      expect.anything(),
      res,
      "fetch-verified-reviewers",
      { limit: 300, windowMs: 60_000 }
    );
    expect(getVerifiedReviewersMock).not.toHaveBeenCalled();
  });

  it.each([
    ["a missing merchantPubkey", { d: "listing" }],
    ["an uppercase merchantPubkey", { merchantPubkey: "A".repeat(64), d: "x" }],
    ["a short merchantPubkey", { merchantPubkey: "a".repeat(63), d: "x" }],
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
    expect(getVerifiedReviewersMock).not.toHaveBeenCalled();
  });

  it("accepts a d at the address length limit", async () => {
    getVerifiedReviewersMock.mockResolvedValue([]);
    const res = createResponse();

    await handler(
      makeRequest({ merchantPubkey: MERCHANT, d: "x".repeat(441) }),
      res
    );

    expect(res.statusCode).toBe(200);
  });

  it("takes no pubkeys from the request: only the listing is passed on", async () => {
    getVerifiedReviewersMock.mockResolvedValue(["b".repeat(64)]);
    const res = createResponse();

    await handler(
      makeRequest({
        merchantPubkey: MERCHANT,
        d: "mug:blue",
        reviewer: "c".repeat(64),
        reviewers: ["c".repeat(64)],
      }),
      res
    );

    expect(getVerifiedReviewersMock).toHaveBeenCalledTimes(1);
    expect(getVerifiedReviewersMock).toHaveBeenCalledWith(MERCHANT, "mug:blue");
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ verifiedReviewers: ["b".repeat(64)] });
    expect(res.headers["Cache-Control"]).toBe(
      "s-maxage=60, stale-while-revalidate=300"
    );
  });

  it("returns 500 without a Cache-Control header on a DB error", async () => {
    getVerifiedReviewersMock.mockRejectedValue(new Error("db down"));
    const consoleError = jest
      .spyOn(console, "error")
      .mockImplementation(() => {});
    const res = createResponse();

    await handler(makeRequest({ merchantPubkey: MERCHANT, d: "listing" }), res);

    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ error: "Failed to fetch verified reviewers" });
    expect(res.headers["Cache-Control"]).toBeUndefined();
    consoleError.mockRestore();
  });
});
