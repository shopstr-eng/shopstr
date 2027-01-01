const addDiscountCodeMock = jest.fn();
const deleteDiscountCodeMock = jest.fn();

jest.mock("@/utils/db/db-service", () => {
  class DatabaseUnavailableError extends Error {}
  return {
    DatabaseUnavailableError,
    addDiscountCode: (...args: unknown[]) => addDiscountCodeMock(...args),
    getDiscountCodesByPubkey: jest.fn(),
    validateDiscountCode: jest.fn(),
    deleteDiscountCode: (...args: unknown[]) => deleteDiscountCodeMock(...args),
  };
});

import type { NextApiRequest, NextApiResponse } from "next";
import {
  finalizeEvent,
  generateSecretKey,
  getPublicKey,
} from "nostr-tools/pure";
import handler from "@/pages/api/db/discount-codes";
import {
  SIGNED_EVENT_HEADER,
  buildDiscountCodeCreateProof,
  buildDiscountCodeDeleteProof,
  buildSignedHttpRequestProofTemplate,
} from "@/utils/nostr/request-auth";
import { __resetRateLimitBuckets } from "@/utils/rate-limit";

function createResponse() {
  return {
    statusCode: 200,
    jsonBody: undefined as unknown,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.jsonBody = payload;
      return this;
    },
    setHeader() {
      return this;
    },
  };
}

describe("/api/db/discount-codes real proof verification", () => {
  beforeEach(() => {
    __resetRateLimitBuckets();
    addDiscountCodeMock.mockReset().mockResolvedValue(undefined);
    deleteDiscountCodeMock.mockReset().mockResolvedValue(undefined);
  });

  it("accepts real signed POST and DELETE requests with outer whitespace in code", async () => {
    const sk = generateSecretKey();
    const pubkey = getPublicKey(sk);
    const rawCode = " SUMMER20 ";

    const createEvent = finalizeEvent(
      buildSignedHttpRequestProofTemplate(
        buildDiscountCodeCreateProof({
          code: rawCode,
          pubkey,
          discountPercentage: 20,
        })
      ),
      sk
    );

    const postRes = createResponse();
    await handler(
      {
        method: "POST",
        body: { code: rawCode, pubkey, discountPercentage: 20 },
        headers: { [SIGNED_EVENT_HEADER]: JSON.stringify(createEvent) },
        query: {},
        socket: { remoteAddress: "127.0.0.1" },
      } as unknown as NextApiRequest,
      postRes as unknown as NextApiResponse
    );

    expect(postRes.statusCode).toBe(200);
    expect(addDiscountCodeMock).toHaveBeenCalledWith(
      "SUMMER20",
      pubkey,
      20,
      undefined
    );

    const deleteEvent = finalizeEvent(
      buildSignedHttpRequestProofTemplate(
        buildDiscountCodeDeleteProof({ code: rawCode, pubkey })
      ),
      sk
    );

    const deleteRes = createResponse();
    await handler(
      {
        method: "DELETE",
        body: { code: rawCode, pubkey },
        headers: { [SIGNED_EVENT_HEADER]: JSON.stringify(deleteEvent) },
        query: {},
        socket: { remoteAddress: "127.0.0.1" },
      } as unknown as NextApiRequest,
      deleteRes as unknown as NextApiResponse
    );

    expect(deleteRes.statusCode).toBe(200);
    expect(deleteDiscountCodeMock).toHaveBeenCalledWith("SUMMER20", pubkey);
  });

  it("returns 401 when the signed code does not match the request code", async () => {
    const sk = generateSecretKey();
    const pubkey = getPublicKey(sk);

    const mismatchedEvent = finalizeEvent(
      buildSignedHttpRequestProofTemplate(
        buildDiscountCodeCreateProof({
          code: "OTHER20",
          pubkey,
          discountPercentage: 20,
        })
      ),
      sk
    );

    const res = createResponse();
    await handler(
      {
        method: "POST",
        body: { code: " SUMMER20 ", pubkey, discountPercentage: 20 },
        headers: { [SIGNED_EVENT_HEADER]: JSON.stringify(mismatchedEvent) },
        query: {},
        socket: { remoteAddress: "127.0.0.1" },
      } as unknown as NextApiRequest,
      res as unknown as NextApiResponse
    );

    expect(res.statusCode).toBe(401);
    expect(addDiscountCodeMock).not.toHaveBeenCalled();
  });
});
