import type { NextApiRequest, NextApiResponse } from "next";
import {
  finalizeEvent,
  generateSecretKey,
  getPublicKey,
} from "nostr-tools/pure";
import {
  SIGNED_EVENT_HEADER,
  buildCustomDomainCreateProof,
  buildSignedHttpRequestProofTemplate,
} from "@/utils/nostr/request-auth";

const queryMock = jest.fn();

jest.mock("@/utils/db/db-service", () => ({
  getDbPool: () => ({ query: (...args: unknown[]) => queryMock(...args) }),
}));

import handler from "@/pages/api/storefront/custom-domain";
import { __resetRateLimitBuckets } from "@/utils/rate-limit";

function createResponse() {
  return {
    statusCode: 200,
    jsonBody: undefined as any,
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

function signedPost(rawDomain: unknown) {
  const sk = generateSecretKey();
  const pubkey = getPublicKey(sk);
  const proofDomain =
    typeof rawDomain === "string" ? rawDomain.toLowerCase().trim() : "";
  const signed = finalizeEvent(
    buildSignedHttpRequestProofTemplate(
      buildCustomDomainCreateProof({ pubkey, domain: proofDomain })
    ),
    sk
  );
  const req = {
    method: "POST",
    body: { domain: rawDomain },
    headers: { [SIGNED_EVENT_HEADER]: JSON.stringify(signed) },
    socket: { remoteAddress: "127.0.0.1" },
  } as unknown as NextApiRequest;
  return { req, pubkey };
}

describe("/api/storefront/custom-domain POST", () => {
  beforeEach(() => {
    queryMock.mockReset();
    queryMock.mockResolvedValue({ rows: [{ slug: "my-shop" }] });
    __resetRateLimitBuckets();
  });

  it("stores a normalized unverified claim for the signer", async () => {
    const { req, pubkey } = signedPost("  Shop.Example.com.  ");
    const res = createResponse();

    await handler(req, res as unknown as NextApiResponse);

    expect(res.statusCode).toBe(200);
    expect(res.jsonBody).toMatchObject({
      domain: "shop.example.com",
      verified: false,
      instructions: {
        host: "shop.example.com",
        txt: {
          type: "TXT",
          host: "_shopstr-verify.shop.example.com",
          value: `shopstr-verify=${pubkey}`,
        },
      },
    });
    expect(queryMock).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO custom_domains"),
      [pubkey, "shop.example.com", "my-shop"]
    );
  });

  it.each([
    "localhost",
    "shopstr.market",
    "evil.shopstr.store",
    "1.2.3.4",
    "a b.com",
  ])(
    "rejects the invalid domain %j without touching the database",
    async (domain) => {
      const { req } = signedPost(domain);
      const res = createResponse();

      await handler(req, res as unknown as NextApiResponse);

      expect(res.statusCode).toBe(400);
      expect(res.jsonBody).toEqual({ error: "Invalid domain" });
      expect(queryMock).not.toHaveBeenCalled();
    }
  );

  it.each([123, { a: 1 }, ["a.com"], ""])(
    "answers 400 instead of crashing for a non-string domain %j",
    async (domain) => {
      const { req } = signedPost(domain);
      const res = createResponse();

      await handler(req, res as unknown as NextApiResponse);

      expect(res.statusCode).toBe(400);
      expect(queryMock).not.toHaveBeenCalled();
    }
  );

  it("still requires a signed proof", async () => {
    const req = {
      method: "POST",
      body: { domain: "shop.example.com" },
      headers: {},
      socket: { remoteAddress: "127.0.0.1" },
    } as unknown as NextApiRequest;
    const res = createResponse();

    await handler(req, res as unknown as NextApiResponse);

    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(queryMock).not.toHaveBeenCalled();
  });

  it("asks for a shop slug first", async () => {
    queryMock.mockResolvedValueOnce({ rows: [] });
    const { req } = signedPost("shop.example.com");
    const res = createResponse();

    await handler(req, res as unknown as NextApiResponse);

    expect(res.statusCode).toBe(400);
    expect(res.jsonBody.error).toMatch(/shop slug/i);
  });

  it("answers 409 when another account holds the domain", async () => {
    queryMock
      .mockResolvedValueOnce({ rows: [{ slug: "my-shop" }] })
      .mockRejectedValueOnce(
        Object.assign(new Error("dup"), { code: "23505" })
      );
    const { req } = signedPost("shop.example.com");
    const res = createResponse();

    await handler(req, res as unknown as NextApiResponse);

    expect(res.statusCode).toBe(409);
  });
});
