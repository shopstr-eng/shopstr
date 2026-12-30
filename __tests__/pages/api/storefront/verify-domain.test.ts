import type { NextApiRequest, NextApiResponse } from "next";
import {
  finalizeEvent,
  generateSecretKey,
  getPublicKey,
} from "nostr-tools/pure";
import {
  SIGNED_EVENT_HEADER,
  buildCustomDomainVerifyProof,
  buildSignedHttpRequestProofTemplate,
} from "@/utils/nostr/request-auth";

const queryMock = jest.fn();
const mockResolveCname = jest.fn();
const mockResolve4 = jest.fn();
const mockResolveTxt = jest.fn();

jest.mock("@/utils/db/db-service", () => ({
  getDbPool: () => ({ query: (...args: unknown[]) => queryMock(...args) }),
}));
jest.mock("dns", () => ({
  resolveCname: (...args: unknown[]) => mockResolveCname(...args),
  resolve4: (...args: unknown[]) => mockResolve4(...args),
  resolveTxt: (...args: unknown[]) => mockResolveTxt(...args),
}));

import handler from "@/pages/api/storefront/verify-domain";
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

type TxtRecords = (pubkey: string) => string[][];

// The ownership record a signer publishes for their own pubkey.
const ownRecord: TxtRecords = (pubkey) => [[`shopstr-verify=${pubkey}`]];

async function verify(
  options: {
    signed?: boolean;
    body?: Record<string, unknown>;
    txt?: TxtRecords;
  } = {}
) {
  const { signed = true, body = {}, txt } = options;
  const sk = generateSecretKey();
  const pubkey = getPublicKey(sk);
  const headers: Record<string, string> = {};
  if (txt) {
    mockResolveTxt.mockImplementation(
      (host: string, cb: (err: Error | null, records?: string[][]) => void) =>
        host === "_shopstr-verify.shop.example.com"
          ? cb(null, txt(pubkey))
          : cb(new Error("ENODATA"))
    );
  }

  if (signed) {
    const signedEvent = finalizeEvent(
      buildSignedHttpRequestProofTemplate(buildCustomDomainVerifyProof(pubkey)),
      sk
    );
    headers[SIGNED_EVENT_HEADER] = JSON.stringify(signedEvent);
  }

  const req = {
    method: "POST",
    body,
    headers,
    socket: { remoteAddress: "127.0.0.1" },
  } as unknown as NextApiRequest;
  const res = createResponse();
  await handler(req, res as unknown as NextApiResponse);
  return { res, pubkey };
}

describe("/api/storefront/verify-domain", () => {
  beforeEach(() => {
    queryMock.mockReset();
    mockResolveCname.mockReset();
    mockResolve4.mockReset();
    mockResolveTxt.mockReset();
    __resetRateLimitBuckets();
    queryMock.mockResolvedValue({ rows: [{ domain: "shop.example.com" }] });
    mockResolveCname.mockImplementation(
      (_d: string, cb: (err: Error | null, records?: string[]) => void) =>
        cb(new Error("ENODATA"))
    );
    mockResolve4.mockImplementation(
      (_d: string, cb: (err: Error | null, addresses?: string[]) => void) =>
        cb(new Error("ENOTFOUND"))
    );
    mockResolveTxt.mockImplementation(
      (_d: string, cb: (err: Error | null, records?: string[][]) => void) =>
        cb(new Error("ENODATA"))
    );
  });

  it("marks the domain verified with a Shopstr CNAME and the ownership record", async () => {
    mockResolveCname.mockImplementationOnce(
      (_d: string, cb: (err: Error | null, records?: string[]) => void) =>
        cb(null, ["edge.shopstr.market"])
    );

    const { res, pubkey } = await verify({ txt: ownRecord });

    expect(res.jsonBody).toMatchObject({
      domain: "shop.example.com",
      verified: true,
    });
    expect(queryMock).toHaveBeenCalledWith(
      expect.stringContaining("SET verified = true"),
      [pubkey]
    );
  });

  it("does not verify a CNAME that only ends with the target text", async () => {
    mockResolveCname.mockImplementationOnce(
      (_d: string, cb: (err: Error | null, records?: string[]) => void) =>
        cb(null, ["evilshopstr.market"])
    );

    const { res } = await verify();

    expect((res.jsonBody as { verified: boolean }).verified).toBe(false);
    expect(queryMock).toHaveBeenCalledTimes(1);
  });

  it("verifies through an A record that matches Shopstr", async () => {
    mockResolve4.mockImplementationOnce(
      (_d: string, cb: (err: Error | null, addresses?: string[]) => void) =>
        cb(null, ["34.111.179.208"])
    );

    const { res } = await verify({ txt: ownRecord });

    expect((res.jsonBody as { verified: boolean }).verified).toBe(true);
  });

  it.each<[string, TxtRecords | undefined]>([
    ["no ownership record", undefined],
    [
      "an ownership record for another pubkey",
      () => [[`shopstr-verify=${"b".repeat(64)}`]],
    ],
  ])("does not verify a Shopstr CNAME with %s", async (_, txt) => {
    mockResolveCname.mockImplementationOnce(
      (_d: string, cb: (err: Error | null, records?: string[]) => void) =>
        cb(null, ["shopstr.market"])
    );

    const { res } = await verify({ txt });

    expect(res.jsonBody).toMatchObject({
      verified: false,
      message: expect.stringContaining("_shopstr-verify.shop.example.com"),
    });
    expect(queryMock).toHaveBeenCalledTimes(1);
  });

  it("does not verify an ownership record alone, without DNS pointing at Shopstr", async () => {
    const { res } = await verify({ txt: ownRecord });

    expect((res.jsonBody as { verified: boolean }).verified).toBe(false);
    expect(queryMock).toHaveBeenCalledTimes(1);
  });

  it("does not verify when DNS is not set up", async () => {
    const { res } = await verify();

    expect((res.jsonBody as { verified: boolean }).verified).toBe(false);
    expect(queryMock).toHaveBeenCalledTimes(1);
  });

  it("answers 404 when the pubkey has no domain", async () => {
    queryMock.mockResolvedValueOnce({ rows: [] });
    const { res } = await verify();
    expect(res.statusCode).toBe(404);
  });

  it("answers 401 when the signed Nostr proof is missing", async () => {
    const { res } = await verify({
      signed: false,
      body: { pubkey: "victim-pubkey" },
    });
    expect(res.statusCode).toBe(401);
    expect(queryMock).not.toHaveBeenCalled();
    expect(mockResolveCname).not.toHaveBeenCalled();
  });

  it("uses the signed event pubkey and ignores req.body.pubkey", async () => {
    mockResolveCname.mockImplementationOnce(
      (_d: string, cb: (err: Error | null, records?: string[]) => void) =>
        cb(null, ["shopstr.market"])
    );

    const { res, pubkey } = await verify({
      body: { pubkey: "spoofed-body-pubkey" },
      txt: ownRecord,
    });

    expect(res.statusCode).toBe(200);
    expect(queryMock).toHaveBeenNthCalledWith(
      1,
      "SELECT domain FROM custom_domains WHERE pubkey = $1",
      [pubkey]
    );
    expect(queryMock).toHaveBeenNthCalledWith(
      2,
      "UPDATE custom_domains SET verified = true, updated_at = NOW() WHERE pubkey = $1",
      [pubkey]
    );
  });
});
