import type { NextApiRequest, NextApiResponse } from "next";

const queryMock = jest.fn();
const extractSignedEventFromRequestMock = jest.fn();
const verifySignedHttpRequestProofMock = jest.fn();

jest.mock("@/utils/db/db-service", () => ({
  getDbPool: () => ({
    query: (...args: unknown[]) => queryMock(...args),
  }),
}));

jest.mock("@/utils/nostr/request-auth", () => ({
  extractSignedEventFromRequest: (...args: unknown[]) =>
    extractSignedEventFromRequestMock(...args),
  verifySignedHttpRequestProof: (...args: unknown[]) =>
    verifySignedHttpRequestProofMock(...args),
  buildStorefrontSlugCreateProof: (payload: unknown) => payload,
  buildStorefrontSlugDeleteProof: (pubkey: string) => ({ pubkey }),
}));

import handler from "@/pages/api/storefront/register-slug";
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

function createRequest(method: string, body: unknown): NextApiRequest {
  return {
    method,
    body,
    headers: {},
    socket: { remoteAddress: "127.0.0.1" },
  } as unknown as NextApiRequest;
}

describe("/api/storefront/register-slug", () => {
  beforeEach(() => {
    queryMock.mockReset();
    extractSignedEventFromRequestMock.mockReset();
    verifySignedHttpRequestProofMock.mockReset();
    __resetRateLimitBuckets();
  });

  it("rejects unsigned slug registration attempts", async () => {
    verifySignedHttpRequestProofMock.mockReturnValue({
      ok: false,
      status: 401,
      error:
        "A signed Nostr request proof is required to prove pubkey ownership.",
    });

    const req = createRequest("POST", {
      pubkey: "victim-pubkey",
      slug: "victim-shop",
    });
    const res = createResponse();

    await handler(req, res as unknown as NextApiResponse);

    expect(queryMock).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
    expect(res.jsonBody).toEqual({
      error:
        "A signed Nostr request proof is required to prove pubkey ownership.",
    });
  });

  it("allows signed slug registration for the matching owner", async () => {
    extractSignedEventFromRequestMock.mockReturnValue({
      pubkey: "owner-pubkey",
    });
    verifySignedHttpRequestProofMock.mockReturnValue({
      ok: true,
      status: 200,
    });
    queryMock.mockResolvedValue({ rows: [] });

    const req = createRequest("POST", {
      pubkey: "body-pubkey-is-ignored",
      slug: "Owner Shop!!",
    });
    const res = createResponse();

    await handler(req, res as unknown as NextApiResponse);

    expect(queryMock).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO shop_slugs"),
      ["owner-pubkey", "owner-shop"]
    );
    expect(res.statusCode).toBe(200);
    expect(res.jsonBody).toEqual({ slug: "owner-shop" });
  });

  it("does not end a truncated slug on a hyphen", async () => {
    extractSignedEventFromRequestMock.mockReturnValue({
      pubkey: "owner-pubkey",
    });
    verifySignedHttpRequestProofMock.mockReturnValue({
      ok: true,
      status: 200,
    });
    queryMock.mockResolvedValue({ rows: [] });

    // the 63 character cut lands right after the hyphen
    const req = createRequest("POST", { slug: `${"a".repeat(62)} b` });
    const res = createResponse();

    await handler(req, res as unknown as NextApiResponse);

    expect(res.jsonBody).toEqual({ slug: "a".repeat(62) });
    expect(queryMock).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO shop_slugs"),
      ["owner-pubkey", "a".repeat(62)]
    );
  });

  it.each([12345, { name: "shop" }, ["shop"]])(
    "rejects a slug that is not a string (%p)",
    async (slug) => {
      const req = createRequest("POST", { slug });
      const res = createResponse();

      await handler(req, res as unknown as NextApiResponse);

      expect(queryMock).not.toHaveBeenCalled();
      expect(res.statusCode).toBe(400);
    }
  );

  it("uses the signed event pubkey, ignoring the body pubkey", async () => {
    extractSignedEventFromRequestMock.mockReturnValue({
      pubkey: "owner-pubkey",
    });
    verifySignedHttpRequestProofMock.mockReturnValue({
      ok: true,
      status: 200,
    });
    queryMock.mockResolvedValue({ rows: [] });

    const req = createRequest("DELETE", {
      pubkey: "attacker-pubkey",
    });
    const res = createResponse();

    await handler(req, res as unknown as NextApiResponse);

    expect(queryMock).toHaveBeenCalledWith(
      "DELETE FROM shop_slugs WHERE pubkey = $1",
      ["owner-pubkey"]
    );
    expect(queryMock).toHaveBeenCalledWith(
      "DELETE FROM custom_domains WHERE pubkey = $1",
      ["owner-pubkey"]
    );
    expect(res.statusCode).toBe(200);
  });

  describe("signed registration", () => {
    const signedEvent = { pubkey: "owner-pubkey" };

    beforeEach(() => {
      extractSignedEventFromRequestMock.mockReturnValue(signedEvent);
      verifySignedHttpRequestProofMock.mockReturnValue({
        ok: true,
        status: 200,
      });
      queryMock.mockResolvedValue({ rows: [] });
    });

    const post = async (slug: string) => {
      const res = createResponse();
      await handler(
        createRequest("POST", { slug }),
        res as unknown as NextApiResponse
      );
      return res;
    };

    it("checks the signed proof against the sanitized slug that gets stored", async () => {
      await post("Owner Shop!!");

      // buildStorefrontSlugCreateProof is mocked to return its input
      expect(verifySignedHttpRequestProofMock).toHaveBeenCalledWith(
        signedEvent,
        { pubkey: "owner-pubkey", slug: "owner-shop" }
      );
    });

    it("strips leading hyphens from the slug", async () => {
      const res = await post("--coffee");

      expect(res.jsonBody).toEqual({ slug: "coffee" });
      expect(queryMock).toHaveBeenCalledWith(
        expect.stringContaining("INSERT INTO shop_slugs"),
        ["owner-pubkey", "coffee"]
      );
    });

    it("returns 409 when another shop already holds the slug", async () => {
      queryMock.mockRejectedValue(
        Object.assign(new Error("duplicate key"), { code: "23505" })
      );

      const res = await post("coffee");

      expect(res.statusCode).toBe(409);
      expect(res.jsonBody).toEqual({
        error: "This shop name is already taken",
      });
    });

    it("returns 500 for other database errors", async () => {
      const consoleErrorSpy = jest
        .spyOn(console, "error")
        .mockImplementation(() => {});
      queryMock.mockRejectedValue(new Error("connection lost"));

      const res = await post("coffee");

      expect(res.statusCode).toBe(500);
      consoleErrorSpy.mockRestore();
    });

    it("rejects a reserved name after sanitizing it", async () => {
      const res = await post("  WWW ");

      expect(res.statusCode).toBe(400);
      expect(res.jsonBody).toEqual({ error: "This shop name is reserved" });
      expect(queryMock).not.toHaveBeenCalled();
    });

    it("rejects a slug that is shorter than 2 characters after sanitizing", async () => {
      const res = await post("a!");

      expect(res.statusCode).toBe(400);
      expect(queryMock).not.toHaveBeenCalled();
    });
  });
});
