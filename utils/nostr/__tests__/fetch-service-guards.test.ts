import { matchFilters } from "nostr-tools";

// Guards that fetch-service.test.ts executes but never asserts on. Each test
// here fails if the named check in utils/nostr/fetch-service.ts is removed.

const USER_PUBKEY = "a".repeat(64);
const OTHER_PUBKEY = "b".repeat(64);
const MINT = "https://mint.example";

const makeEvent = (overrides: Record<string, any> = {}) => ({
  id: "event-id",
  pubkey: USER_PUBKEY,
  created_at: 100,
  kind: 1,
  tags: [] as string[][],
  content: "",
  sig: "sig",
  ...overrides,
});

const dbResponse = (items: unknown[]) => ({
  ok: true,
  json: async () => items,
});

beforeEach(() => {
  jest.resetModules();
  jest.clearAllMocks();
});

describe("fetchProfile database rows", () => {
  const loadFetchProfile = async () => {
    jest.doMock("@/utils/nostr/nostr-helper-functions", () => ({
      getLocalStorageData: jest.fn(),
      deleteEvent: jest.fn(),
      verifyNip05Identifier: jest.fn().mockResolvedValue(true),
    }));
    jest.doMock("@/utils/db/db-client", () => ({
      cacheEventsToDatabase: jest.fn().mockResolvedValue(undefined),
    }));
    return (await import("../fetch-service")).fetchProfile;
  };

  const run = async (dbRows: unknown[], relayEvents: unknown[] = []) => {
    const fetchProfile = await loadFetchProfile();
    global.fetch = jest
      .fn()
      .mockResolvedValue(dbResponse(dbRows)) as typeof global.fetch;
    const editProfileContext = jest.fn();
    const nostr = { fetch: jest.fn().mockResolvedValue(relayEvents) } as any;
    const { profileMap } = await fetchProfile(
      nostr,
      ["wss://relay.example"],
      [USER_PUBKEY],
      editProfileContext
    );
    return { profileMap, editProfileContext };
  };

  it("ignores a newer non-profile row for a requested pubkey", async () => {
    const { profileMap } = await run([
      makeEvent({
        id: "profile",
        kind: 0,
        created_at: 100,
        content: JSON.stringify({ name: "Real profile" }),
      }),
      makeEvent({
        id: "not-a-profile",
        kind: 1,
        created_at: 200,
        content: JSON.stringify({ name: "Text note" }),
      }),
    ]);

    expect(profileMap.get(USER_PUBKEY)?.content.name).toBe("Real profile");
  });

  it("never publishes database profiles for pubkeys that were not requested", async () => {
    const { profileMap, editProfileContext } = await run([
      makeEvent({
        id: "requested",
        kind: 0,
        content: JSON.stringify({ name: "Requested" }),
      }),
      makeEvent({
        id: "unrequested",
        kind: 0,
        pubkey: OTHER_PUBKEY,
        content: JSON.stringify({ name: "Unrequested" }),
      }),
    ]);

    expect(profileMap.has(OTHER_PUBKEY)).toBe(false);
    for (const [contextMap] of editProfileContext.mock.calls) {
      expect((contextMap as Map<string, unknown>).has(OTHER_PUBKEY)).toBe(
        false
      );
    }
  });

  it("does not mark a database profile without a NIP-05 identifier as verified", async () => {
    const { profileMap } = await run([
      makeEvent({
        id: "db-profile",
        kind: 0,
        content: JSON.stringify({ name: "No nip05" }),
      }),
    ]);

    expect(profileMap.get(USER_PUBKEY)?.nip05Verified).toBe(false);
  });

  it("does not mark a relay profile without a NIP-05 identifier as verified", async () => {
    const { profileMap } = await run(
      [],
      [
        makeEvent({
          id: "relay-profile",
          kind: 0,
          content: JSON.stringify({ name: "No nip05" }),
        }),
      ]
    );

    expect(profileMap.get(USER_PUBKEY)?.nip05Verified).toBe(false);
  });
});

describe("fetchCashuWallet wallet state", () => {
  type Proof = { id: string; secret: string; amount: number; C: string };

  const proof = (secret: string): Proof => ({
    id: "keyset-1",
    secret,
    amount: 1,
    C: "C",
  });

  // Proof and wallet-state events carry their plaintext JSON as content; the
  // signer's decrypt returns it unchanged.
  const proofEvent = (id: string, proofs: Proof[], mint = MINT) =>
    makeEvent({ id, kind: 7375, content: JSON.stringify({ mint, proofs }) });

  const walletStateEvent = (id: string, createdAt: number, tags: string[][]) =>
    makeEvent({ id, kind: 37375, created_at: createdAt, tags });

  const runWallet = async ({
    dbEvents = [],
    relayConfigEvents = [],
    relayProofEvents = [],
    lateConfigEvents,
    spentSecrets = [],
  }: {
    dbEvents?: unknown[];
    relayConfigEvents?: unknown[];
    relayProofEvents?: unknown[];
    lateConfigEvents?: unknown[] | Error;
    spentSecrets?: string[];
  }) => {
    const deleteEvent = jest.fn().mockResolvedValue(undefined);
    const publishWalletEvent = jest.fn().mockResolvedValue(undefined);
    const cacheEventsToDatabase = jest.fn().mockResolvedValue(undefined);
    jest.doMock("@cashu/cashu-ts", () => ({
      Mint: jest.fn(),
      Wallet: jest.fn(() => ({
        loadMint: jest.fn().mockResolvedValue(undefined),
        checkProofsStates: jest.fn(async (proofs: Proof[]) =>
          proofs.map((p) => ({
            Y: `Y-${p.secret}`,
            state: spentSecrets.includes(p.secret) ? "SPENT" : "UNSPENT",
          }))
        ),
      })),
      hashToCurve: jest.fn((bytes: Uint8Array) => ({
        toHex: () => `Y-${Buffer.from(bytes).toString("utf8")}`,
      })),
    }));
    jest.doMock("@/utils/nostr/nostr-helper-functions", () => ({
      getLocalStorageData: jest.fn(() => ({ tokens: [] })),
      deleteEvent,
      verifyNip05Identifier: jest.fn(),
      publishWalletEvent,
    }));
    jest.doMock("@/utils/db/db-client", () => ({ cacheEventsToDatabase }));
    const { fetchCashuWallet } = await import("../fetch-service");

    global.fetch = jest
      .fn()
      .mockResolvedValue(dbResponse(dbEvents)) as typeof global.fetch;
    const nostr = {
      fetch: jest.fn(async () => relayProofEvents),
      fetchWithStatus: jest.fn(async (...args: any[]) => {
        if (!args[4]?.waitForAllRelays) {
          return { events: relayConfigEvents, complete: !lateConfigEvents };
        }
        if (lateConfigEvents instanceof Error) throw lateConfigEvents;
        return {
          events: [...relayConfigEvents, ...(lateConfigEvents ?? [])],
          complete: false,
        };
      }),
    } as any;
    const signer = {
      getPubKey: jest.fn().mockResolvedValue(USER_PUBKEY),
      decrypt: jest.fn(async (_pubkey: string, content: string) => content),
    };

    const result = await fetchCashuWallet(
      nostr,
      signer as any,
      ["wss://default.example"],
      jest.fn()
    );
    const proofFetchRelays = nostr.fetch.mock.calls.find(
      ([filters]: [{ kinds: number[] }[]]) => filters[0]!.kinds.includes(7375)
    )?.[2];
    return {
      result,
      deleteEvent,
      publishWalletEvent,
      cacheEventsToDatabase,
      configReads: nostr.fetchWithStatus.mock.calls.length,
      proofFetchRelays,
    };
  };

  const configEvent = makeEvent({
    id: "config",
    kind: 17375,
    content: JSON.stringify([
      ["privkey", "11".repeat(32)],
      ["mint", MINT],
    ]),
  });

  it("keeps and caches the wallet identity that only a slow relay has", async () => {
    const { result, publishWalletEvent, cacheEventsToDatabase } =
      await runWallet({ lateConfigEvents: [configEvent] });

    expect(cacheEventsToDatabase).toHaveBeenCalledWith([configEvent]);

    expect(publishWalletEvent).not.toHaveBeenCalled();
    expect(result.cashuPrivkey).toBe("11".repeat(32));
    expect(result.cashuMints).toEqual([MINT]);
  });

  it("uses the newer identity that a slow relay has over an old one", async () => {
    const newer = makeEvent({
      id: "newer-config",
      kind: 17375,
      created_at: configEvent.created_at + 1,
      content: JSON.stringify([["privkey", "22".repeat(32)]]),
    });
    for (const old of [
      { relayConfigEvents: [configEvent] },
      { dbEvents: [configEvent] },
    ]) {
      const { result, publishWalletEvent } = await runWallet({
        ...old,
        lateConfigEvents: [newer],
      });

      expect(publishWalletEvent).not.toHaveBeenCalled();
      expect(result.cashuPrivkey).toBe("22".repeat(32));
      expect(result.cashuMints).toEqual([MINT]);
    }
  });

  it("reads the identity once when every relay answers", async () => {
    const { result, configReads } = await runWallet({
      relayConfigEvents: [configEvent],
    });

    expect(configReads).toBe(1);
    expect(result.cashuPrivkey).toBe("11".repeat(32));
  });

  it("creates a wallet identity when no relay has one", async () => {
    const { result, publishWalletEvent } = await runWallet({});

    expect(publishWalletEvent).toHaveBeenCalledTimes(1);
    expect(result.cashuPrivkey).toBeDefined();
  });

  it("doesn't create a wallet identity when the second read fails", async () => {
    const { result, publishWalletEvent } = await runWallet({
      lateConfigEvents: new Error("offline"),
    });

    expect(publishWalletEvent).not.toHaveBeenCalled();
    expect(result.cashuPrivkey).toBeUndefined();
  });

  it("reads relays and mints from the newest cached wallet-state event", async () => {
    const { result, proofFetchRelays } = await runWallet({
      dbEvents: [
        walletStateEvent("newer", 200, [
          ["relay", "wss://new.example"],
          ["mint", "https://new-mint.example"],
        ]),
        walletStateEvent("older", 100, [
          ["relay", "wss://old.example"],
          ["mint", "https://old-mint.example"],
        ]),
      ],
    });

    expect(proofFetchRelays).toEqual(["wss://new.example"]);
    expect(result.cashuMints).toEqual(["https://new-mint.example"]);
  });

  it("reads relays and mints from the newest relay wallet-state event", async () => {
    const { result, proofFetchRelays } = await runWallet({
      relayConfigEvents: [
        walletStateEvent("newer", 200, [
          ["relay", "wss://new.example"],
          ["mint", "https://new-mint.example"],
        ]),
        walletStateEvent("older", 100, [
          ["relay", "wss://old.example"],
          ["mint", "https://old-mint.example"],
        ]),
      ],
    });

    expect(proofFetchRelays).toEqual(["wss://new.example"]);
    expect(result.cashuMints).toEqual(["https://new-mint.example"]);
  });

  it("queries each wallet relay once when the wallet-state event repeats it", async () => {
    const { proofFetchRelays } = await runWallet({
      dbEvents: [
        walletStateEvent("state", 100, [
          ["relay", "wss://wallet.example"],
          ["relay", "wss://wallet.example"],
        ]),
      ],
    });

    expect(proofFetchRelays).toEqual(["wss://wallet.example"]);
  });

  it("lists a mint once when several cached and relay proof events use it", async () => {
    const { result } = await runWallet({
      dbEvents: [
        proofEvent("db-1", [proof("s1")]),
        proofEvent("db-2", [proof("s2")]),
      ],
      relayProofEvents: [proofEvent("relay-1", [proof("s3")])],
    });

    expect(result.cashuMints).toEqual([MINT]);
    expect(result.cashuProofs.map((p) => p.secret).sort()).toEqual([
      "s1",
      "s2",
      "s3",
    ]);
  });

  it("does not delete a proof event that holds no proofs", async () => {
    const { deleteEvent, result } = await runWallet({
      relayProofEvents: [
        proofEvent("unspent", [proof("live")]),
        proofEvent("empty", []),
      ],
    });

    expect(deleteEvent).not.toHaveBeenCalled();
    expect(result.cashuProofs.map((p) => p.secret)).toEqual(["live"]);
  });

  it("deletes only proof events whose proofs are all spent", async () => {
    const { deleteEvent, result } = await runWallet({
      relayProofEvents: [
        proofEvent("spent", [proof("gone")]),
        proofEvent("unspent", [proof("live")]),
        proofEvent("empty", []),
      ],
      spentSecrets: ["gone"],
    });

    expect(deleteEvent).toHaveBeenCalledTimes(1);
    expect(deleteEvent.mock.calls[0][2]).toEqual(["spent"]);
    expect(result.cashuProofs.map((p) => p.secret)).toEqual(["live"]);
  });
});

describe("fetchAllPosts zapsnag notes", () => {
  it("requests notes tagged with either zapsnag hashtag", async () => {
    jest.doMock("@/utils/db/db-client", () => ({
      cacheEventsToDatabase: jest.fn().mockResolvedValue(undefined),
    }));
    const { fetchAllPosts } = await import("../fetch-service");
    global.fetch = jest
      .fn()
      .mockResolvedValue(dbResponse([])) as typeof global.fetch;

    const shopstrTagged = makeEvent({
      id: "shopstr-tagged",
      tags: [["t", "shopstr-zapsnag"]],
    });
    const plainTagged = makeEvent({
      id: "plain-tagged",
      tags: [["t", "zapsnag"]],
    });
    const untagged = makeEvent({ id: "untagged", tags: [["t", "coffee"]] });
    // Behaves like a relay: returns only the stored events that match the
    // requested filters.
    const nostr = {
      fetch: jest.fn(async (filters: any[]) =>
        [shopstrTagged, plainTagged, untagged].filter((event) =>
          matchFilters(filters, event as any)
        )
      ),
    } as any;

    const { productEvents } = await fetchAllPosts(
      nostr,
      ["wss://relay.example"],
      jest.fn()
    );

    expect(productEvents.map((event) => event.id).sort()).toEqual([
      "plain-tagged",
      "shopstr-tagged",
    ]);
  });
});
