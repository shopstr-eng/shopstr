import {
  signAndPublishEvent,
  signAndPublishEventWithDelivery,
} from "@/utils/mcp/nostr-signing";

const publishMock = jest.fn();
const trackMock = jest.fn();

jest.mock("nostr-tools", () => ({
  ...jest.requireActual("nostr-tools"),
  SimplePool: jest.fn(() => ({
    publish: (...args: unknown[]) => publishMock(...args),
    close: jest.fn(),
  })),
}));

jest.mock("@/utils/db/db-service", () => ({
  cacheEvent: jest.fn(),
  cacheEventStrict: jest.fn(),
  trackFailedRelayPublishRecord: (...args: unknown[]) => trackMock(...args),
}));

describe("signAndPublishEvent relay delivery", () => {
  const signedEvent = {
    id: "event-id",
    pubkey: "a".repeat(64),
    created_at: 1,
    kind: 30402,
    tags: [],
    content: "",
    sig: "signature",
  };
  const signer = { sign: jest.fn(() => signedEvent) };
  const template = { kind: 30402, tags: [], content: "", created_at: 1 };
  // What nostr-tools returns for a relay it cannot connect to, and for one
  // that refuses the event.
  const unreachable = () =>
    Promise.resolve("connection failure: connection failed");
  const refused = () => Promise.reject(new Error("blocked: no"));

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("queues the event when no relay accepts it", async () => {
    publishMock.mockReturnValue([unreachable(), refused()]);

    await signAndPublishEvent(signer as never, template);

    expect(trackMock).toHaveBeenCalledWith({
      eventId: "event-id",
      ownerPubkey: signedEvent.pubkey,
      event: signedEvent,
      relays: expect.arrayContaining(["wss://nos.lol"]),
    });
  });

  it("does not queue when one relay accepts it", async () => {
    publishMock.mockReturnValue([unreachable(), Promise.resolve("")]);

    await signAndPublishEvent(signer as never, template);

    expect(trackMock).not.toHaveBeenCalled();
  });

  it("still returns the event when queuing fails", async () => {
    publishMock.mockReturnValue([refused()]);
    trackMock.mockRejectedValue(new Error("database unavailable"));
    jest.spyOn(console, "error").mockImplementation(() => {});

    await expect(signAndPublishEvent(signer as never, template)).resolves.toBe(
      signedEvent
    );
  });

  it("reports a delivered event", async () => {
    publishMock.mockReturnValue([unreachable(), Promise.resolve("")]);

    const result = await signAndPublishEventWithDelivery(
      signer as never,
      template
    );

    expect(result.event).toBe(signedEvent);
    expect(result.delivery).toEqual({
      relayDelivered: true,
      queuedForRetry: false,
    });
  });

  it("reports an event that was queued because no relay accepted it", async () => {
    publishMock.mockReturnValue([unreachable(), refused()]);
    trackMock.mockResolvedValue(true);

    const { delivery } = await signAndPublishEventWithDelivery(
      signer as never,
      template
    );

    expect(delivery).toEqual({ relayDelivered: false, queuedForRetry: true });
  });

  it("reports an event that is neither delivered nor queued", async () => {
    publishMock.mockReturnValue([refused()]);
    trackMock.mockResolvedValue(false);

    const { delivery } = await signAndPublishEventWithDelivery(
      signer as never,
      template
    );

    expect(delivery).toEqual({ relayDelivered: false, queuedForRetry: false });
  });
});
