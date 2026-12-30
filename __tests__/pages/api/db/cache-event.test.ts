import type { NextApiRequest, NextApiResponse } from "next";

const verifyEventMock = jest.fn();
const cacheEventMock = jest.fn();
const cacheEventStrictMock = jest.fn();
const cacheEventsMock = jest.fn();
const actualRateLimit = jest.requireActual("@/utils/rate-limit");
const checkRateLimitSpy = jest.fn((...args: unknown[]) =>
  actualRateLimit.checkRateLimit(...args)
);

jest.mock("nostr-tools", () => ({
  verifyEvent: (...args: unknown[]) => verifyEventMock(...args),
}));

jest.mock("@/utils/db/db-service", () => ({
  cacheEvent: (...args: unknown[]) => cacheEventMock(...args),
  cacheEventStrict: (...args: unknown[]) => cacheEventStrictMock(...args),
  cacheEvents: (...args: unknown[]) => cacheEventsMock(...args),
}));

jest.mock("@/utils/rate-limit", () => ({
  __esModule: true,
  ...jest.requireActual("@/utils/rate-limit"),
  checkRateLimit: (...args: unknown[]) => checkRateLimitSpy(...args),
}));

import cacheEventHandler from "@/pages/api/db/cache-event";
import cacheEventsHandler from "@/pages/api/db/cache-events";
import {
  __getRateLimitBucketSize,
  __resetRateLimitBuckets,
} from "@/utils/rate-limit";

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

function createRequest(
  method: string,
  body: unknown,
  remoteAddress = "127.0.0.1"
): NextApiRequest {
  return {
    method,
    body,
    headers: {},
    socket: { remoteAddress },
  } as unknown as NextApiRequest;
}

describe("/api/db/cache-event", () => {
  beforeEach(() => {
    verifyEventMock.mockReset();
    cacheEventMock.mockReset();
    cacheEventStrictMock.mockReset();
    cacheEventsMock.mockReset();
    checkRateLimitSpy.mockClear();
    __resetRateLimitBuckets();
  });

  it("rejects forged single-event cache writes", async () => {
    verifyEventMock.mockReturnValue(false);

    const req = createRequest("POST", {
      id: "evt-forged",
      pubkey: "attacker-pubkey",
      kind: 30019,
      content: "{}",
    });
    const res = createResponse();

    await cacheEventHandler(req, res as unknown as NextApiResponse);

    expect(cacheEventStrictMock).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
    expect(res.jsonBody).toEqual({
      error: "Invalid or unsigned Nostr event",
    });
  });

  it("rejects single-event writes with disallowed kinds", async () => {
    verifyEventMock.mockReturnValue(true);

    const req = createRequest("POST", {
      id: "evt-wrong-kind",
      pubkey: "attacker-pubkey",
      kind: 1,
      content: "spam",
    });
    const res = createResponse();

    await cacheEventHandler(req, res as unknown as NextApiResponse);

    expect(cacheEventStrictMock).not.toHaveBeenCalled();
    expect(verifyEventMock).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(400);
    expect(res.jsonBody).toEqual({
      error: "Event kind is not permitted for caching",
    });
  });

  it("rejects batch writes containing disallowed kinds", async () => {
    verifyEventMock.mockReturnValue(true);

    const req = createRequest("POST", [
      {
        id: "evt-good",
        pubkey: "pubkey-1",
        kind: 30019,
        content: "{}",
      },
      {
        id: "evt-wrong-kind",
        pubkey: "pubkey-2",
        kind: 1,
        content: "spam",
      },
    ]);
    const res = createResponse();

    await cacheEventsHandler(req, res as unknown as NextApiResponse);

    expect(cacheEventsMock).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(400);
    expect(res.jsonBody).toEqual({
      error: "Event kind is not permitted for caching",
    });
  });

  it("reports stored: true when the event was written", async () => {
    verifyEventMock.mockReturnValue(true);
    cacheEventStrictMock.mockResolvedValue(true);

    const req = createRequest("POST", {
      id: "evt-fresh",
      pubkey: "seller-pubkey",
      kind: 30019,
      content: "{}",
    });
    const res = createResponse();

    await cacheEventHandler(req, res as unknown as NextApiResponse);

    expect(res.statusCode).toBe(200);
    expect(res.jsonBody).toEqual({ success: true, stored: true });
  });

  it("reports stored: false when a newer event already holds the slot", async () => {
    verifyEventMock.mockReturnValue(true);
    cacheEventStrictMock.mockResolvedValue(false);

    const req = createRequest("POST", {
      id: "evt-stale",
      pubkey: "seller-pubkey",
      kind: 30019,
      content: "{}",
    });
    const res = createResponse();

    await cacheEventHandler(req, res as unknown as NextApiResponse);

    expect(cacheEventStrictMock).toHaveBeenCalledTimes(1);
    expect(res.statusCode).toBe(200);
    expect(res.jsonBody).toEqual({
      success: true,
      stored: false,
      reason: "A newer or deleted version of this event is already cached",
    });
  });

  it("throttles per pubkey, not per IP, so NAT-shared buyers don't trip each other", async () => {
    verifyEventMock.mockReturnValue(true);
    cacheEventStrictMock.mockResolvedValue(true);

    const makeReq = (pubkey: string) => {
      const r = createRequest("POST", {
        id: "evt-ok",
        pubkey,
        kind: 30019,
        content: "{}",
      });
      (r as any).headers = { "x-forwarded-for": "10.0.0.1" };
      (r as any).socket = { remoteAddress: "10.0.0.1" };
      return r;
    };

    // One shopper bursts up to the per-pubkey limit (600/min).
    for (let i = 0; i < 600; i++) {
      const res = createResponse();
      await cacheEventHandler(
        makeReq("buyer-1"),
        res as unknown as NextApiResponse
      );
      expect(res.statusCode).toBe(200);
    }

    const denied = createResponse();
    await cacheEventHandler(
      makeReq("buyer-1"),
      denied as unknown as NextApiResponse
    );
    expect(denied.statusCode).toBe(429);

    // A different shopper behind the *same* IP (CGNAT/office) is unaffected.
    const sharedIpOtherBuyer = createResponse();
    await cacheEventHandler(
      makeReq("buyer-2"),
      sharedIpOtherBuyer as unknown as NextApiResponse
    );
    expect(sharedIpOtherBuyer.statusCode).toBe(200);
  });

  it("enforces a coarse per-IP ceiling as a DoS backstop", async () => {
    verifyEventMock.mockReturnValue(true);
    cacheEventStrictMock.mockResolvedValue(true);

    // Rotate pubkeys per request so we only trip the IP limit (2000/min),
    // not the per-pubkey limit.
    const makeReq = (i: number) => {
      const r = createRequest("POST", {
        id: `evt-${i}`,
        pubkey: `pubkey-${i}`,
        kind: 30019,
        content: "{}",
      });
      (r as any).headers = { "x-forwarded-for": "10.0.0.9" };
      (r as any).socket = { remoteAddress: "10.0.0.9" };
      return r;
    };

    for (let i = 0; i < 2000; i++) {
      const res = createResponse();
      await cacheEventHandler(makeReq(i), res as unknown as NextApiResponse);
      expect(res.statusCode).toBe(200);
    }

    const denied = createResponse();
    await cacheEventHandler(
      makeReq(9999),
      denied as unknown as NextApiResponse
    );
    expect(denied.statusCode).toBe(429);
  });

  it("rejects forged batch cache writes", async () => {
    verifyEventMock.mockImplementation((event: { id: string }) => {
      return event.id !== "evt-forged";
    });

    const req = createRequest("POST", [
      {
        id: "evt-good",
        pubkey: "pubkey-1",
        kind: 30019,
        content: "{}",
      },
      {
        id: "evt-forged",
        pubkey: "pubkey-2",
        kind: 30019,
        content: "{}",
      },
    ]);
    const res = createResponse();

    await cacheEventsHandler(req, res as unknown as NextApiResponse);

    expect(cacheEventsMock).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
    expect(res.jsonBody).toEqual({
      error: "Invalid or unsigned Nostr event",
    });
  });

  it("returns 500 when a signed event cannot be durably cached", async () => {
    verifyEventMock.mockReturnValue(true);
    cacheEventStrictMock.mockRejectedValue(new Error("database unavailable"));
    const req = createRequest("POST", {
      id: "evt-valid",
      pubkey: "buyer-pubkey",
      kind: 30407,
      tags: [],
      content: "",
      sig: "signature",
    });
    const res = createResponse();

    await cacheEventHandler(req, res as unknown as NextApiResponse);

    expect(res.statusCode).toBe(500);
    expect(res.jsonBody).toEqual({ error: "Failed to cache event" });
  });

  it("rejects single-event writes with a missing pubkey without verifying or rate-limiting by pubkey", async () => {
    const req = createRequest("POST", { kind: 30402 });
    const res = createResponse();

    await cacheEventHandler(req, res as unknown as NextApiResponse);

    expect(res.statusCode).toBe(400);
    expect(res.jsonBody).toEqual({ error: "Invalid event pubkey" });
    expect(verifyEventMock).not.toHaveBeenCalled();
    expect(cacheEventStrictMock).not.toHaveBeenCalled();
    expect(
      checkRateLimitSpy.mock.calls.filter(
        ([bucket]) => bucket === "cache-event:pubkey"
      )
    ).toHaveLength(0);
    expect(__getRateLimitBucketSize("cache-event:pubkey")).toBe(0);
  });

  it.each([null, 123, {}, "", "   "])(
    "rejects invalid pubkey value %p without verifying or consuming pubkey quota",
    async (invalidPubkey) => {
      const req = createRequest("POST", {
        id: "evt-bad-pubkey",
        pubkey: invalidPubkey,
        kind: 30402,
        content: "{}",
      });
      const res = createResponse();

      await cacheEventHandler(req, res as unknown as NextApiResponse);

      expect(res.statusCode).toBe(400);
      expect(res.jsonBody).toEqual({ error: "Invalid event pubkey" });
      expect(verifyEventMock).not.toHaveBeenCalled();
      expect(cacheEventStrictMock).not.toHaveBeenCalled();
      expect(
        checkRateLimitSpy.mock.calls.filter(
          ([bucket]) => bucket === "cache-event:pubkey"
        )
      ).toHaveLength(0);
      expect(__getRateLimitBucketSize("cache-event:pubkey")).toBe(0);
    }
  );

  it("prevents forged events from consuming a victim pubkey's rate-limit quota", async () => {
    verifyEventMock.mockReturnValue(false);

    // Rotate client IPs so the per-IP backstop does not interfere while
    // exceeding the 600/min per-pubkey threshold with forged requests.
    for (let i = 0; i < 605; i++) {
      const ip = `10.1.${Math.floor(i / 250)}.${(i % 250) + 1}`;
      const forgedReq = createRequest(
        "POST",
        {
          id: `evt-forged-${i}`,
          pubkey: "victim-pubkey",
          kind: 30402,
          content: "{}",
        },
        ip
      );
      const forgedRes = createResponse();

      await cacheEventHandler(
        forgedReq,
        forgedRes as unknown as NextApiResponse
      );

      expect(forgedRes.statusCode).toBe(401);
    }

    expect(cacheEventStrictMock).not.toHaveBeenCalled();
    expect(
      checkRateLimitSpy.mock.calls.filter(
        ([bucket]) => bucket === "cache-event:pubkey"
      )
    ).toHaveLength(0);
    expect(__getRateLimitBucketSize("cache-event:pubkey")).toBe(0);

    // A legitimate signed event for the same pubkey must still succeed.
    verifyEventMock.mockReturnValue(true);
    cacheEventStrictMock.mockResolvedValue(true);
    const validReq = createRequest("POST", {
      id: "evt-valid-victim",
      pubkey: "victim-pubkey",
      kind: 30402,
      content: "{}",
    });
    const validRes = createResponse();

    await cacheEventHandler(validReq, validRes as unknown as NextApiResponse);

    expect(validRes.statusCode).toBe(200);
    expect(validRes.jsonBody).toEqual({ success: true, stored: true });
    expect(cacheEventStrictMock).toHaveBeenCalledTimes(1);
  });

  it("still enforces per-pubkey rate limiting with Retry-After on valid signed events", async () => {
    verifyEventMock.mockReturnValue(true);
    cacheEventStrictMock.mockResolvedValue(true);

    const makeValidReq = (i: number) => {
      const ip = `10.2.${Math.floor(i / 250)}.${(i % 250) + 1}`;
      return createRequest(
        "POST",
        {
          id: `evt-rate-${i}`,
          pubkey: "rate-limited-pubkey",
          kind: 30402,
          content: "{}",
        },
        ip
      );
    };

    for (let i = 0; i < 600; i++) {
      const res = createResponse();
      await cacheEventHandler(
        makeValidReq(i),
        res as unknown as NextApiResponse
      );
      expect(res.statusCode).toBe(200);
    }

    const denied = createResponse();
    await cacheEventHandler(
      makeValidReq(600),
      denied as unknown as NextApiResponse
    );

    expect(denied.statusCode).toBe(429);
    expect(denied.jsonBody).toEqual({ error: "Too many requests" });
    expect(Number(denied.headers["Retry-After"])).toBeGreaterThanOrEqual(1);
    expect(cacheEventStrictMock).toHaveBeenCalledTimes(600);
  });
});
