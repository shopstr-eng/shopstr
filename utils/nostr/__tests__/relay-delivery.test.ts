jest.mock("@/utils/db/db-client", () => ({
  cacheEventToDatabase: jest.fn().mockResolvedValue(undefined),
  cacheEventToDatabaseStrict: jest.fn().mockResolvedValue(undefined),
  deleteEventsFromDatabase: jest.fn().mockResolvedValue(undefined),
  trackFailedRelayPublish: jest.fn().mockResolvedValue(undefined),
  getFailedRelayPublishes: jest.fn(),
  clearFailedRelayPublish: jest.fn().mockResolvedValue(undefined),
}));

import {
  clearFailedRelayPublish,
  getFailedRelayPublishes,
  trackFailedRelayPublish,
} from "@/utils/db/db-client";
import { sendGiftWrappedMessageEvent } from "@/utils/nostr/gift-wrap";
import { finalizeAndSendNostrEvent } from "@/utils/nostr/nostr-helper-functions";
import { retryFailedRelayPublishes } from "@/utils/nostr/retry-service";

// What NostrManager.publish resolves with. It never rejects for a relay that
// refuses the event or cannot be reached.
const refused: PromiseSettledResult<string> = {
  status: "rejected",
  reason: new Error("blocked: not allowed"),
};
// nostr-tools fulfils the promise with this when it cannot connect.
const unreachable: PromiseSettledResult<string> = {
  status: "fulfilled",
  value: "connection failure: Error: connection failed",
};
const accepted: PromiseSettledResult<string> = {
  status: "fulfilled",
  value: "",
};

const nostrReturning = (...results: PromiseSettledResult<string>[]) =>
  ({ publish: jest.fn().mockResolvedValue(results) }) as any;

const event = {
  id: "a".repeat(64),
  pubkey: "b".repeat(64),
  created_at: 1,
  kind: 1,
  tags: [],
  content: "",
  sig: "c".repeat(128),
};
const signer = { sign: jest.fn().mockResolvedValue(event) } as any;

describe("publishing when no relay accepts the event", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    jest.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it("queues the event for retry", async () => {
    await finalizeAndSendNostrEvent(
      signer,
      nostrReturning(refused, unreachable),
      { kind: 1, created_at: 1, tags: [], content: "" }
    );

    expect(trackFailedRelayPublish).toHaveBeenCalledTimes(1);
  });

  it("does not queue the event when one relay accepted it", async () => {
    await finalizeAndSendNostrEvent(signer, nostrReturning(refused, accepted), {
      kind: 1,
      created_at: 1,
      tags: [],
      content: "",
    });

    expect(trackFailedRelayPublish).not.toHaveBeenCalled();
  });

  it("queues a gift-wrapped message for retry", async () => {
    await sendGiftWrappedMessageEvent(
      nostrReturning(refused, unreachable),
      event as any,
      signer
    );
    await jest.requireActual("timers/promises").setImmediate();

    expect(trackFailedRelayPublish).toHaveBeenCalledTimes(1);
  });

  it("does not count an unreachable relay as delivery", async () => {
    await expect(
      sendGiftWrappedMessageEvent(
        nostrReturning(unreachable),
        event as any,
        signer,
        { requireRelayDelivery: true }
      )
    ).rejects.toThrow("No relay accepted the message.");
    expect(trackFailedRelayPublish).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["keeps the queued event", [refused, unreachable], true],
    ["clears the queued event", [refused, accepted], false],
  ])("on retry %s", async (_name, results, countsAsFailure) => {
    jest.useFakeTimers();
    (getFailedRelayPublishes as jest.Mock).mockResolvedValue([
      { eventId: event.id, event, relays: ["wss://a"], retryCount: 0 },
    ]);

    const run = retryFailedRelayPublishes(nostrReturning(...results), signer);
    await jest.advanceTimersByTimeAsync(1000);
    await run;

    expect(clearFailedRelayPublish).toHaveBeenCalledTimes(1);
    expect((clearFailedRelayPublish as jest.Mock).mock.calls[0]).toEqual(
      countsAsFailure ? [event.id, signer, true] : [event.id, signer]
    );
  });
});
