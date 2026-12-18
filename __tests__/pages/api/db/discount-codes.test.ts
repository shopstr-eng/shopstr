const addDiscountCodeMock = jest.fn();
const extractSignedEventFromRequestMock = jest.fn();
const verifySignedHttpRequestProofMock = jest.fn();

jest.mock("@/utils/db/db-service", () => ({
  addDiscountCode: (...args: unknown[]) => addDiscountCodeMock(...args),
  getDiscountCodesByPubkey: jest.fn(),
  validateDiscountCode: jest.fn(),
  deleteDiscountCode: jest.fn(),
}));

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
import { DISCOUNT_PERCENTAGE_ERROR } from "@/utils/cart-discounts";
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
});
