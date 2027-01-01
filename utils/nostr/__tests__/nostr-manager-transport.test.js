/** @jest-environment node */
import { createServer } from "node:net";
import { WebSocketServer } from "ws";
import { finalizeEvent, generateSecretKey } from "nostr-tools";
import { NostrManager } from "../nostr-manager";

// Exercise nostr-tools itself: its pool synthesizes EOSE on both subscription
// timeout and CLOSED, which a mock oneose() callback does not distinguish.
describe("NostrManager relay completion over WebSocket", () => {
  let server;
  let url;
  const managers = [];
  const event = finalizeEvent(
    {
      kind: 30409,
      tags: [
        ["d", "a".repeat(64)],
        ["decision", "release:seller"],
      ],
      content: "",
      created_at: Math.floor(Date.now() / 1000),
    },
    generateSecretKey()
  );

  // Milliseconds that a relay takes to accept a connection.
  const delays = { "/slow": 1200, "/slower": 2000 };
  const slowEvents = Object.fromEntries(
    Object.keys(delays).map((path) => [
      path,
      finalizeEvent(
        { kind: 30409, tags: [["d", path]], content: "", created_at: 1 },
        generateSecretKey()
      ),
    ])
  );

  beforeAll(async () => {
    server = new WebSocketServer({
      host: "127.0.0.1",
      port: 0,
      verifyClient: ({ req }, accept) =>
        setTimeout(() => accept(true), delays[req.url] ?? 0),
    });
    await new Promise((resolve) => server.once("listening", resolve));
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("No relay port");
    url = `ws://127.0.0.1:${address.port}`;
    server.on("connection", (socket, request) => {
      socket.on("message", (data) => {
        const [command, id] = JSON.parse(data.toString());
        if (command === "EVENT")
          socket.send(JSON.stringify(["OK", id.id, true, ""]));
        if (command !== "REQ") return;
        const reply = slowEvents[request.url] ?? event;
        socket.send(JSON.stringify(["EVENT", id, reply]));
        if (request.url === "/closed")
          socket.send(
            JSON.stringify(["CLOSED", id, "error: lookup unavailable"])
          );
        else if (request.url !== "/silent")
          socket.send(JSON.stringify(["EOSE", id]));
      });
    });
  });

  afterEach(() => {
    for (const manager of managers.splice(0)) manager.close();
    for (const socket of server.clients) socket.terminate();
  });
  afterAll(async () => {
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve()))
    );
  });

  function manager(paths, params) {
    const instance = new NostrManager(
      paths.map((path) => (path.startsWith("/") ? url + path : path)),
      params
    );
    managers.push(instance);
    return instance;
  }

  it("certifies genuine EOSE and deduplicates events across relays", async () => {
    const result = await manager(["/good", "/also-good"]).fetchWithStatus(
      [{ kinds: [30409] }],
      undefined,
      undefined,
      1000
    );
    expect(result).toEqual({ events: [event], complete: true });
  });

  it("does not certify the library's timeout-generated EOSE", async () => {
    const result = await manager(["/silent"]).fetchWithStatus(
      [{ kinds: [30409] }],
      { maxWait: 50 },
      undefined,
      300
    );
    expect(result).toEqual({ events: [event], complete: false });
  });

  it("does not certify a CLOSED response even when another relay completed", async () => {
    const result = await manager(["/good", "/closed"]).fetchWithStatus(
      [{ kinds: [30409] }],
      undefined,
      undefined,
      1000
    );
    expect(result).toEqual({ events: [event], complete: false });
  });

  it("reports responded and total relay counts over WebSocket without certifying closed or silent relays", async () => {
    const result = await manager([
      "/good",
      "/also-good",
      "/good-3",
      "/closed",
      "/silent",
    ]).fetchWithRelayStatus(
      [{ kinds: [30409] }],
      { maxWait: 50 },
      undefined,
      250
    );
    expect(result).toEqual({
      events: [event],
      complete: false,
      respondedRelays: 3,
      totalRelays: 5,
    });
  });

  describe("relays that are slow to connect", () => {
    const filters = [{ kinds: [30409] }];
    const params = { connectionTimeout: 500 };
    const read = (nostr, options, readParams = {}) =>
      nostr.fetchWithStatus(filters, readParams, undefined, 8000, options);
    const ids = ({ events }) => events.map(({ id }) => id).sort();
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const fastAndSlow = [event.id, slowEvents["/slow"].id].sort();
    const deadSockets = new Set();
    let dead;
    let deadUrl;

    beforeAll(async () => {
      // Accepts TCP but never answers the WebSocket handshake.
      dead = createServer((socket) =>
        deadSockets.add(socket.on("error", () => {}))
      );
      await new Promise((resolve) => dead.listen(0, "127.0.0.1", resolve));
      deadUrl = `ws://127.0.0.1:${dead.address().port}`;
    });
    afterEach(async () => {
      for (const socket of deadSockets) socket.destroy();
      deadSockets.clear();
      await wait(50);
    });
    afterAll(() => dead.close());

    it("waits for a dead relay once, for the connection timeout", async () => {
      const nostr = manager(["/good", deadUrl], params);

      const times = [];
      for (let index = 0; index < 3; index += 1) {
        const startedAt = Date.now();
        const result = await read(nostr);
        times.push(Date.now() - startedAt);
        expect(result).toEqual({ events: [event], complete: false });
      }

      expect(times[0]).toBeLessThan(4000);
      expect(times[1]).toBeLessThan(params.connectionTimeout);
      expect(times[2]).toBeLessThan(params.connectionTimeout);
    });

    it("doesn't wait when another read is waiting for the dead relay", async () => {
      const nostr = manager(["/good", deadUrl], params);
      await wait(500);
      const patient = nostr.fetchWithStatus(filters, {}, [deadUrl], 5000);

      const startedAt = Date.now();
      expect(ids(await read(nostr))).toEqual([event.id]);
      expect(Date.now() - startedAt).toBeLessThan(4000);
      const secondStartedAt = Date.now();
      expect(ids(await read(nostr))).toEqual([event.id]);
      expect(Date.now() - secondStartedAt).toBeLessThan(
        params.connectionTimeout
      );
      expect(await patient).toEqual({ events: [], complete: false });
    }, 10_000);

    it("keeps connecting to a slow relay and uses it in later reads", async () => {
      const nostr = manager(["/good", "/slow"], params);
      expect(ids(await read(nostr))).toEqual([event.id]);
      expect(ids(await read(nostr))).toEqual([event.id]);
      await wait(2000);

      const result = await read(nostr);
      expect(ids(result)).toEqual(fastAndSlow);
      expect(result.complete).toBe(true);
    });

    it("doesn't stop at the first answer when every relay is slow", async () => {
      const nostr = manager(["/slow", "/slower"], {
        connectionTimeout: 1000,
      });
      // Joins the short attempts that adding the relays started.
      expect(ids(await read(nostr))).toEqual([]);

      const result = await read(nostr);
      expect(ids(result)).toEqual(
        Object.values(slowEvents)
          .map(({ id }) => id)
          .sort()
      );
      expect(result.complete).toBe(true);
    });

    it("waits for slow relays when asked to", async () => {
      const nostr = manager(["/good", "/slow"], params);

      const result = await read(nostr, { waitForAllRelays: true });
      expect(ids(result)).toEqual(fastAndSlow);
      expect(result.complete).toBe(true);
    });

    it("limits how long a connected relay takes to answer", async () => {
      const nostr = manager(["/good", "/silent", deadUrl], params);

      const startedAt = Date.now();
      const result = await read(nostr, { answerTimeout: 500 });
      expect(Date.now() - startedAt).toBeLessThan(4000);
      expect(result).toEqual({ events: [event], complete: false });
    });

    it("publishes without waiting for the connection attempt of a read", async () => {
      const nostr = manager(["/good", deadUrl], params);
      await read(nostr);
      await read(nostr);

      const startedAt = Date.now();
      const results = await nostr.publish(event);
      expect(Date.now() - startedAt).toBeLessThan(4000);
      expect(results.map(({ value }) => value)).toEqual([
        "",
        "connection failure: connection timed out",
      ]);
    });

    it("doesn't report a failed publish when every relay is slow", async () => {
      const nostr = manager(["/slow", "/slower"], params);
      await wait(500);
      const reading = read(nostr);

      const results = await nostr.publish(event);
      expect(results.map(({ value }) => value)).toEqual([
        "",
        expect.any(String),
      ]);
      await reading;
    });

    it("closes a slow relay that connects after the manager was closed", async () => {
      const nostr = manager(["/good", "/slow"], params);
      await read(nostr);
      await read(nostr);
      nostr.close();
      await wait(2000);

      // nostr-tools never closes the first attempt, which timed out.
      expect(server.clients.size).toBeLessThanOrEqual(1);
    });

    it("stops one read on abort without breaking the connection for others", async () => {
      const nostr = manager(["/slow"], params);
      await wait(500);
      const controller = new AbortController();
      const aborted = read(nostr, {}, { abort: controller.signal });
      const other = read(nostr);
      controller.abort();

      expect(await aborted).toEqual({ events: [], complete: false });
      expect(ids(await other)).toEqual([slowEvents["/slow"].id]);
    });
  });
});
