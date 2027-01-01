/** @jest-environment node */
import { WebSocketServer } from "ws";
import {
  finalizeEvent,
  generateSecretKey,
  getPublicKey,
  verifyEvent,
} from "nostr-tools";
import { NostrManager } from "../nostr-manager";
import { RelayAuthSession } from "../relay-auth";

// A relay that enforces NIP-42, because the behavior under test depends on how
// nostr-tools handles AUTH, CLOSED and OK on real connections.
describe("NIP-42 relay authentication", () => {
  const userKey = generateSecretKey();
  const user = getPublicKey(userKey);
  const otherKey = generateSecretKey();
  const now = () => Math.floor(Date.now() / 1000);
  const wrapFor = (pubkey) =>
    finalizeEvent(
      { kind: 1059, tags: [["p", pubkey]], content: "x", created_at: now() },
      generateSecretKey()
    );
  const message = wrapFor(user);
  const inbox = [{ kinds: [1059], "#p": [user] }];

  let server;
  let url;
  let connections;
  let rejectAuth;
  const managers = [];

  beforeAll(async () => {
    server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await new Promise((resolve) => server.once("listening", resolve));
    url = `ws://127.0.0.1:${server.address().port}`;
    server.on("connection", (socket, request) => {
      const open = request.url === "/open";
      const challenge = `challenge-${connections.length}`;
      const connection = { authed: null, events: [], openSubs: new Set() };
      connections.push(connection);
      const send = (...parts) => socket.send(JSON.stringify(parts));
      if (!open) send("AUTH", challenge);

      socket.on("message", (data) => {
        const [command, arg] = JSON.parse(data.toString());
        const allowed = open || connection.authed;
        if (command === "AUTH") {
          const tag = (name) => arg.tags.find((t) => t[0] === name)?.[1];
          const ok =
            !rejectAuth &&
            arg.kind === 22242 &&
            verifyEvent(arg) &&
            tag("challenge") === challenge &&
            new URL(tag("relay")).host === request.headers.host;
          if (ok) connection.authed = arg.pubkey;
          send("OK", arg.id, ok, ok ? "" : "restricted: not allowed");
        } else if (command === "REQ") {
          if (!allowed) return send("CLOSED", arg, "auth-required: log in");
          connection.openSubs.add(arg);
          send("EVENT", arg, message);
          send("EOSE", arg);
        } else if (command === "CLOSE") {
          connection.openSubs.delete(arg);
        } else if (command === "EVENT") {
          if (allowed) connection.events.push(arg.id);
          send("OK", arg.id, !!allowed, allowed ? "" : "auth-required: log in");
        }
      });
    });
  });

  beforeEach(() => {
    connections = [];
    rejectAuth = false;
    jest.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    for (const manager of managers.splice(0)) manager.close();
    for (const socket of server.clients) socket.terminate();
    jest.restoreAllMocks();
  });
  afterAll(() => new Promise((resolve) => server.close(resolve)));

  const signWith = (key) =>
    jest.fn(async (template) => finalizeEvent(template, key));

  function setup(paths = ["/auth"], sign = signWith(userKey)) {
    const manager = new NostrManager(paths.map((path) => url + path));
    managers.push(manager);
    manager.setAuthIdentity({ pubkey: user, sign });
    return { manager, sign };
  }

  const read = (manager, filters = inbox, timeout = 2000) =>
    manager.fetchWithRelayStatus(filters, undefined, undefined, timeout);

  const until = async (check) => {
    for (let i = 0; i < 100 && !check(); i++)
      await new Promise((resolve) => setTimeout(resolve, 10));
    expect(check()).toBe(true);
  };

  it("reads the user's messages from a relay that requires AUTH", async () => {
    const { manager, sign } = setup(["/auth", "/open"]);
    expect(await read(manager)).toEqual({
      events: [message],
      complete: true,
      respondedRelays: 2,
      totalRelays: 2,
    });
    expect(sign).toHaveBeenCalledTimes(1);
  });

  it("signs once per relay, also for simultaneous reads, and closes its subscriptions", async () => {
    const { manager, sign } = setup();
    const results = await Promise.all([read(manager), read(manager)]);
    results.push(await read(manager));
    expect(results.every((result) => result.complete)).toBe(true);
    expect(sign).toHaveBeenCalledTimes(1);
    await until(() => connections.every((c) => c.openSubs.size === 0));
  });

  it("reports an incomplete read when nobody is signed in", async () => {
    const { manager } = setup();
    manager.setAuthIdentity(undefined);
    expect(await read(manager)).toMatchObject({ events: [], complete: false });
  });

  it.each([
    ["no author or recipient", [{ kinds: [30402] }]],
    ["another recipient", [{ kinds: [1059], "#p": [user, "a".repeat(64)] }]],
    [
      "one filter about someone else",
      [...inbox, { authors: ["b".repeat(64)] }],
    ],
  ])("does not identify the user for a read with %s", async (_, filters) => {
    const { manager, sign } = setup();
    expect((await read(manager, filters)).complete).toBe(false);
    expect(sign).not.toHaveBeenCalled();
  });

  it("publishes the user's own events after AUTH", async () => {
    const { manager } = setup();
    const event = finalizeEvent(
      { kind: 10002, tags: [], content: "", created_at: now() },
      userKey
    );
    const [result] = await manager.publish(event);
    expect(result.status).toBe("fulfilled");
    expect(connections.flatMap((c) => c.events)).toEqual([event.id]);
  });

  it("never sends a gift wrap over an authenticated connection", async () => {
    const { manager, sign } = setup(["/auth", "/open"]);
    await read(manager);
    const wrap = wrapFor(getPublicKey(otherKey));
    const results = await manager.publish(wrap);
    expect(results.map((result) => result.status)).toEqual([
      "rejected",
      "fulfilled",
    ]);
    expect(sign).toHaveBeenCalledTimes(1);
    const carriers = connections.filter((c) => c.events.includes(wrap.id));
    expect(carriers.map((c) => c.authed)).toEqual([null]);
  });

  it("does not hang or ask again after the user declines", async () => {
    const sign = jest.fn().mockRejectedValue(new Error("declined"));
    const { manager } = setup(["/auth", "/open"], sign);
    for (let i = 0; i < 2; i++) {
      const started = Date.now();
      expect(await read(manager, inbox, 5000)).toMatchObject({
        events: [message],
        complete: false,
        respondedRelays: 1,
      });
      expect(Date.now() - started).toBeLessThan(2000);
    }
    expect(sign).toHaveBeenCalledTimes(1);
  });

  it("does not send an AUTH signed by a different account", async () => {
    const { manager } = setup(["/auth"], signWith(otherKey));
    expect((await read(manager)).complete).toBe(false);
    expect(connections.every((c) => c.authed === null)).toBe(true);
  });

  it("does not ask again when the relay rejects the AUTH", async () => {
    rejectAuth = true;
    const { manager, sign } = setup();
    expect((await read(manager)).complete).toBe(false);
    expect((await read(manager)).complete).toBe(false);
    expect(sign).toHaveBeenCalledTimes(1);
  });

  it("drops the old account's connection when the account changes", async () => {
    const { manager } = setup();
    await read(manager);
    const before = server.clients.size;
    manager.setAuthIdentity(undefined);
    await until(() => server.clients.size === before - 1);
    expect((await read(manager)).complete).toBe(false);
  });

  it("stops waiting for a slow signer but uses its signature later", async () => {
    let approve;
    const sign = jest.fn(
      (template) =>
        new Promise((resolve) => {
          approve = () => resolve(finalizeEvent(template, userKey));
        })
    );
    const session = new RelayAuthSession({ pubkey: user, sign }, 100);
    const attempt = () =>
      new Promise((resolve) => {
        const events = [];
        const sub = session.read(
          `${url}/auth`,
          inbox,
          {
            onevent: (event) => events.push(event.id),
            oneose: () => sub.close().then(() => resolve(events)),
            onclose: resolve,
          },
          { connectionTimeout: 1000, eoseTimeout: 5000 }
        );
      });
    expect(await attempt()).toMatch(/^auth-required: no signature yet/);
    approve();
    expect(await attempt()).toEqual([message.id]);
    expect(sign).toHaveBeenCalledTimes(1);
    session.close();
  });
});
