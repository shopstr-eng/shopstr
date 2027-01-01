import type { NextApiRequest, NextApiResponse } from "next";
import { MintQuoteState } from "@cashu/cashu-ts";

const checkMintQuoteBolt11Mock = jest.fn();
const loadMintMock = jest.fn();
const consumeInventoryReservationMock = jest.fn();
const releaseInventoryReservationMock = jest.fn();

jest.mock("@cashu/cashu-ts", () => {
  const actual = jest.requireActual("@cashu/cashu-ts");
  return {
    ...actual,
    Mint: jest.fn().mockImplementation((url: string) => ({ url })),
    Wallet: jest.fn().mockImplementation(() => ({
      loadMint: (...args: unknown[]) => loadMintMock(...args),
      checkMintQuoteBolt11: (...args: unknown[]) =>
        checkMintQuoteBolt11Mock(...args),
    })),
  };
});

jest.mock("@/utils/db/inventory-service", () => ({
  consumeInventoryReservation: (...args: unknown[]) =>
    consumeInventoryReservationMock(...args),
  releaseInventoryReservation: (...args: unknown[]) =>
    releaseInventoryReservationMock(...args),
}));

import confirmHandler from "@/pages/api/payments/confirm-mint-quote";
import releaseHandler from "@/pages/api/payments/release-mint-quote";
import { __resetRateLimitBuckets } from "@/utils/rate-limit";

function createResponse() {
  return {
    statusCode: 200,
    jsonBody: undefined as unknown,
    headers: {} as Record<string, string>,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.jsonBody = payload;
      return this;
    },
    setHeader(name: string, value: string) {
      this.headers[name] = value;
      return this;
    },
  };
}

function createRequest(body: unknown, method = "POST"): NextApiRequest {
  return {
    method,
    headers: {},
    socket: { remoteAddress: "127.0.0.1" },
    body,
  } as NextApiRequest;
}

describe("confirm-mint-quote and release-mint-quote", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    __resetRateLimitBuckets();
    loadMintMock.mockResolvedValue(undefined);
    consumeInventoryReservationMock.mockResolvedValue(1);
    releaseInventoryReservationMock.mockResolvedValue(1);
  });

  it("rejects forged/unpaid confirmation when the Cashu mint reports UNPAID", async () => {
    checkMintQuoteBolt11Mock.mockResolvedValue({
      state: MintQuoteState.UNPAID,
    });
    const res = createResponse();

    await confirmHandler(
      createRequest({ quoteId: "quote-unpaid-1" }),
      res as unknown as NextApiResponse
    );

    expect(res.statusCode).toBe(402);
    expect(res.jsonBody).toMatchObject({
      confirmed: false,
      state: MintQuoteState.UNPAID,
    });
    expect(consumeInventoryReservationMock).not.toHaveBeenCalled();
  });

  it("consumes reservation when the Cashu mint confirms PAID", async () => {
    checkMintQuoteBolt11Mock.mockResolvedValue({
      state: MintQuoteState.PAID,
    });
    const res = createResponse();

    await confirmHandler(
      createRequest({ quoteId: "quote-paid-1" }),
      res as unknown as NextApiResponse
    );

    expect(res.statusCode).toBe(200);
    expect(res.jsonBody).toEqual({
      confirmed: true,
      state: MintQuoteState.PAID,
    });
    expect(consumeInventoryReservationMock).toHaveBeenCalledWith(
      "mint_quote",
      "quote-paid-1"
    );
  });

  it("handles duplicate confirmation calls idempotently when mint reports ISSUED", async () => {
    checkMintQuoteBolt11Mock.mockResolvedValue({
      state: MintQuoteState.ISSUED,
    });

    const res1 = createResponse();
    await confirmHandler(
      createRequest({ quoteId: "quote-issued-1" }),
      res1 as unknown as NextApiResponse
    );
    const res2 = createResponse();
    await confirmHandler(
      createRequest({ quoteId: "quote-issued-1" }),
      res2 as unknown as NextApiResponse
    );

    expect(res1.statusCode).toBe(200);
    expect(res2.statusCode).toBe(200);
    expect(consumeInventoryReservationMock).toHaveBeenCalledTimes(2);
    expect(consumeInventoryReservationMock).toHaveBeenNthCalledWith(
      1,
      "mint_quote",
      "quote-issued-1"
    );
  });

  it("releases unpaid quote when mint confirms UNPAID", async () => {
    checkMintQuoteBolt11Mock.mockResolvedValue({
      state: MintQuoteState.UNPAID,
    });
    const res = createResponse();

    await releaseHandler(
      createRequest({ quoteId: "quote-cancel-1" }),
      res as unknown as NextApiResponse
    );

    expect(res.statusCode).toBe(200);
    expect(res.jsonBody).toEqual({ released: true });
    expect(releaseInventoryReservationMock).toHaveBeenCalledWith(
      "mint_quote",
      "quote-cancel-1"
    );
  });

  it("refuses to release a quote that is already PAID at the mint", async () => {
    checkMintQuoteBolt11Mock.mockResolvedValue({
      state: MintQuoteState.PAID,
    });
    const res = createResponse();

    await releaseHandler(
      createRequest({ quoteId: "quote-paid-cancel-1" }),
      res as unknown as NextApiResponse
    );

    expect(res.statusCode).toBe(409);
    expect(releaseInventoryReservationMock).not.toHaveBeenCalled();
    expect(consumeInventoryReservationMock).toHaveBeenCalledWith(
      "mint_quote",
      "quote-paid-cancel-1"
    );
  });
});
