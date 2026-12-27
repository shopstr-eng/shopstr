const addDiscountCodeMock = jest.fn();
const getDiscountCodesByPubkeyMock = jest.fn();
const validateDiscountCodeMock = jest.fn();
const deleteDiscountCodeMock = jest.fn();
const extractSignedEventFromRequestMock = jest.fn();
const verifySignedHttpRequestProofMock = jest.fn();

jest.mock("@/utils/db/db-service", () => {
  class DatabaseUnavailableError extends Error {
    constructor(message = "Database unavailable") {
      super(message);
      this.name = "DatabaseUnavailableError";
    }
  }

  return {
    DatabaseUnavailableError,
    addDiscountCode: (...args: unknown[]) => addDiscountCodeMock(...args),
    getDiscountCodesByPubkey: (...args: unknown[]) =>
      getDiscountCodesByPubkeyMock(...args),
    validateDiscountCode: (...args: unknown[]) =>
      validateDiscountCodeMock(...args),
    deleteDiscountCode: (...args: unknown[]) => deleteDiscountCodeMock(...args),
  };
});

jest.mock("@/utils/nostr/request-auth", () => ({
  buildDiscountCodeCreateProof: (payload: unknown) => payload,
  buildDiscountCodeDeleteProof: (payload: unknown) => payload,
  buildDiscountCodesListProof: (payload: unknown) => payload,
  extractSignedEventFromRequest: (...args: unknown[]) =>
    extractSignedEventFromRequestMock(...args),
  verifySignedHttpRequestProof: (...args: unknown[]) =>
    verifySignedHttpRequestProofMock(...args),
}));

import type { NextApiRequest, NextApiResponse } from "next";
import handler from "@/pages/api/db/discount-codes";
import { DatabaseUnavailableError } from "@/utils/db/db-service";
import { __resetRateLimitBuckets } from "@/utils/rate-limit";

function createResponse() {
  return {
    statusCode: 200,
    jsonBody: undefined as unknown,
    headers: {} as Record<string, string | number>,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.jsonBody = payload;
      return this;
    },
    setHeader(name: string, value: string | number) {
      this.headers[name] = value;
      return this;
    },
  };
}

function createRequest(body: unknown): NextApiRequest {
  return {
    method: "POST",
    body,
    headers: {},
    query: {},
    socket: { remoteAddress: "127.0.0.1" },
  } as unknown as NextApiRequest;
}

async function post(discountPercentage: unknown) {
  const res = createResponse();
  await handler(
    createRequest({ code: "SUMMER", pubkey: "seller", discountPercentage }),
    res as unknown as NextApiResponse
  );
  return res;
}

describe("POST /api/db/discount-codes", () => {
  beforeEach(() => {
    __resetRateLimitBuckets();
    addDiscountCodeMock.mockReset();
    addDiscountCodeMock.mockResolvedValue(undefined);
    extractSignedEventFromRequestMock.mockReturnValue({});
    verifySignedHttpRequestProofMock.mockReturnValue({ ok: true });
  });

  it.each([0.01, 0.5, 19.99, 20, 100])(
    "saves a discount of %p percent",
    async (value) => {
      const res = await post(value);

      expect(res.statusCode).toBe(200);
      expect(addDiscountCodeMock).toHaveBeenCalledWith(
        "SUMMER",
        "seller",
        value,
        undefined
      );
    }
  );

  it.each([150, 100.01, 100.001, -5, 0, 0.001, 10.123, Number.NaN, "20"])(
    "answers 400 without touching the database for %p",
    async (value) => {
      const res = await post(value);

      expect(res.statusCode).toBe(400);
      expect(res.jsonBody).toEqual({
        error: DISCOUNT_PERCENTAGE_ERROR,
      });
      expect(addDiscountCodeMock).not.toHaveBeenCalled();
    }
  );

  it("still reports a missing discount as a missing field", async () => {
    const res = await post(undefined);

    expect(res.statusCode).toBe(400);
    expect(res.jsonBody).toEqual({ error: "Missing required fields" });
  });

  it.each([
    { code: ["SAVE"], pubkey: "seller", discountPercentage: 10 },
    { code: "   ", pubkey: "seller", discountPercentage: 10 },
    { code: "SAVE", pubkey: ["seller"], discountPercentage: 10 },
    { code: "SAVE", pubkey: "   ", discountPercentage: 10 },
  ])("rejects non-string or blank code/pubkey in POST: %p", async (body) => {
    const res = createResponse();
    await handler(createRequest(body), res as unknown as NextApiResponse);

    expect(res.statusCode).toBe(400);
    expect(addDiscountCodeMock).not.toHaveBeenCalled();
  });

  it.each(["bad", 1.5, -1, 0, Number.NaN])(
    "rejects invalid expiration %p with 400",
    async (expiration) => {
      const res = createResponse();
      await handler(
        createRequest({
          code: "SUMMER",
          pubkey: "seller",
          discountPercentage: 20,
          expiration,
        }),
        res as unknown as NextApiResponse
      );

      expect(res.statusCode).toBe(400);
      expect(res.jsonBody).toEqual({
        error: "expiration must be a positive integer Unix timestamp",
      });
      expect(addDiscountCodeMock).not.toHaveBeenCalled();
    }
  );
});

describe("GET and DELETE /api/db/discount-codes", () => {
  beforeEach(() => {
    __resetRateLimitBuckets();
    getDiscountCodesByPubkeyMock.mockReset();
    validateDiscountCodeMock.mockReset();
    deleteDiscountCodeMock.mockReset();
    extractSignedEventFromRequestMock.mockReturnValue({});
    verifySignedHttpRequestProofMock.mockReturnValue({ ok: true });
  });

  it("rejects duplicate/array query params with 400 during GET validation", async () => {
    const res = createResponse();
    await handler(
      {
        method: "GET",
        query: {
          validate: "true",
          code: ["SAVE10", "OTHER"],
          pubkey: "seller",
        },
        headers: {},
        socket: { remoteAddress: "127.0.0.1" },
      } as unknown as NextApiRequest,
      res as unknown as NextApiResponse
    );

    expect(res.statusCode).toBe(400);
    expect(validateDiscountCodeMock).not.toHaveBeenCalled();
  });

  it("calls validateDiscountCode with { rethrow: true } and returns 503 on DB outage", async () => {
    validateDiscountCodeMock.mockRejectedValueOnce(
      new DatabaseUnavailableError("db down")
    );

    const res = createResponse();
    await handler(
      {
        method: "GET",
        query: { validate: "true", code: "SAVE10", pubkey: "seller" },
        headers: {},
        socket: { remoteAddress: "127.0.0.1" },
      } as unknown as NextApiRequest,
      res as unknown as NextApiResponse
    );

    expect(validateDiscountCodeMock).toHaveBeenCalledWith("SAVE10", "seller", {
      rethrow: true,
    });
    expect(res.statusCode).toBe(503);
    expect(res.jsonBody).toEqual({
      error: "Service temporarily unavailable. Please try again.",
      reason: "database_unavailable",
    });
  });

  it("rejects array pubkey in GET list mode with 400", async () => {
    const res = createResponse();
    await handler(
      {
        method: "GET",
        query: { pubkey: ["a", "b"] },
        headers: {},
        socket: { remoteAddress: "127.0.0.1" },
      } as unknown as NextApiRequest,
      res as unknown as NextApiResponse
    );

    expect(res.statusCode).toBe(400);
    expect(getDiscountCodesByPubkeyMock).not.toHaveBeenCalled();
  });

  it("rejects blank or array code/pubkey in DELETE with 400", async () => {
    const res = createResponse();
    await handler(
      {
        method: "DELETE",
        body: { code: ["SAVE10"], pubkey: "   " },
        headers: {},
        query: {},
        socket: { remoteAddress: "127.0.0.1" },
      } as unknown as NextApiRequest,
      res as unknown as NextApiResponse
    );

    expect(res.statusCode).toBe(400);
    expect(deleteDiscountCodeMock).not.toHaveBeenCalled();
  });
});
