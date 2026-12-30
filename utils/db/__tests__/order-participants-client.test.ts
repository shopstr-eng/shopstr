const createNip98AuthorizationHeaderMock = jest.fn();

jest.mock("@/utils/nostr/nip98-auth", () => ({
  createNip98AuthorizationHeader: (...args: unknown[]) =>
    createNip98AuthorizationHeaderMock(...args),
}));

import {
  fetchOrderParticipants,
  registerOrderParticipantsOnServer,
} from "../order-participants-client";
import { parseOrderIdList } from "@/utils/orders/order-id-list";

const SELLER = "2".repeat(64);
const ORDER_ID = "7f0c1a52-3d4e-4b6f-8a9b-0c1d2e3f4a5b";
const signer = { sign: jest.fn(), getPubKey: jest.fn() } as any;

const listing = { pubkey: SELLER, d: "listing-1" };
const zapsnagNote = {
  id: "a".repeat(64),
  pubkey: SELLER,
  created_at: 1_700_000_000,
  kind: 1,
  tags: [],
  content: "price: 5000 sats #zapsnag",
  sig: "b".repeat(128),
};

describe("registerOrderParticipantsOnServer", () => {
  const fetchMock = jest.fn();
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    createNip98AuthorizationHeaderMock.mockResolvedValue("Nostr auth");
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({}) });
    global.fetch = fetchMock as any;
    warnSpy = jest.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  it("registers a listing by address with a NIP-98 header over the body", async () => {
    await expect(
      registerOrderParticipantsOnServer(signer, ORDER_ID, listing)
    ).resolves.toBe(true);

    const body = JSON.stringify({
      orderId: ORDER_ID,
      productAddress: `30402:${SELLER}:listing-1`,
    });
    expect(createNip98AuthorizationHeaderMock).toHaveBeenCalledWith(
      signer,
      `${window.location.origin}/api/db/register-order-participants`,
      "POST",
      body
    );
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/db/register-order-participants",
      expect.objectContaining({
        method: "POST",
        body,
        headers: expect.objectContaining({ Authorization: "Nostr auth" }),
      })
    );
  });

  it("sends the signed note for zapsnag listings", async () => {
    await registerOrderParticipantsOnServer(signer, ORDER_ID, {
      pubkey: SELLER,
      d: "zapsnag",
      rawEvent: zapsnagNote,
    });

    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      orderId: ORDER_ID,
      productEvent: zapsnagNote,
    });
  });

  it("skips registration without a signer or product reference", async () => {
    await expect(
      registerOrderParticipantsOnServer(undefined, ORDER_ID, listing)
    ).resolves.toBe(false);
    await expect(
      registerOrderParticipantsOnServer(signer, ORDER_ID, { pubkey: SELLER })
    ).resolves.toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // Includes an order id that already has order messages, which the server
  // refuses with 409; checkout carries on without a participant record.
  it("resolves false instead of throwing when the server refuses", async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 409,
      json: async () => ({ error: "Order id is already in use" }),
    });

    await expect(
      registerOrderParticipantsOnServer(signer, ORDER_ID, listing)
    ).resolves.toBe(false);
    expect(warnSpy).toHaveBeenCalled();
  });

  it("resolves false instead of throwing when the request fails", async () => {
    fetchMock.mockRejectedValue(new Error("offline"));

    await expect(
      registerOrderParticipantsOnServer(signer, ORDER_ID, listing)
    ).resolves.toBe(false);
  });
});

describe("fetchOrderParticipants", () => {
  const fetchMock = jest.fn();
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    createNip98AuthorizationHeaderMock.mockResolvedValue("Nostr auth");
    global.fetch = fetchMock as any;
    warnSpy = jest.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  it("requests participants with a NIP-98 header over each batch", async () => {
    const participants = {
      [ORDER_ID]: {
        buyerPubkey: "1".repeat(64),
        sellerPubkey: SELLER,
        source: "order_participants",
      },
    };
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ participants }),
    });

    await expect(fetchOrderParticipants(signer, [ORDER_ID])).resolves.toEqual(
      participants
    );

    const body = JSON.stringify({ orderIds: [ORDER_ID] });
    expect(createNip98AuthorizationHeaderMock).toHaveBeenCalledWith(
      signer,
      `${window.location.origin}/api/db/get-order-participants`,
      "POST",
      body
    );
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/db/get-order-participants",
      expect.objectContaining({ method: "POST", body })
    );
  });

  it("splits large requests into batches the server accepts", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ participants: {} }),
    });
    const orderIds = Array.from(
      { length: 450 },
      (_, index) => `order-${index}`
    );

    await fetchOrderParticipants(signer, orderIds);

    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  // Order tags come from received messages, so they can hold anything.
  it.each([
    ["longer than the server accepts", "x".repeat(129)],
    ["holding a NUL character", "bad\0id"],
  ])("still resolves the other orders with an id %s", async (_, badId) => {
    const trusted = {
      buyerPubkey: "1".repeat(64),
      sellerPubkey: SELLER,
      source: "order_participants",
    };
    // Answers like the endpoint: the real id validation, and no NUL
    // characters, which the database rejects.
    fetchMock.mockImplementation(async (_url: string, init: RequestInit) => {
      const parsed = parseOrderIdList(JSON.parse(String(init.body)).orderIds);
      if (!parsed.ok || parsed.orderIds.some((id) => id.includes("\0"))) {
        const status = parsed.ok ? 500 : parsed.status;
        return { ok: false, status, json: async () => ({}) };
      }
      return {
        ok: true,
        json: async () => ({ participants: { [ORDER_ID]: trusted } }),
      };
    });

    await expect(
      fetchOrderParticipants(signer, [badId, ORDER_ID])
    ).resolves.toEqual({ [ORDER_ID]: trusted });
  });

  it("sends nothing when no id can be looked up", async () => {
    await expect(
      fetchOrderParticipants(signer, ["x".repeat(129)])
    ).resolves.toEqual({});

    expect(createNip98AuthorizationHeaderMock).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("treats failed batches as unresolved instead of throwing", async () => {
    fetchMock
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({
        ok: false,
        status: 401,
        json: async () => ({}),
      });
    const orderIds = Array.from(
      { length: 201 },
      (_, index) => `order-${index}`
    );

    await expect(fetchOrderParticipants(signer, orderIds)).resolves.toEqual({});
    expect(warnSpy).toHaveBeenCalledTimes(2);
  });
});
