const makeBaseEvent = (overrides: Record<string, any> = {}) => ({
  id: "event-id",
  pubkey: "pubkey",
  created_at: 1,
  kind: 1,
  tags: [],
  content: "",
  sig: "sig",
  ...overrides,
});

export {};

const makeProductEvent = (overrides: Record<string, any> = {}) =>
  makeBaseEvent({
    kind: 30402,
    tags: [["d", "listing-1"]],
    ...overrides,
  });

const makeDbPayload = <T>(items: T[]) => ({
  ok: true,
  json: async () => items,
});

describe("fetchAllPostsAbortable", () => {
  beforeEach(() => {
    jest.resetModules();
    jest.clearAllMocks();
  });

  it("stops loading products when aborted before the first DB batch resolves", async () => {
    const cacheEventsToDatabase = jest.fn().mockResolvedValue(undefined);

    jest.doMock("@/utils/db/db-client", () => ({
      cacheEventsToDatabase,
    }));

    const { fetchAllPostsAbortable } =
      await import("../fetch-all-posts-abortable");

    const editProductContext = jest.fn();
    const nostr = {
      subscribe: jest.fn(),
    } as any;

    global.fetch = jest.fn((_, init) => {
      return new Promise((_, reject) => {
        const abortError = Object.assign(new Error("Aborted"), {
          name: "AbortError",
        });
        const signal = (init as RequestInit | undefined)?.signal;

        if (signal?.aborted) {
          reject(abortError);
          return;
        }

        signal?.addEventListener(
          "abort",
          () => {
            reject(abortError);
          },
          { once: true }
        );
      });
    }) as typeof global.fetch;

    const abortController = new AbortController();
    const promise = fetchAllPostsAbortable(
      nostr,
      ["wss://relay.example"],
      editProductContext,
      abortController.signal
    );

    abortController.abort();

    await expect(promise).resolves.toEqual({
      productEvents: [],
      profileSetFromProducts: new Set(),
    });

    expect(editProductContext).not.toHaveBeenCalled();
    expect(nostr.subscribe).not.toHaveBeenCalled();
    expect(cacheEventsToDatabase).not.toHaveBeenCalled();
  });

  it("closes the relay subscription when aborted during relay loading", async () => {
    const cacheEventsToDatabase = jest.fn().mockResolvedValue(undefined);

    jest.doMock("@/utils/db/db-client", () => ({
      cacheEventsToDatabase,
    }));

    const { fetchAllPostsAbortable } =
      await import("../fetch-all-posts-abortable");

    let params: { onevent: (event: any) => void } | undefined;
    const sub = {
      close: jest.fn().mockResolvedValue(undefined),
    };
    const nostr = {
      subscribe: jest.fn((_filters, subscribeParams) => {
        params = subscribeParams;
        return Promise.resolve(sub);
      }),
    } as any;

    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(makeDbPayload([])) as typeof global.fetch;

    const editProductContext = jest.fn();
    const abortController = new AbortController();
    const promise = fetchAllPostsAbortable(
      nostr,
      ["wss://relay.example"],
      editProductContext,
      abortController.signal
    );

    await new Promise((resolve) => setTimeout(resolve, 0));
    params!.onevent(makeProductEvent({ id: "relay-product" }));
    abortController.abort();

    await expect(promise).resolves.toEqual({
      productEvents: [],
      profileSetFromProducts: new Set(),
    });
    expect(sub.close).toHaveBeenCalledTimes(1);
    expect(editProductContext).not.toHaveBeenCalled();
    expect(cacheEventsToDatabase).not.toHaveBeenCalled();
  });

  it("merges valid relay listings and caches only valid product events", async () => {
    const cacheEventsToDatabase = jest.fn().mockResolvedValue(undefined);

    jest.doMock("@/utils/db/db-client", () => ({
      cacheEventsToDatabase,
    }));

    const { fetchAllPostsAbortable } =
      await import("../fetch-all-posts-abortable");

    let params:
      | {
          onevent: (event: any) => void;
          oneose: () => void;
        }
      | undefined;
    const sub = {
      close: jest.fn().mockResolvedValue(undefined),
    };
    const nostr = {
      subscribe: jest.fn((_filters, subscribeParams) => {
        params = subscribeParams;
        return Promise.resolve(sub);
      }),
    } as any;

    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(makeDbPayload([])) as typeof global.fetch;

    const relayProduct = makeProductEvent({
      id: "relay-product",
      pubkey: "seller",
      created_at: 10,
      sig: "sig-relay-product",
    });
    const invalidProduct = makeProductEvent({
      id: "",
      pubkey: "seller",
      created_at: 20,
      sig: "sig-invalid",
    });
    const editProductContext = jest.fn();

    const promise = fetchAllPostsAbortable(
      nostr,
      ["wss://relay.example"],
      editProductContext
    );

    await new Promise((resolve) => setTimeout(resolve, 0));
    params!.onevent(relayProduct);
    params!.onevent(invalidProduct);
    params!.oneose();

    await expect(promise).resolves.toEqual({
      productEvents: [relayProduct],
      profileSetFromProducts: new Set(["seller"]),
    });
    expect(editProductContext).toHaveBeenLastCalledWith([relayProduct], false);
    expect(cacheEventsToDatabase).toHaveBeenCalledWith([relayProduct]);
    expect(sub.close).toHaveBeenCalledTimes(1);
  });

  it("merges NIP-99 listings by pubkey and d tag across DB and relay events", async () => {
    const cacheEventsToDatabase = jest.fn().mockResolvedValue(undefined);

    jest.doMock("@/utils/db/db-client", () => ({
      cacheEventsToDatabase,
    }));

    const { fetchAllPostsAbortable } =
      await import("../fetch-all-posts-abortable");

    let params:
      | {
          onevent: (event: any) => void;
          oneose: () => void;
        }
      | undefined;
    const sub = {
      close: jest.fn().mockResolvedValue(undefined),
    };
    const nostr = {
      subscribe: jest.fn((_filters, subscribeParams) => {
        params = subscribeParams;
        return Promise.resolve(sub);
      }),
    } as any;

    const cachedOlderListing = makeProductEvent({
      id: "cached-old",
      pubkey: "seller",
      created_at: 10,
      tags: [["d", "shared-listing"]],
      sig: "sig-cached-old",
    });
    const cachedSeparateListing = makeProductEvent({
      id: "cached-separate",
      pubkey: "seller",
      created_at: 11,
      tags: [["d", "separate-listing"]],
      sig: "sig-cached-separate",
    });
    const relayUpdatedListing = makeProductEvent({
      id: "relay-updated",
      pubkey: "seller",
      created_at: 20,
      tags: [["d", "shared-listing"]],
      sig: "sig-relay-updated",
    });

    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(
        makeDbPayload([cachedOlderListing, cachedSeparateListing])
      ) as typeof global.fetch;

    const editProductContext = jest.fn();
    const promise = fetchAllPostsAbortable(
      nostr,
      ["wss://relay.example"],
      editProductContext
    );

    await new Promise((resolve) => setTimeout(resolve, 0));
    params!.onevent(relayUpdatedListing);
    params!.oneose();

    await expect(promise).resolves.toEqual({
      productEvents: [relayUpdatedListing, cachedSeparateListing],
      profileSetFromProducts: new Set(["seller"]),
    });
    expect(nostr.subscribe).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({
          kinds: [30402],
        }),
      ]),
      expect.any(Object),
      ["wss://relay.example"]
    );
    expect(editProductContext).toHaveBeenNthCalledWith(
      1,
      [cachedOlderListing, cachedSeparateListing],
      true
    );
    expect(editProductContext).toHaveBeenLastCalledWith(
      [relayUpdatedListing, cachedSeparateListing],
      false
    );
    expect(cacheEventsToDatabase).toHaveBeenCalledWith([relayUpdatedListing]);
    expect(sub.close).toHaveBeenCalledTimes(1);
  });

  describe("listing deletions", () => {
    const listing = makeProductEvent({
      id: "listing-v1",
      pubkey: "seller",
      created_at: 10,
    });
    const makeDeletion = (target: string[]) =>
      makeBaseEvent({
        id: "deletion",
        pubkey: "seller",
        created_at: 20,
        kind: 5,
        tags: [target, ["k", "30402"]],
      });
    const deletion = makeDeletion(["a", "30402:seller:listing-1"]);

    const loadPosts = async (dbEvents: any[], relayEvents: any[]) => {
      const cacheEventsToDatabase = jest.fn().mockResolvedValue(undefined);
      jest.doMock("@/utils/db/db-client", () => ({ cacheEventsToDatabase }));
      const { fetchAllPostsAbortable } =
        await import("../fetch-all-posts-abortable");

      global.fetch = jest
        .fn()
        .mockResolvedValueOnce(makeDbPayload(dbEvents)) as typeof global.fetch;
      const nostr = {
        // Only sends the kinds that were asked for, like a relay does.
        subscribe: jest.fn(async (filters, params) => {
          const kinds = filters.flatMap((filter: any) => filter.kinds);
          relayEvents
            .filter((event) => kinds.includes(event.kind))
            .forEach((event) => params.onevent(event));
          params.oneose();
          return { close: jest.fn().mockResolvedValue(undefined) };
        }),
      } as any;
      const editProductContext = jest.fn();

      const { productEvents } = await fetchAllPostsAbortable(
        nostr,
        ["wss://relay.example"],
        editProductContext
      );
      expect(editProductContext).toHaveBeenLastCalledWith(productEvents, false);
      return {
        ids: productEvents.map((event) => event.id),
        cachedIds: cacheEventsToDatabase.mock.calls
          .flatMap(([events]) => events)
          .map((event) => event.id),
      };
    };

    it("does not show or cache a deleted listing a relay still holds", async () => {
      const { ids, cachedIds } = await loadPosts([], [listing, deletion]);

      expect(ids).toEqual([]);
      expect(cachedIds).not.toContain("listing-v1");
    });

    it("removes a listing loaded from the DB and reports its deletion", async () => {
      const { ids, cachedIds } = await loadPosts([listing], [deletion]);

      expect(ids).toEqual([]);
      expect(cachedIds).toEqual(["deletion"]);
    });

    it("does not fall back to an older version when the newest is deleted by id", async () => {
      const newest = { ...listing, id: "listing-v2", created_at: 15 };
      const { ids, cachedIds } = await loadPosts(
        [],
        [listing, newest, makeDeletion(["e", "listing-v2"])]
      );

      expect(ids).toEqual([]);
      expect(cachedIds).toEqual(["deletion"]);
    });

    it("keeps a listing published again at the same address after the deletion", async () => {
      const relisted = { ...listing, id: "relisted", created_at: 30 };
      const { ids, cachedIds } = await loadPosts(
        [listing],
        [listing, deletion, relisted]
      );

      expect(ids).toEqual(["relisted"]);
      expect(cachedIds).not.toContain("deletion");
    });
  });
});
