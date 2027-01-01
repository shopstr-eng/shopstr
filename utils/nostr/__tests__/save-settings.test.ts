import {
  createBlossomServerEvent,
  createNostrRelayEvent,
  getDefaultBlossomServer,
  getDefaultRelays,
  publishWalletEvent,
} from "@/utils/nostr/nostr-helper-functions";
import {
  applyFieldEdits,
  applyListEdit,
  fetchNewerContent,
  saveBlossomServers,
  saveRelayLists,
  saveWalletMints,
} from "@/utils/nostr/save-settings";

jest.mock("@/utils/nostr/nostr-helper-functions", () => ({
  ...jest.requireActual("@/utils/nostr/nostr-helper-functions"),
  createBlossomServerEvent: jest.fn().mockResolvedValue(undefined),
  createNostrRelayEvent: jest.fn().mockResolvedValue(undefined),
  publishWalletEvent: jest.fn().mockResolvedValue(undefined),
}));

const PUBKEY = "a".repeat(64);
const OLD_KEY = "11".repeat(32);
const NEW_KEY = "22".repeat(32);

const makeEvent = (
  kind: number,
  created_at: number,
  overrides: Record<string, unknown> = {}
) => ({
  id: `${kind}-${created_at}`,
  pubkey: PUBKEY,
  kind,
  created_at,
  tags: [] as string[][],
  content: "",
  sig: "sig",
  ...overrides,
});
const walletEvent = (created_at: number, privkey: string, mints: string[]) =>
  makeEvent(17375, created_at, {
    content: JSON.stringify([
      ["privkey", privkey],
      ...mints.map((mint) => ["mint", mint]),
    ]),
  });

const signer = {
  getPubKey: jest.fn().mockResolvedValue(PUBKEY),
  decrypt: jest.fn(async (_pubkey: string, content: string) => {
    if (content === "unreadable") throw new Error("rejected");
    return content;
  }),
} as any;

// The slow relay only answers reads that wait for every relay.
const makeNostr = (
  fastRelay: unknown[],
  slowRelay: unknown[],
  complete = true
) =>
  ({
    fetchWithStatus: jest.fn(async (...args: any[]) => ({
      events: args[4]?.waitForAllRelays
        ? [...fastRelay, ...slowRelay]
        : fastRelay,
      complete,
    })),
  }) as any;

const mockDb = (events: unknown[] | Error) => {
  global.fetch = jest.fn(async () => {
    if (events instanceof Error) throw events;
    return { ok: true, json: async () => events };
  }) as any;
};

const stored = (key: string) => JSON.parse(localStorage.getItem(key) ?? "null");

beforeEach(() => {
  jest.clearAllMocks();
  localStorage.clear();
  mockDb([]);
  jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe("applyListEdit", () => {
  it("applies the user's edits to a list that changed elsewhere", () => {
    expect(
      applyListEdit(["b", "added"], ["a", "b"], ["a", "b", "elsewhere"])
    ).toEqual(["b", "elsewhere", "added"]);
  });

  it("drops only the defaults that stood in for the saved list", () => {
    expect(
      applyListEdit(
        ["default-1", "default-2", "default-3", "added"],
        ["default-1", "default-2"],
        ["default-2", "own"]
      )
    ).toEqual(["default-2", "own", "default-3", "added"]);
  });

  // The first entry is the active mint or the primary server.
  it("keeps the first entry that was chosen elsewhere", () => {
    const loaded = ["a", "b"];
    const saved = ["b", "a"];
    expect(applyListEdit([...loaded, "added"], loaded, saved)).toEqual([
      "b",
      "a",
      "added",
    ]);
    expect(applyListEdit(["b", "c"], ["a", "b", "c"], ["c", "a", "b"])).toEqual(
      ["c", "b"]
    );
  });

  it("puts the entry that the user chose first", () => {
    const loaded = ["a", "b", "c"];
    const saved = ["b", "a", "c"];
    expect(applyListEdit(["c", "a", "b"], loaded, saved)[0]).toBe("c");
    expect(applyListEdit(["added", ...loaded], loaded, saved)[0]).toBe("added");
  });
});

describe("saveRelayLists", () => {
  const none = { readRelayList: [], writeRelayList: [] };

  it("keeps the list that only a slow relay has", async () => {
    const nostr = makeNostr(
      [],
      [
        makeEvent(10002, 200, {
          tags: [
            ["r", "wss://own.example"],
            ["r", "wss://inbox.example", "read"],
          ],
        }),
      ]
    );
    const defaults = getDefaultRelays();

    const lists = await saveRelayLists(
      nostr,
      signer,
      { relayList: [...defaults, "wss://added.example"], ...none },
      { relayList: defaults, ...none }
    );

    expect(lists).toEqual({
      relayList: ["wss://own.example", "wss://added.example"],
      readRelayList: ["wss://inbox.example"],
      writeRelayList: [],
    });
    // createNostrRelayEvent publishes what is stored.
    expect(stored("relays")).toEqual(lists.relayList);
    expect(stored("readRelays")).toEqual(lists.readRelayList);
    expect(createNostrRelayEvent).toHaveBeenCalledTimes(1);
  });

  it("uses the newer list on a slow relay over the old one on a fast relay", async () => {
    const old = makeEvent(10002, 100, { tags: [["r", "wss://old.example"]] });
    const newer = makeEvent(10002, 200, {
      tags: [
        ["r", "wss://old.example"],
        ["r", "wss://newer.example"],
      ],
    });

    const lists = await saveRelayLists(
      makeNostr([old], [newer]),
      signer,
      { relayList: ["wss://old.example", "wss://added.example"], ...none },
      { relayList: ["wss://old.example"], ...none }
    );

    expect(lists.relayList).toEqual([
      "wss://old.example",
      "wss://newer.example",
      "wss://added.example",
    ]);
  });

  it("doesn't bring back a relay that the newer list removed", async () => {
    const relays = (...urls: string[]) => urls.map((url) => ["r", url]);
    const old = makeEvent(10002, 100, {
      tags: relays("wss://old.example", "wss://removed.example"),
    });
    const newer = makeEvent(10002, 200, { tags: relays("wss://old.example") });
    const loaded = ["wss://old.example", "wss://removed.example"];

    const lists = await saveRelayLists(
      makeNostr([old], [newer]),
      signer,
      { relayList: [...loaded, "wss://added.example"], ...none },
      { relayList: loaded, ...none }
    );

    expect(lists.relayList).toEqual([
      "wss://old.example",
      "wss://added.example",
    ]);
  });

  it("saves that the last read relay was deleted", async () => {
    const saved = makeEvent(10002, 200, {
      tags: [
        ["r", "wss://own.example"],
        ["r", "wss://inbox.example", "read"],
      ],
    });
    localStorage.setItem("readRelays", '["wss://inbox.example"]');
    const loaded = {
      ...none,
      relayList: ["wss://own.example"],
      readRelayList: ["wss://inbox.example"],
    };

    const lists = await saveRelayLists(
      makeNostr([saved], []),
      signer,
      { ...loaded, readRelayList: [] },
      loaded
    );

    expect(lists).toEqual({ ...none, relayList: ["wss://own.example"] });
    expect(stored("readRelays")).toEqual([]);
  });

  it("keeps the defaults when the saved list has only read relays", async () => {
    const defaults = getDefaultRelays();
    const saved = makeEvent(10002, 200, {
      tags: [["r", "wss://inbox.example", "read"]],
    });

    const lists = await saveRelayLists(
      makeNostr([saved], []),
      signer,
      { ...none, relayList: [...defaults, "wss://added.example"] },
      { ...none, relayList: defaults }
    );

    expect(lists.relayList).toEqual([...defaults, "wss://added.example"]);
  });

  it("saves the edited list when none is saved yet", async () => {
    mockDb(new Error("offline"));
    const edited = {
      relayList: [...getDefaultRelays(), "wss://added.example"],
      ...none,
    };

    expect(
      await saveRelayLists(makeNostr([], []), signer, edited, {
        relayList: getDefaultRelays(),
        ...none,
      })
    ).toEqual(edited);
    expect(createNostrRelayEvent).toHaveBeenCalledTimes(1);
  });
});

describe("saveBlossomServers", () => {
  it("uses the newer list on a slow relay over the old one on a fast relay", async () => {
    const server = (url: string) => ["server", url];
    const old = makeEvent(10063, 100, {
      tags: [server("https://old.example")],
    });
    const newer = makeEvent(10063, 200, {
      tags: [server("https://old.example"), server("https://newer.example")],
    });
    const fallback = getDefaultBlossomServer();

    const servers = await saveBlossomServers(
      makeNostr([old], [newer]),
      signer,
      ["https://added.example", fallback],
      [fallback]
    );

    expect(servers).toEqual([
      "https://added.example",
      "https://old.example",
      "https://newer.example",
    ]);
    expect(stored("blossomServers")).toEqual(servers);
    expect(createBlossomServerEvent).toHaveBeenCalledTimes(1);
  });

  it("doesn't bring back a server that the newer list removed", async () => {
    const newer = makeEvent(10063, 200, {
      tags: [["server", "https://old.example"]],
    });
    const loaded = ["https://removed.example", "https://old.example"];

    expect(
      await saveBlossomServers(
        makeNostr([], [newer]),
        signer,
        [...loaded, "https://added.example"],
        loaded
      )
    ).toEqual(["https://old.example", "https://added.example"]);
  });
});

describe("saveWalletMints", () => {
  const save = (
    nostr: any,
    edited = ["mint-b"],
    loaded = ["mint-a", "mint-b"]
  ) =>
    saveWalletMints(nostr, signer, { cashuPrivkey: OLD_KEY }, edited, loaded);
  const published = () => {
    const [, , keys, options] = (publishWalletEvent as jest.Mock).mock.calls[0];
    return { key: keys.cashuPrivkey, mints: options.mints };
  };

  it("publishes the newer key that only a slow relay has", async () => {
    const mints = await save(
      makeNostr(
        [walletEvent(100, OLD_KEY, ["mint-a", "mint-b"])],
        [walletEvent(200, NEW_KEY, ["mint-a", "mint-b", "mint-c"])]
      )
    );

    // mint-a was removed by the user, mint-c was added elsewhere.
    expect(mints).toEqual(["mint-b", "mint-c"]);
    expect(published()).toEqual({ key: NEW_KEY, mints });
    expect(signer.decrypt).toHaveBeenCalledTimes(1);
  });

  it("keeps the active mint that was chosen elsewhere", async () => {
    const mints = await save(
      makeNostr(
        [walletEvent(100, OLD_KEY, ["mint-a", "mint-b"])],
        [walletEvent(200, OLD_KEY, ["mint-b", "mint-a"])]
      ),
      ["mint-a", "mint-b", "claimed"]
    );

    expect(mints).toEqual(["mint-b", "mint-a", "claimed"]);
  });

  it("keeps a mint that is only in this browser", async () => {
    const mints = await save(
      makeNostr([walletEvent(100, OLD_KEY, ["mint-b"])], []),
      ["mint-a", "mint-b", "mint-c"]
    );

    expect(mints).toEqual(["mint-b", "mint-a", "mint-c"]);
  });

  it("doesn't go back to an older key from a relay when the database is newer", async () => {
    mockDb([walletEvent(200, NEW_KEY, ["mint-a"])]);
    await save(makeNostr([walletEvent(100, OLD_KEY, ["mint-a"])], []));

    expect(published().key).toBe(NEW_KEY);
  });

  it("finds the key in an older version when the newest has only mints", async () => {
    const mintsOnly = makeEvent(17375, 200, {
      content: JSON.stringify([["mint", "mint-c"]]),
    });
    await save(makeNostr([walletEvent(100, NEW_KEY, ["mint-a"])], [mintsOnly]));

    expect(published()).toEqual({ key: NEW_KEY, mints: ["mint-c", "mint-b"] });
  });

  it("publishes nothing when the newest version can't be read", async () => {
    const unreadable = makeEvent(17375, 200, { content: "unreadable" });
    await save(
      makeNostr([walletEvent(100, OLD_KEY, ["mint-a"])], [unreadable])
    );

    expect(publishWalletEvent).not.toHaveBeenCalled();
  });

  it("publishes nothing when no version is found and a relay is missing", async () => {
    await save(makeNostr([], [], false));

    expect(publishWalletEvent).not.toHaveBeenCalled();
  });

  it("publishes with the loaded key when no version is found", async () => {
    await save(makeNostr([], []));

    expect(published()).toEqual({ key: OLD_KEY, mints: ["mint-b"] });
  });
});

describe("fetchNewerContent", () => {
  const profile = (created_at: number, content: string) =>
    makeEvent(0, created_at, { content });
  const old = profile(100, '{"name":"old"}');
  const newer = profile(200, '{"name":"newer"}');

  it("returns the newer version that only a slow relay has", async () => {
    const nostr = makeNostr([old], [newer]);
    expect(await fetchNewerContent(nostr, PUBKEY, 0, 100)).toEqual({
      name: "newer",
    });
    expect(global.fetch).toHaveBeenCalledWith(
      `/api/db/fetch-profiles?kind=0&pubkeys=${PUBKEY}`,
      expect.anything()
    );
  });

  it("returns nothing when the loaded version is the newest", async () => {
    const nostr = makeNostr([old], [newer]);
    expect(await fetchNewerContent(nostr, PUBKEY, 0, 200)).toBeUndefined();
  });

  it("skips a version that isn't valid JSON", async () => {
    const nostr = makeNostr([old, newer], [profile(300, "{")]);
    expect(await fetchNewerContent(nostr, PUBKEY, 0, 100)).toEqual({
      name: "newer",
    });
  });
});

describe("applyFieldEdits", () => {
  it("changes only what the user edited", () => {
    expect(
      applyFieldEdits(
        { name: "edited", about: "old", website: "", donation: 0 },
        { name: "old", about: "old", donation: 2.1, removed: "x" },
        { name: "old", about: "new", website: "new", donation: 2.1, bot: true }
      )
    ).toEqual({
      name: "edited",
      about: "new",
      website: "new",
      donation: 0,
      bot: true,
    });
  });

  it("keeps a newer list when the loaded one was empty", () => {
    const sections = [{ id: "s1" }];
    expect(
      applyFieldEdits({ sections: undefined }, { sections: [] }, { sections })
    ).toEqual({ sections });
  });
});
