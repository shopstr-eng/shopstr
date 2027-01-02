import {
  excludeRelays,
  getMessageRelays,
  parseMessageRelays,
} from "../message-relays";
import type { NostrManager } from "../nostr-manager";
import type { NostrEvent } from "@/utils/types/types";

const list = (kind: number, tags: string[][], created_at = 1): NostrEvent => ({
  id: `${kind}-${created_at}`,
  pubkey: "seller",
  created_at,
  kind,
  tags,
  content: "",
  sig: "sig",
});

describe("parseMessageRelays", () => {
  it("prefers the message relay list over the general relay list", () => {
    expect(
      parseMessageRelays([
        list(10002, [["r", "wss://general.example"]]),
        list(10050, [["relay", "wss://inbox.example"]]),
      ])
    ).toEqual(["wss://inbox.example"]);
  });

  it("falls back to the relays the user reads from", () => {
    expect(
      parseMessageRelays([
        list(10050, []),
        list(10002, [
          ["r", "wss://both.example"],
          ["r", "wss://read.example", "read"],
          ["r", "wss://write.example", "write"],
        ]),
      ])
    ).toEqual(["wss://both.example", "wss://read.example"]);
  });

  it("uses only the newest list", () => {
    expect(
      parseMessageRelays([
        list(10050, [["relay", "wss://new.example"]], 2),
        list(10050, [["relay", "wss://old.example"]], 1),
      ])
    ).toEqual(["wss://new.example"]);
  });

  it("drops duplicates and anything that is not a secure relay URL", () => {
    expect(
      parseMessageRelays([
        list(10050, [
          ["relay", "wss://Inbox.example/"],
          ["relay", "wss://inbox.example"],
          ["relay", "ws://plain.example"],
          ["relay", "https://web.example"],
          ["relay", "not a url"],
          ["relay"],
        ]),
      ])
    ).toEqual(["wss://inbox.example"]);
  });

  it("limits how many relays a list can add", () => {
    const tags = Array.from({ length: 50 }, (_, i) => [
      "relay",
      `wss://r${i}.example`,
    ]);
    expect(parseMessageRelays([list(10050, tags)])).toHaveLength(5);
  });
});

describe("excludeRelays", () => {
  it("ignores case and trailing slashes", () => {
    expect(
      excludeRelays(
        ["wss://a.example", "wss://b.example"],
        ["wss://A.example/", "bad"]
      )
    ).toEqual(["wss://b.example"]);
  });
});

describe("getMessageRelays", () => {
  const nostrWith = (fetchTransientWithStatus: jest.Mock) =>
    ({ fetchTransientWithStatus }) as unknown as NostrManager;
  const saved = (events: NostrEvent[]) =>
    jest.fn().mockResolvedValue({ ok: true, json: async () => events });

  it("looks on the given and the default relays, and remembers the answer", async () => {
    global.fetch = saved([]);
    const fetchLists = jest.fn().mockResolvedValue({
      events: [list(10050, [["relay", "wss://inbox.example"]])],
      complete: true,
    });
    const nostr = nostrWith(fetchLists);

    for (let i = 0; i < 2; i++) {
      await expect(
        getMessageRelays(nostr, "found", ["wss://mine.example"])
      ).resolves.toEqual(["wss://inbox.example"]);
    }

    expect(fetchLists).toHaveBeenCalledTimes(1);
    const [filters, , relays] = fetchLists.mock.calls[0];
    expect(filters).toEqual([{ kinds: [10050, 10002], authors: ["found"] }]);
    expect(relays).toEqual(
      expect.arrayContaining(["wss://mine.example", "wss://purplepag.es"])
    );
  });

  it.each([
    ["fail", jest.fn().mockRejectedValue(new Error("offline"))],
    [
      "throw right away",
      jest.fn(() => {
        throw new Error("closed");
      }),
    ],
  ])("uses the saved relay list when relays %s", async (name, fetchLists) => {
    global.fetch = saved([list(10002, [["r", "wss://saved.example"]])]);

    await expect(
      getMessageRelays(nostrWith(fetchLists), `saved, ${name}`, [])
    ).resolves.toEqual(["wss://saved.example"]);
  });

  it("returns nothing when no list is found and looks again next time", async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error("offline"));
    const fetchLists = jest
      .fn()
      .mockResolvedValue({ events: [], complete: false });
    const nostr = nostrWith(fetchLists);

    await expect(getMessageRelays(nostr, "none", [])).resolves.toEqual([]);
    await expect(getMessageRelays(nostr, "none", [])).resolves.toEqual([]);

    expect(fetchLists).toHaveBeenCalledTimes(2);
  });
});
