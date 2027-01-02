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

  describe("to a recipient who uses other relays", () => {
    const message = (recipient: string) =>
      ({ ...event, kind: 1059, tags: [["p", recipient]] }) as any;
    const nostrFor = (
      recipient: string,
      own: PromiseSettledResult<string>,
      theirs: PromiseSettledResult<string>
    ) => {
      const lists = [
        {
          ...event,
          pubkey: recipient,
          kind: 10050,
          tags: [["relay", "wss://seller.example"]],
        },
      ];
      return {
        publish: jest.fn().mockResolvedValue([own]),
        publishTransient: jest.fn().mockResolvedValue([theirs]),
        fetchTransientWithStatus: jest
          .fn()
          .mockResolvedValue({ events: lists, complete: true }),
      } as any;
    };

    beforeEach(() => {
      global.fetch = jest.fn().mockRejectedValue(new Error("offline"));
      localStorage.setItem("relays", JSON.stringify(["wss://buyer.example"]));
    });

    it("publishes to the sender's relays and the recipient's", async () => {
      const nostr = nostrFor("seller-1", accepted, accepted);
      const wrap = message("seller-1");

      await sendGiftWrappedMessageEvent(nostr, wrap, signer);

      expect(nostr.publish.mock.calls[0][1]).toContain("wss://buyer.example");
      expect(nostr.publishTransient).toHaveBeenCalledWith(wrap, [
        "wss://seller.example",
      ]);
    });

    it("counts the recipient's relay as delivery", async () => {
      await sendGiftWrappedMessageEvent(
        nostrFor("seller-2", refused, accepted),
        message("seller-2"),
        signer,
        { requireRelayDelivery: true }
      );

      expect(trackFailedRelayPublish).not.toHaveBeenCalled();
    });

    it("does not publish twice to a relay both use", async () => {
      localStorage.setItem("relays", JSON.stringify(["wss://seller.example/"]));
      const nostr = nostrFor("seller-3", accepted, accepted);

      await sendGiftWrappedMessageEvent(nostr, message("seller-3"), signer);

      expect(nostr.publishTransient).not.toHaveBeenCalled();
    });

    it("still delivers to the sender's relays when the recipient's fail", async () => {
      const nostr = nostrFor("seller-4", accepted, refused);
      nostr.publishTransient.mockRejectedValue(new Error("not writable"));

      await sendGiftWrappedMessageEvent(nostr, message("seller-4"), signer, {
        requireRelayDelivery: true,
      });

      expect(trackFailedRelayPublish).not.toHaveBeenCalled();
    });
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
