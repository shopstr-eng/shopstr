import type { NextApiRequest, NextApiResponse } from "next";
import type { ApiKeyRecord } from "@/utils/mcp/auth";

const extractBearerTokenMock = jest.fn();
const validateApiKeyMock = jest.fn();
const initializeApiKeysTableMock = jest.fn();
const applyRateLimitMock = jest.fn();
const recordRequestMock = jest.fn();

const createMcpServerMock = jest.fn();
const registerWriteToolsMock = jest.fn();
const StreamableHTTPServerTransportMock = jest.fn();

jest.mock("@/utils/mcp/auth", () => ({
  extractBearerToken: (...args: unknown[]) => extractBearerTokenMock(...args),
  validateApiKey: (...args: unknown[]) => validateApiKeyMock(...args),
  initializeApiKeysTable: (...args: unknown[]) =>
    initializeApiKeysTableMock(...args),
}));

jest.mock("@/utils/rate-limit", () => ({
  applyRateLimit: (...args: unknown[]) => applyRateLimitMock(...args),
}));

jest.mock("@/utils/mcp/metrics", () => ({
  recordRequest: (...args: unknown[]) => recordRequestMock(...args),
}));

jest.mock("@/mcp/server", () => ({
  createMcpServer: (...args: unknown[]) => createMcpServerMock(...args),
}));

jest.mock("@/mcp/tools/write-tools", () => ({
  registerWriteTools: (...args: unknown[]) => registerWriteToolsMock(...args),
}));

jest.mock("@modelcontextprotocol/sdk/server/streamableHttp.js", () => ({
  StreamableHTTPServerTransport: StreamableHTTPServerTransportMock,
}));

const invokeMcpCreateOrderMock = jest.fn();
const invokeMcpVerifyPaymentMock = jest.fn();

jest.mock("@/utils/mcp/internal-api", () => ({
  invokeMcpCreateOrder: (...args: unknown[]) =>
    invokeMcpCreateOrderMock(...args),
  invokeMcpVerifyPayment: (...args: unknown[]) =>
    invokeMcpVerifyPaymentMock(...args),
}));

// Only get_payment_methods, get_notifications, and list_seller_orders reach
// these two modules (via dynamic import() inside their tool callbacks) —
// mocked here so Phase 6 can drive them without a real Postgres pool.
const fetchAllProfilesFromDbMock = jest.fn();
const getUnreadMessageCountMock = jest.fn();
const listMcpOrdersMock = jest.fn();
const listMcpOrdersAsSellerMock = jest.fn();

jest.mock("@/utils/db/db-service", () => ({
  fetchAllProfilesFromDb: (...args: unknown[]) =>
    fetchAllProfilesFromDbMock(...args),
  getUnreadMessageCount: (...args: unknown[]) =>
    getUnreadMessageCountMock(...args),
}));

jest.mock("@/mcp/tools/purchase-tools", () => {
  const actual = jest.requireActual<
    typeof import("@/mcp/tools/purchase-tools")
  >("@/mcp/tools/purchase-tools");

  return {
    listMcpOrders: (...args: unknown[]) => listMcpOrdersMock(...args),
    listMcpOrdersAsSeller: (...args: unknown[]) =>
      listMcpOrdersAsSellerMock(...args),
    formatOrderForResponse: actual.formatOrderForResponse,
  };
});

const BUYER_PUBKEY = "b".repeat(64);

function makeApiKey(overrides: Partial<ApiKeyRecord> = {}): ApiKeyRecord {
  return {
    id: 1,
    key_prefix: "sk_test12",
    key_hash: "pbkdf2_sha256$1$salt$hash",
    name: "Test Agent",
    pubkey: BUYER_PUBKEY,
    permissions: "read_write",
    created_at: new Date().toISOString(),
    last_used_at: null,
    is_active: true,
    ...overrides,
  };
}

type MockResponse = {
  statusCode: number;
  jsonBody: unknown;
  headers: Record<string, string | number>;
  status(code: number): MockResponse;
  json(payload: unknown): MockResponse;
  setHeader(name: string, value: string | number): MockResponse;
  end(...args: unknown[]): MockResponse;
};

function createMockRequest(
  overrides: Partial<NextApiRequest> = {}
): NextApiRequest {
  return {
    method: "GET",
    headers: {
      host: "localhost:5000",
    },
    body: {},
    socket: {
      remoteAddress: "127.0.0.1",
      encrypted: false,
    },
    ...overrides,
  } as unknown as NextApiRequest;
}

function createMockResponse(): MockResponse {
  const res: MockResponse = {
    statusCode: 200,
    jsonBody: undefined,
    headers: {},
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.jsonBody = payload;
      // Real Next.js res.json() internally calls res.end(); the handler
      // relies on that to wire up its X-Response-Time/recordRequest hook.
      this.end();
      return this;
    },
    setHeader(name: string, value: string | number) {
      this.headers[name] = value;
      return this;
    },
    end() {
      return this;
    },
  };
  return res;
}

type FakeTransport = {
  handleRequest: jest.Mock;
  close: jest.Mock;
  options: Record<string, unknown>;
  sessionId: string;
};

let handler: typeof import("@/pages/api/mcp/index").default;
let callOrder: string[];
let transportInstances: FakeTransport[];
let fakeServer: { tool: jest.Mock; connect: jest.Mock };

beforeEach(async () => {
  jest.useFakeTimers();
  jest.resetModules();
  jest.clearAllMocks();

  callOrder = [];
  transportInstances = [];

  applyRateLimitMock.mockReturnValue(true);
  recordRequestMock.mockImplementation(() => undefined);

  extractBearerTokenMock.mockReturnValue("test-token");
  initializeApiKeysTableMock.mockImplementation(async () => {
    callOrder.push("initializeApiKeysTable");
  });
  validateApiKeyMock.mockImplementation(async () => {
    callOrder.push("validateApiKey");
    return makeApiKey();
  });

  fakeServer = {
    tool: jest.fn(),
    connect: jest.fn().mockResolvedValue(undefined),
  };
  createMcpServerMock.mockImplementation(() => fakeServer);
  registerWriteToolsMock.mockImplementation(() => undefined);

  fetchAllProfilesFromDbMock.mockResolvedValue([]);
  getUnreadMessageCountMock.mockResolvedValue(0);
  listMcpOrdersMock.mockResolvedValue([]);
  listMcpOrdersAsSellerMock.mockResolvedValue([]);

  StreamableHTTPServerTransportMock.mockImplementation(
    (options: Record<string, unknown>) => {
      const sessionId = `session-${transportInstances.length + 1}`;
      let initialized = false;
      const instance: FakeTransport = {
        handleRequest: jest.fn(
          async (
            _req: unknown,
            res: MockResponse,
            parsedBody?: { method?: unknown }
          ) => {
            if (parsedBody?.method === "initialize") {
              initialized = true;
              const onSessionInitialized = options.onsessioninitialized;
              if (typeof onSessionInitialized === "function") {
                await onSessionInitialized(sessionId);
              }
              res.status(200);
              res.end();
              return;
            }

            if (!initialized) {
              res.status(400).json({
                jsonrpc: "2.0",
                error: {
                  code: -32000,
                  message: "Bad Request: Server not initialized",
                },
                id: null,
              });
              return;
            }

            res.status(200);
            res.end();
          }
        ),
        close: jest.fn(),
        options,
        sessionId,
      };
      transportInstances.push(instance);
      return instance;
    }
  );

  handler = (await import("@/pages/api/mcp/index")).default;
});

afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
});

async function initializeSession() {
  const initializeReq = createMockRequest({
    method: "POST",
    body: { jsonrpc: "2.0", method: "initialize", id: 1 },
  });
  const initializeRes = createMockResponse();
  await handler(initializeReq, initializeRes as unknown as NextApiResponse);
  return { initializeReq, initializeRes };
}

describe("request gating, routing, instrumentation", () => {
  describe("rate limiting", () => {
    it("returns 429 without checking auth when the per-IP limit (mcp-protocol:ip) is exceeded", async () => {
      applyRateLimitMock.mockImplementationOnce(
        (_req: unknown, res: MockResponse) => {
          res.status(429).json({ error: "Too many requests" });
          return false;
        }
      );

      const req = createMockRequest({ method: "GET" });
      const res = createMockResponse();

      await handler(req, res as unknown as NextApiResponse);

      expect(res.statusCode).toBe(429);
      expect(extractBearerTokenMock).not.toHaveBeenCalled();
      expect(validateApiKeyMock).not.toHaveBeenCalled();
    });

    it("returns 429 without dispatching to any method handler when the per-key limit (mcp-protocol:key) is exceeded, after auth succeeds", async () => {
      applyRateLimitMock
        .mockImplementationOnce(() => true) // IP bucket passes
        .mockImplementationOnce((_req: unknown, res: MockResponse) => {
          res.status(429).json({ error: "Too many requests" });
          return false;
        });

      const req = createMockRequest({ method: "GET" });
      const res = createMockResponse();

      await handler(req, res as unknown as NextApiResponse);

      expect(res.statusCode).toBe(429);
      expect(validateApiKeyMock).toHaveBeenCalledTimes(1);
      expect(StreamableHTTPServerTransportMock).not.toHaveBeenCalled();
    });

    it("calls recordRequest with exactly (durationMs, false) — no tool-name argument — when either rate limit rejects", async () => {
      applyRateLimitMock.mockImplementationOnce(
        (_req: unknown, res: MockResponse) => {
          res.status(429).json({ error: "Too many requests" });
          return false;
        }
      );

      const req = createMockRequest({ method: "GET" });
      const res = createMockResponse();

      await handler(req, res as unknown as NextApiResponse);

      expect(recordRequestMock).toHaveBeenCalledWith(expect.any(Number), false);
      expect(recordRequestMock.mock.calls[0]).toHaveLength(2);
    });
  });

  describe("authentication", () => {
    it("returns 401 'Missing API key...' when extractBearerToken returns null, without calling validateApiKey", async () => {
      extractBearerTokenMock.mockReturnValue(null);

      const req = createMockRequest({ method: "GET" });
      const res = createMockResponse();

      await handler(req, res as unknown as NextApiResponse);

      expect(res.statusCode).toBe(401);
      expect(res.jsonBody).toEqual({
        jsonrpc: "2.0",
        error: {
          code: -32000,
          message: "Missing API key. Use Authorization: Bearer <key>",
        },
        id: null,
      });
      expect(validateApiKeyMock).not.toHaveBeenCalled();
      expect(recordRequestMock).toHaveBeenCalledWith(expect.any(Number), false);
    });

    it("returns 401 'Invalid or revoked API key' when validateApiKey resolves null", async () => {
      validateApiKeyMock.mockResolvedValueOnce(null);

      const req = createMockRequest({ method: "GET" });
      const res = createMockResponse();

      await handler(req, res as unknown as NextApiResponse);

      expect(res.statusCode).toBe(401);
      expect(res.jsonBody).toEqual({
        jsonrpc: "2.0",
        error: { code: -32000, message: "Invalid or revoked API key" },
        id: null,
      });
      expect(recordRequestMock).toHaveBeenCalledWith(expect.any(Number), false);
    });

    it("calls ensureTables/initializeApiKeysTable before validateApiKey", async () => {
      const req = createMockRequest({ method: "GET" });
      const res = createMockResponse();

      await handler(req, res as unknown as NextApiResponse);

      expect(callOrder).toEqual(["initializeApiKeysTable", "validateApiKey"]);
    });

    it("only calls initializeApiKeysTable once across repeated requests (tablesReady guard)", async () => {
      const req1 = createMockRequest({ method: "GET" });
      const res1 = createMockResponse();
      await handler(req1, res1 as unknown as NextApiResponse);

      const req2 = createMockRequest({ method: "GET" });
      const res2 = createMockResponse();
      await handler(req2, res2 as unknown as NextApiResponse);

      expect(initializeApiKeysTableMock).toHaveBeenCalledTimes(1);
    });
  });

  describe("method routing", () => {
    it("returns 405 'Method not allowed' for unsupported methods (e.g. PATCH)", async () => {
      const req = createMockRequest({ method: "PATCH" });
      const res = createMockResponse();

      await handler(req, res as unknown as NextApiResponse);

      expect(res.statusCode).toBe(405);
      expect(res.jsonBody).toEqual({
        jsonrpc: "2.0",
        error: { code: -32000, message: "Method not allowed" },
        id: null,
      });
      expect(StreamableHTTPServerTransportMock).not.toHaveBeenCalled();
    });

    it("lets the transport reject a non-initialize POST when no mcp-session-id header is present", async () => {
      const req = createMockRequest({
        method: "POST",
        body: { jsonrpc: "2.0", method: "tools/call", id: 1 },
      });
      const res = createMockResponse();

      await handler(req, res as unknown as NextApiResponse);

      expect(res.statusCode).toBe(400);
      expect(res.jsonBody).toEqual({
        jsonrpc: "2.0",
        error: {
          code: -32000,
          message: "Bad Request: Server not initialized",
        },
        id: null,
      });
      expect(StreamableHTTPServerTransportMock).toHaveBeenCalledTimes(1);
      expect(createMcpServerMock).toHaveBeenCalledTimes(1);
    });

    it("creates a new session when the body IS an 'initialize' call even if an unrecognized mcp-session-id header is present", async () => {
      const req = createMockRequest({
        method: "POST",
        headers: {
          host: "localhost:5000",
          "mcp-session-id": "unknown-session",
        },
        body: { jsonrpc: "2.0", method: "initialize", id: 1 },
      });
      const res = createMockResponse();

      await handler(req, res as unknown as NextApiResponse);

      expect(StreamableHTTPServerTransportMock).toHaveBeenCalledTimes(1);
    });

    it("reuses an initialized session for GET requests from the same API key", async () => {
      const initializeReq = createMockRequest({
        method: "POST",
        body: { jsonrpc: "2.0", method: "initialize", id: 1 },
      });
      const initializeRes = createMockResponse();

      await handler(initializeReq, initializeRes as unknown as NextApiResponse);

      const sessionReq = createMockRequest({
        method: "GET",
        headers: {
          host: "localhost:5000",
          "mcp-session-id": "session-1",
        },
      });
      const sessionRes = createMockResponse();

      await handler(sessionReq, sessionRes as unknown as NextApiResponse);

      expect(sessionRes.statusCode).toBe(200);
      expect(transportInstances[0]?.handleRequest).toHaveBeenCalledWith(
        sessionReq,
        sessionRes
      );
    });

    it("rejects requests when the session belongs to a different API key", async () => {
      const initializeReq = createMockRequest({
        method: "POST",
        body: { jsonrpc: "2.0", method: "initialize", id: 1 },
      });
      const initializeRes = createMockResponse();

      await handler(initializeReq, initializeRes as unknown as NextApiResponse);

      validateApiKeyMock.mockResolvedValueOnce(makeApiKey({ id: 2 }));

      const sessionReq = createMockRequest({
        method: "GET",
        headers: {
          host: "localhost:5000",
          "mcp-session-id": "session-1",
        },
      });
      const sessionRes = createMockResponse();

      await handler(sessionReq, sessionRes as unknown as NextApiResponse);

      expect(sessionRes.statusCode).toBe(403);
      expect(sessionRes.jsonBody).toEqual({
        jsonrpc: "2.0",
        error: {
          code: -32000,
          message: "Session belongs to a different API key",
        },
        id: null,
      });
    });

    it("rejects a POST reusing another API key's session with 403", async () => {
      await initializeSession();

      validateApiKeyMock.mockResolvedValueOnce(makeApiKey({ id: 2 }));

      const req = createMockRequest({
        method: "POST",
        headers: { host: "localhost:5000", "mcp-session-id": "session-1" },
        body: { jsonrpc: "2.0", method: "tools/call", id: 2 },
      });
      const res = createMockResponse();

      await handler(req, res as unknown as NextApiResponse);

      expect(res.statusCode).toBe(403);
      expect(res.jsonBody).toEqual({
        jsonrpc: "2.0",
        error: {
          code: -32000,
          message: "Session belongs to a different API key",
        },
        id: null,
      });
    });

    it("rejects a DELETE targeting another API key's session with 403", async () => {
      await initializeSession();

      validateApiKeyMock.mockResolvedValueOnce(makeApiKey({ id: 2 }));

      const req = createMockRequest({
        method: "DELETE",
        headers: { host: "localhost:5000", "mcp-session-id": "session-1" },
      });
      const res = createMockResponse();

      await handler(req, res as unknown as NextApiResponse);

      expect(res.statusCode).toBe(403);
      expect(res.jsonBody).toEqual({
        jsonrpc: "2.0",
        error: {
          code: -32000,
          message: "Session belongs to a different API key",
        },
        id: null,
      });
    });

    it("expires stale sessions before routing to the transport", async () => {
      const initializeReq = createMockRequest({
        method: "POST",
        body: { jsonrpc: "2.0", method: "initialize", id: 1 },
      });
      const initializeRes = createMockResponse();

      await handler(initializeReq, initializeRes as unknown as NextApiResponse);

      jest.setSystemTime(Date.now() + 30 * 60 * 1000 + 1);

      const sessionReq = createMockRequest({
        method: "GET",
        headers: {
          host: "localhost:5000",
          "mcp-session-id": "session-1",
        },
      });
      const sessionRes = createMockResponse();

      await handler(sessionReq, sessionRes as unknown as NextApiResponse);

      expect(sessionRes.statusCode).toBe(404);
      expect(sessionRes.jsonBody).toEqual({
        jsonrpc: "2.0",
        error: { code: -32000, message: "Session expired" },
        id: null,
      });
      expect(transportInstances[0]?.close).toHaveBeenCalledTimes(1);
      expect(transportInstances[0]?.handleRequest).not.toHaveBeenCalledWith(
        sessionReq,
        sessionRes
      );
    });

    it("removes a session after DELETE handles the request", async () => {
      const initializeReq = createMockRequest({
        method: "POST",
        body: { jsonrpc: "2.0", method: "initialize", id: 1 },
      });
      const initializeRes = createMockResponse();

      await handler(initializeReq, initializeRes as unknown as NextApiResponse);

      const deleteReq = createMockRequest({
        method: "DELETE",
        headers: {
          host: "localhost:5000",
          "mcp-session-id": "session-1",
        },
      });
      const deleteRes = createMockResponse();

      await handler(deleteReq, deleteRes as unknown as NextApiResponse);

      expect(deleteRes.statusCode).toBe(200);
      expect(transportInstances[0]?.handleRequest).toHaveBeenCalledWith(
        deleteReq,
        deleteRes
      );

      const secondDeleteReq = createMockRequest({
        method: "DELETE",
        headers: {
          host: "localhost:5000",
          "mcp-session-id": "session-1",
        },
      });
      const secondDeleteRes = createMockResponse();

      await handler(
        secondDeleteReq,
        secondDeleteRes as unknown as NextApiResponse
      );

      expect(secondDeleteRes.statusCode).toBe(404);
      expect(secondDeleteRes.jsonBody).toEqual({
        jsonrpc: "2.0",
        error: { code: -32000, message: "Session not found" },
        id: null,
      });
    });

    it("returns 400 'Bad Request: No valid session ID provided' only when mcp-session-id is present, unrecognized, AND the body is not an initialize call", async () => {
      const req = createMockRequest({
        method: "POST",
        headers: {
          host: "localhost:5000",
          "mcp-session-id": "unknown-session",
        },
        body: { jsonrpc: "2.0", method: "tools/call", id: 1 },
      });
      const res = createMockResponse();

      await handler(req, res as unknown as NextApiResponse);

      expect(res.statusCode).toBe(400);
      expect(res.jsonBody).toEqual({
        jsonrpc: "2.0",
        error: {
          code: -32000,
          message: "Bad Request: No valid session ID provided",
        },
        id: null,
      });
      expect(StreamableHTTPServerTransportMock).not.toHaveBeenCalled();
    });

    it.each([undefined, "unknown-session"])(
      "returns 400 'Bad Request: Missing or invalid session ID for SSE stream' for GET with session id %p",
      async (sessionId) => {
        const headers: Record<string, string> = { host: "localhost:5000" };
        if (sessionId) headers["mcp-session-id"] = sessionId;

        const req = createMockRequest({ method: "GET", headers });
        const res = createMockResponse();

        await handler(req, res as unknown as NextApiResponse);

        expect(res.statusCode).toBe(400);
        expect(res.jsonBody).toEqual({
          jsonrpc: "2.0",
          error: {
            code: -32000,
            message:
              "Bad Request: Missing or invalid session ID for SSE stream",
          },
          id: null,
        });
      }
    );

    it.each([undefined, "unknown-session"])(
      "returns 404 'Session not found' for DELETE with session id %p",
      async (sessionId) => {
        const headers: Record<string, string> = { host: "localhost:5000" };
        if (sessionId) headers["mcp-session-id"] = sessionId;

        const req = createMockRequest({ method: "DELETE", headers });
        const res = createMockResponse();

        await handler(req, res as unknown as NextApiResponse);

        expect(res.statusCode).toBe(404);
        expect(res.jsonBody).toEqual({
          jsonrpc: "2.0",
          error: { code: -32000, message: "Session not found" },
          id: null,
        });
      }
    );

    it("registers write tools only when the api key has full_access permissions", async () => {
      const req = createMockRequest({
        method: "POST",
        body: { jsonrpc: "2.0", method: "initialize", id: 1 },
      });
      const res = createMockResponse();

      await handler(req, res as unknown as NextApiResponse);

      expect(registerWriteToolsMock).not.toHaveBeenCalled();
    });

    it("registers write tools when the api key has full_access permissions", async () => {
      validateApiKeyMock.mockResolvedValueOnce(
        makeApiKey({ permissions: "full_access" })
      );

      const req = createMockRequest({
        method: "POST",
        body: { jsonrpc: "2.0", method: "initialize", id: 1 },
      });
      const res = createMockResponse();

      await handler(req, res as unknown as NextApiResponse);

      expect(registerWriteToolsMock).toHaveBeenCalledWith(
        fakeServer,
        expect.objectContaining({ permissions: "full_access" })
      );
    });
  });

  describe("response instrumentation", () => {
    it("sets X-Response-Time-Start immediately after the per-key rate limit passes, before any method-specific branching", async () => {
      const req = createMockRequest({ method: "GET" });
      const res = createMockResponse();

      await handler(req, res as unknown as NextApiResponse);

      expect(res.headers["X-Response-Time-Start"]).toMatch(/^\d+$/);
    });

    it("sets X-Response-Time and calls recordRequest with (durationMs, success, req.body?.method) once the response completes", async () => {
      const req = createMockRequest({
        method: "POST",
        body: { jsonrpc: "2.0", method: "initialize", id: 1 },
      });
      const res = createMockResponse();

      await handler(req, res as unknown as NextApiResponse);

      expect(res.headers["X-Response-Time"]).toMatch(/^\d+ms$/);
      expect(recordRequestMock).toHaveBeenCalledWith(
        expect.any(Number),
        true,
        "initialize"
      );
    });

    it("calls recordRequest with success=false for a >=400 status", async () => {
      const req = createMockRequest({
        method: "GET",
        headers: {
          host: "localhost:5000",
          "mcp-session-id": "unknown-session",
        },
      });
      const res = createMockResponse();

      await handler(req, res as unknown as NextApiResponse);

      expect(res.statusCode).toBe(400);
      expect(recordRequestMock).toHaveBeenCalledWith(
        expect.any(Number),
        false,
        undefined
      );
    });
  });
});

describe("session lifecycle", () => {
  describe("session reuse", () => {
    it("reuses the same transport instance for a second POST with the same mcp-session-id, without constructing a new transport or calling createMcpServer again", async () => {
      await initializeSession();

      expect(StreamableHTTPServerTransportMock).toHaveBeenCalledTimes(1);
      expect(createMcpServerMock).toHaveBeenCalledTimes(1);

      const secondReq = createMockRequest({
        method: "POST",
        headers: { host: "localhost:5000", "mcp-session-id": "session-1" },
        body: { jsonrpc: "2.0", method: "tools/call", id: 2 },
      });
      const secondRes = createMockResponse();
      await handler(secondReq, secondRes as unknown as NextApiResponse);

      expect(secondRes.statusCode).toBe(200);
      expect(transportInstances).toHaveLength(1);
      expect(transportInstances[0]?.handleRequest).toHaveBeenLastCalledWith(
        secondReq,
        secondRes,
        secondReq.body
      );
      expect(StreamableHTTPServerTransportMock).toHaveBeenCalledTimes(1);
      expect(createMcpServerMock).toHaveBeenCalledTimes(1);
    });

    it("updates lastActivityAt on reuse: touching a session twice, 29 minutes apart each time, never evicts it even though the total time since creation exceeds SESSION_TTL_MS (30 min)", async () => {
      await initializeSession();

      jest.setSystemTime(Date.now() + 29 * 60 * 1000);

      const firstReuseReq = createMockRequest({
        method: "GET",
        headers: { host: "localhost:5000", "mcp-session-id": "session-1" },
      });
      const firstReuseRes = createMockResponse();
      await handler(firstReuseReq, firstReuseRes as unknown as NextApiResponse);
      expect(firstReuseRes.statusCode).toBe(200);

      // Total elapsed since creation is now ~58 minutes, past SESSION_TTL_MS.
      // This only survives if the first reuse above bumped lastActivityAt.
      jest.setSystemTime(Date.now() + 29 * 60 * 1000);

      const secondReuseReq = createMockRequest({
        method: "GET",
        headers: { host: "localhost:5000", "mcp-session-id": "session-1" },
      });
      const secondReuseRes = createMockResponse();
      await handler(
        secondReuseReq,
        secondReuseRes as unknown as NextApiResponse
      );

      expect(secondReuseRes.statusCode).toBe(200);
      expect(transportInstances[0]?.close).not.toHaveBeenCalled();
    });
  });

  describe("expiry", () => {
    it("evicts a session whose lastActivityAt is more than SESSION_TTL_MS in the past on POST, closing its transport and returning 404 'Session expired'", async () => {
      await initializeSession();

      jest.setSystemTime(Date.now() + 30 * 60 * 1000 + 1);

      const staleReq = createMockRequest({
        method: "POST",
        headers: { host: "localhost:5000", "mcp-session-id": "session-1" },
        body: { jsonrpc: "2.0", method: "tools/call", id: 2 },
      });
      const staleRes = createMockResponse();
      await handler(staleReq, staleRes as unknown as NextApiResponse);

      expect(staleRes.statusCode).toBe(404);
      expect(staleRes.jsonBody).toEqual({
        jsonrpc: "2.0",
        error: { code: -32000, message: "Session expired" },
        id: null,
      });
      expect(transportInstances[0]?.close).toHaveBeenCalledTimes(1);
      expect(transportInstances[0]?.handleRequest).not.toHaveBeenCalledWith(
        staleReq,
        staleRes,
        staleReq.body
      );
    });

    it("evicts and returns 404 'Session expired' for DELETE", async () => {
      await initializeSession();

      jest.setSystemTime(Date.now() + 30 * 60 * 1000 + 1);

      const staleReq = createMockRequest({
        method: "DELETE",
        headers: { host: "localhost:5000", "mcp-session-id": "session-1" },
      });
      const staleRes = createMockResponse();
      await handler(staleReq, staleRes as unknown as NextApiResponse);

      expect(staleRes.statusCode).toBe(404);
      expect(staleRes.jsonBody).toEqual({
        jsonrpc: "2.0",
        error: { code: -32000, message: "Session expired" },
        id: null,
      });
      expect(transportInstances[0]?.close).toHaveBeenCalledTimes(1);
      expect(transportInstances[0]?.handleRequest).not.toHaveBeenCalledWith(
        staleReq,
        staleRes
      );
    });

    it("removes the session from the map on eviction: a later GET with the same id gets the unrecognized-session 400, not another 'Session expired' 404", async () => {
      await initializeSession();

      jest.setSystemTime(Date.now() + 30 * 60 * 1000 + 1);

      const firstReq = createMockRequest({
        method: "GET",
        headers: { host: "localhost:5000", "mcp-session-id": "session-1" },
      });
      const firstRes = createMockResponse();
      await handler(firstReq, firstRes as unknown as NextApiResponse);
      expect(firstRes.statusCode).toBe(404);

      const secondReq = createMockRequest({
        method: "GET",
        headers: { host: "localhost:5000", "mcp-session-id": "session-1" },
      });
      const secondRes = createMockResponse();
      await handler(secondReq, secondRes as unknown as NextApiResponse);

      expect(secondRes.statusCode).toBe(400);
      expect(secondRes.jsonBody).toEqual({
        jsonrpc: "2.0",
        error: {
          code: -32000,
          message: "Bad Request: Missing or invalid session ID for SSE stream",
        },
        id: null,
      });
      // Only the first (evicting) GET should have triggered a close() call —
      // if the map entry weren't actually removed, the second GET would hit
      // the eviction branch again and close() a second time.
      expect(transportInstances[0]?.close).toHaveBeenCalledTimes(1);
    });
  });
});

describe("new session creation", () => {
  it("passes a sessionIdGenerator function backed by crypto.randomUUID, and an onsessioninitialized callback, to the transport constructor", async () => {
    const req = createMockRequest({
      method: "POST",
      body: { jsonrpc: "2.0", method: "initialize", id: 1 },
    });
    const res = createMockResponse();
    await handler(req, res as unknown as NextApiResponse);

    const options = StreamableHTTPServerTransportMock.mock.calls[0]?.[0] as {
      sessionIdGenerator: () => string;
      onsessioninitialized: (sid: string) => void;
    };
    expect(typeof options.sessionIdGenerator).toBe("function");
    expect(typeof options.onsessioninitialized).toBe("function");

    const uuidPattern =
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    const first = options.sessionIdGenerator();
    const second = options.sessionIdGenerator();
    expect(first).toMatch(uuidPattern);
    expect(second).toMatch(uuidPattern);
    expect(first).not.toBe(second);
  });

  it("constructs createMcpServer with exactly {apiKeyId: apiKey.id, pubkey: apiKey.pubkey}", async () => {
    await initializeSession();

    expect(createMcpServerMock).toHaveBeenCalledWith({
      apiKeyId: 1,
      pubkey: BUYER_PUBKEY,
    });
  });

  it("registers the seven purchase-flow tools, by name, before calling server.connect", async () => {
    await initializeSession();

    const toolNames = fakeServer.tool.mock.calls.map((call) => call[0]);
    expect(toolNames).toEqual([
      "create_order",
      "get_order_status",
      "list_orders",
      "verify_payment",
      "get_payment_methods",
      "get_notifications",
      "list_seller_orders",
    ]);

    const lastToolCallOrder = Math.max(
      ...fakeServer.tool.mock.invocationCallOrder
    );
    const connectCallOrder = fakeServer.connect.mock.invocationCallOrder[0]!;
    expect(lastToolCallOrder).toBeLessThan(connectCallOrder);
  });

  it("does not register write tools alongside purchase tools for a read_write (non full_access) key", async () => {
    await initializeSession();

    expect(registerWriteToolsMock).not.toHaveBeenCalled();
    expect(fakeServer.tool.mock.calls).toHaveLength(7);
  });

  it("calls server.connect(transport) before transport.handleRequest(req, res, req.body)", async () => {
    const req = createMockRequest({
      method: "POST",
      body: { jsonrpc: "2.0", method: "initialize", id: 1 },
    });
    const res = createMockResponse();
    await handler(req, res as unknown as NextApiResponse);

    const transport = transportInstances[0]!;
    expect(fakeServer.connect).toHaveBeenCalledWith(transport);

    const connectCallOrder = fakeServer.connect.mock.invocationCallOrder[0]!;
    const handleRequestCallOrder =
      transport.handleRequest.mock.invocationCallOrder[0]!;
    expect(connectCallOrder).toBeLessThan(handleRequestCallOrder);
    expect(transport.handleRequest).toHaveBeenCalledWith(req, res, req.body);
  });

  it("onsessioninitialized inserts the session with lastActivityAt set to the creation time: a GET exactly SESSION_TTL_MS later (not SESSION_TTL_MS + 1) is still within the strictly-greater-than eviction threshold and is not evicted", async () => {
    await initializeSession();

    jest.setSystemTime(Date.now() + 30 * 60 * 1000);

    const req = createMockRequest({
      method: "GET",
      headers: { host: "localhost:5000", "mcp-session-id": "session-1" },
    });
    const res = createMockResponse();
    await handler(req, res as unknown as NextApiResponse);

    expect(res.statusCode).toBe(200);
    expect(transportInstances[0]?.close).not.toHaveBeenCalled();
  });
});

const SWEEP_INTERVAL_MS = 5 * 60 * 1000;
const SESSION_TTL_MS = 30 * 60 * 1000;

describe("sweep interval", () => {
  it("does not evict a session younger than SESSION_TTL_MS when the sweep fires", async () => {
    await initializeSession();

    jest.advanceTimersByTime(SWEEP_INTERVAL_MS);

    expect(transportInstances[0]?.close).not.toHaveBeenCalled();

    const req = createMockRequest({
      method: "GET",
      headers: { host: "localhost:5000", "mcp-session-id": "session-1" },
    });
    const res = createMockResponse();
    await handler(req, res as unknown as NextApiResponse);

    expect(res.statusCode).toBe(200);
  });

  it("closes the transport and removes a session older than SESSION_TTL_MS when the sweep fires, independent of any request", async () => {
    await initializeSession();

    jest.advanceTimersByTime(SESSION_TTL_MS + SWEEP_INTERVAL_MS);

    expect(transportInstances[0]?.close).toHaveBeenCalledTimes(1);

    const req = createMockRequest({
      method: "GET",
      headers: { host: "localhost:5000", "mcp-session-id": "session-1" },
    });
    const res = createMockResponse();
    await handler(req, res as unknown as NextApiResponse);

    expect(res.statusCode).toBe(400);
    expect(res.jsonBody).toEqual({
      jsonrpc: "2.0",
      error: {
        code: -32000,
        message: "Bad Request: Missing or invalid session ID for SSE stream",
      },
      id: null,
    });
  });

  it("continues sweeping on every tick: two separate advances evict two different sessions independently", async () => {
    await initializeSession(); // session-1, created at t=0

    jest.advanceTimersByTime(SESSION_TTL_MS + SWEEP_INTERVAL_MS); // t=35min
    expect(transportInstances[0]?.close).toHaveBeenCalledTimes(1);

    await initializeSession(); // session-2, created "now" (t=35min)
    expect(transportInstances[1]?.close).not.toHaveBeenCalled();

    jest.advanceTimersByTime(SESSION_TTL_MS + SWEEP_INTERVAL_MS); // t=70min

    // session-2 evicted by a later, independent tick of the same interval.
    expect(transportInstances[1]?.close).toHaveBeenCalledTimes(1);
    // session-1 was already removed from the map on the first tick, so the
    // later ticks must not touch it again.
    expect(transportInstances[0]?.close).toHaveBeenCalledTimes(1);
  });

  it("swallows a transport.close() throw during sweep without crashing the interval, and keeps sweeping on later ticks", async () => {
    await initializeSession(); // session-1
    transportInstances[0]!.close.mockImplementation(() => {
      throw new Error("boom");
    });

    expect(() => {
      jest.advanceTimersByTime(SESSION_TTL_MS + SWEEP_INTERVAL_MS);
    }).not.toThrow();

    expect(transportInstances[0]?.close).toHaveBeenCalledTimes(1);

    const staleReq = createMockRequest({
      method: "GET",
      headers: { host: "localhost:5000", "mcp-session-id": "session-1" },
    });
    const staleRes = createMockResponse();
    await handler(staleReq, staleRes as unknown as NextApiResponse);
    expect(staleRes.statusCode).toBe(400);

    // The interval itself must still be alive for later ticks.
    await initializeSession(); // session-2, created "now"
    jest.advanceTimersByTime(SESSION_TTL_MS + SWEEP_INTERVAL_MS);
    expect(transportInstances[1]?.close).toHaveBeenCalledTimes(1);
  });
});

type ToolResult = {
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
};
type ToolCallbackFn = (
  args: Record<string, unknown>,
  extra?: unknown
) => Promise<ToolResult>;

async function getToolCallback(name: string): Promise<ToolCallbackFn> {
  await initializeSession();
  const call = fakeServer.tool.mock.calls.find((c) => c[0] === name);
  if (!call) throw new Error(`tool "${name}" was not registered`);
  return call[3] as ToolCallbackFn;
}

function parseResultJson<T = Record<string, unknown>>(result: ToolResult): T {
  const text = result.content[0]?.text;
  if (typeof text !== "string") throw new Error("tool result had no text");
  return JSON.parse(text) as T;
}

function makeOrder(
  overrides: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    id: 1,
    order_id: "order-1",
    api_key_id: 1,
    buyer_pubkey: BUYER_PUBKEY,
    seller_pubkey: "c".repeat(64),
    product_id: "prod-1",
    product_title: "Widget",
    quantity: 1,
    amount_total: 10,
    currency: "USD",
    shipping_address: null,
    payment_ref: null,
    payment_status: "pending",
    order_status: "pending",
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    ...overrides,
  };
}

describe("registerPurchaseTools: in-process order tools", () => {
  let consoleErrorSpy: jest.SpiedFunction<typeof console.error>;

  function apiResult(body: unknown) {
    return {
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: async () => body,
    };
  }

  beforeEach(() => {
    invokeMcpCreateOrderMock.mockReset();
    invokeMcpVerifyPaymentMock.mockReset();
    consoleErrorSpy = jest.spyOn(console, "error").mockImplementation(() => {
      /* audit log noise, expected */
    });
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
  });

  describe("create_order", () => {
    it("returns permissionError without calling the order API when apiKey.permissions is 'read'", async () => {
      validateApiKeyMock.mockResolvedValueOnce(
        makeApiKey({ permissions: "read" })
      );
      const createOrder = await getToolCallback("create_order");

      const result = await createOrder({ productId: "prod-1" });

      expect(invokeMcpCreateOrderMock).not.toHaveBeenCalled();
      expect(result.isError).toBe(true);
      expect(parseResultJson(result)).toEqual({
        error:
          "Insufficient permissions. This action requires a read_write API key.",
      });
    });

    it("POSTs to /api/mcp/create-order with the caller's bearer token and defaults quantity to 1 / paymentMethod to 'lightning'", async () => {
      invokeMcpCreateOrderMock.mockResolvedValueOnce(
        apiResult({ success: true, orderId: "order-1" })
      );
      const createOrder = await getToolCallback("create_order");

      await createOrder({ productId: "prod-1" });

      expect(invokeMcpCreateOrderMock).toHaveBeenCalledTimes(1);
      const [init] = invokeMcpCreateOrderMock.mock.calls[0] as [
        {
          method: string;
          headers: Record<string, string>;
          body: Record<string, unknown>;
        },
      ];
      expect(init.method).toBe("POST");
      expect(init.headers.Authorization).toBe("Bearer test-token");
      expect(init.body).toMatchObject({
        productId: "prod-1",
        quantity: 1,
        paymentMethod: "lightning",
      });
    });

    it("attaches _meta.responseTimeMs and dataSource:'live' to the proxied response", async () => {
      invokeMcpCreateOrderMock.mockResolvedValueOnce(
        apiResult({ success: true, orderId: "order-1" })
      );
      const createOrder = await getToolCallback("create_order");

      const result = await createOrder({ productId: "prod-1" });
      const parsed = parseResultJson<{
        _meta: { dataSource: string; responseTimeMs: number };
      }>(result);

      expect(parsed._meta.dataSource).toBe("live");
      expect(typeof parsed._meta.responseTimeMs).toBe("number");
    });

    it("sets isError based on '!data.success && !data.status' (a 402 payment_required response with status but no success is NOT an error)", async () => {
      invokeMcpCreateOrderMock.mockResolvedValueOnce(
        apiResult({ status: "payment_required" })
      );
      const createOrder = await getToolCallback("create_order");

      const result = await createOrder({ productId: "prod-1" });

      expect(result.isError).toBe(false);
    });

    it("sets isError = true when the proxied response has neither success nor status", async () => {
      invokeMcpCreateOrderMock.mockResolvedValueOnce(apiResult({}));
      const createOrder = await getToolCallback("create_order");

      const result = await createOrder({ productId: "prod-1" });

      expect(result.isError).toBe(true);
    });

    it("returns an error-shaped result when the in-process call throws, not an unhandled rejection", async () => {
      invokeMcpCreateOrderMock.mockRejectedValueOnce(new Error("network down"));
      const createOrder = await getToolCallback("create_order");

      const result = await createOrder({ productId: "prod-1" });

      expect(result.isError).toBe(true);
      const parsed = parseResultJson<{ error: string; details: string }>(
        result
      );
      expect(parsed.error).toBe("Failed to create order");
      expect(parsed.details).toBe("network down");
    });

    it("sets details to 'Unknown error' when the thrown value is not an Error instance", async () => {
      invokeMcpCreateOrderMock.mockRejectedValueOnce("boom");
      const createOrder = await getToolCallback("create_order");

      const result = await createOrder({ productId: "prod-1" });

      expect(parseResultJson<{ details: string }>(result).details).toBe(
        "Unknown error"
      );
    });
  });

  describe("get_order_status", () => {
    it("returns permissionError without calling the order API when apiKey.permissions is 'read'", async () => {
      validateApiKeyMock.mockResolvedValueOnce(
        makeApiKey({ permissions: "read" })
      );
      const getOrderStatus = await getToolCallback("get_order_status");

      const result = await getOrderStatus({ orderId: "order-1" });

      expect(invokeMcpCreateOrderMock).not.toHaveBeenCalled();
      expect(result.isError).toBe(true);
    });

    it("GETs /api/mcp/create-order?orderId=... with the bearer token, with isError = !data.success", async () => {
      invokeMcpCreateOrderMock.mockResolvedValueOnce(
        apiResult({ success: true, order: { id: "order-1" } })
      );
      const getOrderStatus = await getToolCallback("get_order_status");

      const result = await getOrderStatus({ orderId: "order-1" });

      expect(invokeMcpCreateOrderMock).toHaveBeenCalledWith(
        expect.objectContaining({
          method: "GET",
          path: "/api/mcp/create-order?orderId=order-1",
          headers: { Authorization: "Bearer test-token" },
        })
      );
      expect(result.isError).toBe(false);
    });

    it("sets isError = true when data.success is falsy", async () => {
      invokeMcpCreateOrderMock.mockResolvedValueOnce(
        apiResult({ success: false, error: "Order not found" })
      );
      const getOrderStatus = await getToolCallback("get_order_status");

      const result = await getOrderStatus({ orderId: "order-1" });

      expect(result.isError).toBe(true);
    });

    it("returns an error-shaped result when the in-process call throws, not an unhandled rejection", async () => {
      invokeMcpCreateOrderMock.mockRejectedValueOnce(new Error("network down"));
      const getOrderStatus = await getToolCallback("get_order_status");

      const result = await getOrderStatus({ orderId: "order-1" });

      expect(result.isError).toBe(true);
      const parsed = parseResultJson<{ error: string; details: string }>(
        result
      );
      expect(parsed.error).toBe("Failed to get order status");
      expect(parsed.details).toBe("network down");
    });

    it("sets details to 'Unknown error' when the thrown value is not an Error instance", async () => {
      invokeMcpCreateOrderMock.mockRejectedValueOnce("boom");
      const getOrderStatus = await getToolCallback("get_order_status");

      const result = await getOrderStatus({ orderId: "order-1" });

      expect(parseResultJson<{ details: string }>(result).details).toBe(
        "Unknown error"
      );
    });
  });

  describe("list_orders", () => {
    it("returns permissionError without calling the order API when apiKey.permissions is 'read'", async () => {
      validateApiKeyMock.mockResolvedValueOnce(
        makeApiKey({ permissions: "read" })
      );
      const listOrders = await getToolCallback("list_orders");

      const result = await listOrders({});

      expect(invokeMcpCreateOrderMock).not.toHaveBeenCalled();
      expect(result.isError).toBe(true);
    });

    it("defaults limit/offset to 50/0 and reports _meta.resultCount from data.orders?.length", async () => {
      invokeMcpCreateOrderMock.mockResolvedValueOnce(
        apiResult({ success: true, orders: [{}, {}, {}] })
      );
      const listOrders = await getToolCallback("list_orders");

      const result = await listOrders({});

      expect(invokeMcpCreateOrderMock).toHaveBeenCalledWith(
        expect.objectContaining({
          method: "GET",
          path: "/api/mcp/create-order?limit=50&offset=0",
          headers: { Authorization: "Bearer test-token" },
        })
      );
      const parsed = parseResultJson<{ _meta: { resultCount: number } }>(
        result
      );
      expect(parsed._meta.resultCount).toBe(3);
    });

    it("uses the supplied limit/offset instead of the defaults when provided", async () => {
      invokeMcpCreateOrderMock.mockResolvedValueOnce(
        apiResult({ success: true, orders: [] })
      );
      const listOrders = await getToolCallback("list_orders");

      await listOrders({ limit: 5, offset: 10 });

      expect(invokeMcpCreateOrderMock).toHaveBeenCalledWith(
        expect.objectContaining({
          method: "GET",
          path: "/api/mcp/create-order?limit=5&offset=10",
          headers: { Authorization: "Bearer test-token" },
        })
      );
    });

    it("returns an error-shaped result when the in-process call throws, not an unhandled rejection", async () => {
      invokeMcpCreateOrderMock.mockRejectedValueOnce(new Error("network down"));
      const listOrders = await getToolCallback("list_orders");

      const result = await listOrders({});

      expect(result.isError).toBe(true);
      const parsed = parseResultJson<{ error: string; details: string }>(
        result
      );
      expect(parsed.error).toBe("Failed to list orders");
      expect(parsed.details).toBe("network down");
    });

    it("sets details to 'Unknown error' when the thrown value is not an Error instance", async () => {
      invokeMcpCreateOrderMock.mockRejectedValueOnce("boom");
      const listOrders = await getToolCallback("list_orders");

      const result = await listOrders({});

      expect(parseResultJson<{ details: string }>(result).details).toBe(
        "Unknown error"
      );
    });
  });

  describe("verify_payment", () => {
    it("returns permissionError without calling the order API when apiKey.permissions is 'read'", async () => {
      validateApiKeyMock.mockResolvedValueOnce(
        makeApiKey({ permissions: "read" })
      );
      const verifyPayment = await getToolCallback("verify_payment");

      const result = await verifyPayment({ orderId: "order-1" });

      expect(invokeMcpVerifyPaymentMock).not.toHaveBeenCalled();
      expect(result.isError).toBe(true);
    });

    it("POSTs to /api/mcp/verify-payment with { orderId }, with isError = !data.success", async () => {
      invokeMcpVerifyPaymentMock.mockResolvedValueOnce(
        apiResult({ success: true })
      );
      const verifyPayment = await getToolCallback("verify_payment");

      const result = await verifyPayment({ orderId: "order-1" });

      expect(invokeMcpVerifyPaymentMock).toHaveBeenCalledTimes(1);
      const [init] = invokeMcpVerifyPaymentMock.mock.calls[0] as [
        { method: string; body: { orderId: string } },
      ];
      expect(init.method).toBe("POST");
      expect(init.body).toEqual({ orderId: "order-1" });
      expect(result.isError).toBe(false);
    });

    it("sets isError = true when data.success is falsy", async () => {
      invokeMcpVerifyPaymentMock.mockResolvedValueOnce(
        apiResult({ success: false })
      );
      const verifyPayment = await getToolCallback("verify_payment");

      const result = await verifyPayment({ orderId: "order-1" });

      expect(result.isError).toBe(true);
    });

    it("returns an error-shaped result when the in-process call throws, not an unhandled rejection", async () => {
      invokeMcpVerifyPaymentMock.mockRejectedValueOnce(
        new Error("network down")
      );
      const verifyPayment = await getToolCallback("verify_payment");

      const result = await verifyPayment({ orderId: "order-1" });

      expect(result.isError).toBe(true);
      const parsed = parseResultJson<{ error: string; details: string }>(
        result
      );
      expect(parsed.error).toBe("Failed to verify payment");
      expect(parsed.details).toBe("network down");
    });

    it("sets details to 'Unknown error' when the thrown value is not an Error instance", async () => {
      invokeMcpVerifyPaymentMock.mockRejectedValueOnce("boom");
      const verifyPayment = await getToolCallback("verify_payment");

      const result = await verifyPayment({ orderId: "order-1" });

      expect(parseResultJson<{ details: string }>(result).details).toBe(
        "Unknown error"
      );
    });
  });
});

describe("registerPurchaseTools: direct-DB tools", () => {
  let consoleErrorSpy: jest.SpiedFunction<typeof console.error>;

  beforeEach(() => {
    consoleErrorSpy = jest.spyOn(console, "error").mockImplementation(() => {
      /* audit log noise, expected */
    });
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
  });

  describe("get_payment_methods", () => {
    type ProfileRow = { pubkey: string; kind: number; content: string };

    // Behaves like fetchAllProfilesFromDb: a scope selects one kind for the
    // given pubkeys, no scope returns every row. Pass rows newest first.
    function mockProfileRows(rows: ProfileRow[]) {
      fetchAllProfilesFromDbMock.mockImplementation(
        async (scope?: { kind: number; pubkeys: string[] }) =>
          scope
            ? rows.filter(
                (row) =>
                  row.kind === scope.kind && scope.pubkeys.includes(row.pubkey)
              )
            : rows
      );
    }

    const userRow = (content: object): ProfileRow => ({
      pubkey: "seller-x",
      kind: 0,
      content: JSON.stringify(content),
    });
    const shopRow = (content: object): ProfileRow => ({
      pubkey: "seller-x",
      kind: 30019,
      content: JSON.stringify(content),
    });

    it("has no permission gate (unlike the other six tools): a 'read'-only key still gets a result", async () => {
      validateApiKeyMock.mockResolvedValueOnce(
        makeApiKey({ permissions: "read" })
      );
      fetchAllProfilesFromDbMock.mockResolvedValueOnce([
        { pubkey: "seller-x", kind: 0, content: JSON.stringify({}) },
      ]);
      const getPaymentMethods = await getToolCallback("get_payment_methods");

      const result = await getPaymentMethods({ sellerPubkey: "seller-x" });

      expect(result.isError).toBeFalsy();
    });

    it("returns 'Seller not found' when no profile (kind 0 or 30019) matches sellerPubkey", async () => {
      fetchAllProfilesFromDbMock.mockResolvedValueOnce([
        { pubkey: "someone-else", kind: 0, content: "{}" },
      ]);
      const getPaymentMethods = await getToolCallback("get_payment_methods");

      const result = await getPaymentMethods({ sellerPubkey: "seller-x" });

      expect(result.isError).toBe(true);
      expect(parseResultJson<{ error: string }>(result).error).toBe(
        "Seller not found"
      );
    });

    it("matches a kind:30019 profile just as well as kind:0", async () => {
      mockProfileRows([shopRow({})]);
      const getPaymentMethods = await getToolCallback("get_payment_methods");

      const result = await getPaymentMethods({ sellerPubkey: "seller-x" });

      expect(result.isError).toBeFalsy();
    });

    it("always includes lightning and cashu as available, surfacing lud16 from profile content when present", async () => {
      fetchAllProfilesFromDbMock.mockResolvedValueOnce([
        {
          pubkey: "seller-x",
          kind: 0,
          content: JSON.stringify({
            name: "Alice's Shop",
            lud16: "alice@getalby.com",
          }),
        },
      ]);
      const getPaymentMethods = await getToolCallback("get_payment_methods");

      const result = await getPaymentMethods({ sellerPubkey: "seller-x" });
      const parsed = parseResultJson<{
        sellerName: string;
        paymentMethods: Array<{
          method: string;
          available: boolean;
          lud16?: string | null;
        }>;
      }>(result);

      expect(parsed.sellerName).toBe("Alice's Shop");
      expect(parsed.paymentMethods).toEqual([
        expect.objectContaining({
          method: "lightning",
          available: true,
          lud16: "alice@getalby.com",
        }),
        expect.objectContaining({ method: "cashu", available: true }),
      ]);
    });

    it("returns discounts: null when paymentMethodDiscounts.bitcoin is falsy, else {bitcoin: <value>}", async () => {
      fetchAllProfilesFromDbMock.mockResolvedValueOnce([
        { pubkey: "seller-x", kind: 0, content: "{}" },
      ]);
      const getPaymentMethods = await getToolCallback("get_payment_methods");

      const noDiscount = await getPaymentMethods({ sellerPubkey: "seller-x" });
      expect(
        parseResultJson<{ discounts: unknown }>(noDiscount).discounts
      ).toBeNull();

      mockProfileRows([shopRow({ paymentMethodDiscounts: { bitcoin: 10 } })]);
      const withDiscount = await getPaymentMethods({
        sellerPubkey: "seller-x",
      });
      expect(
        parseResultJson<{ discounts: unknown }>(withDiscount).discounts
      ).toEqual({ bitcoin: 10 });
    });

    const user = userRow({ name: "Alice", lud16: "alice@getalby.com" });
    const shop = shopRow({
      name: "Alice's Shop",
      paymentMethodDiscounts: { bitcoin: 10 },
    });

    it.each([
      ["shop profile", [shop, user]],
      ["user profile", [user, shop]],
    ])(
      "reads lud16 and discounts from their own events when the %s is newer",
      async (_newer, rows) => {
        mockProfileRows(rows);
        const getPaymentMethods = await getToolCallback("get_payment_methods");

        const result = await getPaymentMethods({ sellerPubkey: "seller-x" });
        const parsed = parseResultJson<{
          sellerName: string;
          paymentMethods: Array<{ method: string; lud16?: string | null }>;
          discounts: unknown;
        }>(result);

        expect(parsed.paymentMethods[0]).toEqual(
          expect.objectContaining({
            method: "lightning",
            lud16: "alice@getalby.com",
          })
        );
        expect(parsed.discounts).toEqual({ bitcoin: 10 });
        expect(parsed.sellerName).toBe("Alice");
      }
    );

    it("uses the shop name when the user profile has no name", async () => {
      mockProfileRows([
        userRow({ lud16: "alice@getalby.com" }),
        shopRow({ name: "Alice's Shop" }),
      ]);
      const getPaymentMethods = await getToolCallback("get_payment_methods");

      const result = await getPaymentMethods({ sellerPubkey: "seller-x" });

      expect(
        parseResultJson<{ sellerName: string | null }>(result).sellerName
      ).toBe("Alice's Shop");
    });

    it("catches a profile.content JSON.parse failure and treats it as {} rather than throwing", async () => {
      fetchAllProfilesFromDbMock.mockResolvedValueOnce([
        { pubkey: "seller-x", kind: 0, content: "not-json{" },
      ]);
      const getPaymentMethods = await getToolCallback("get_payment_methods");

      const result = await getPaymentMethods({ sellerPubkey: "seller-x" });

      expect(result.isError).toBeFalsy();
      expect(
        parseResultJson<{ sellerName: string | null }>(result).sellerName
      ).toBeNull();
    });

    it("returns an error-shaped result when fetchAllProfilesFromDb throws, not an unhandled rejection", async () => {
      fetchAllProfilesFromDbMock.mockRejectedValueOnce(new Error("db down"));
      const getPaymentMethods = await getToolCallback("get_payment_methods");

      const result = await getPaymentMethods({ sellerPubkey: "seller-x" });

      expect(result.isError).toBe(true);
      const parsed = parseResultJson<{ error: string; details: string }>(
        result
      );
      expect(parsed.error).toBe("Failed to get payment methods");
      expect(parsed.details).toBe("db down");
    });

    it("sets details to 'Unknown error' when the thrown value is not an Error instance", async () => {
      fetchAllProfilesFromDbMock.mockRejectedValueOnce("boom");
      const getPaymentMethods = await getToolCallback("get_payment_methods");

      const result = await getPaymentMethods({ sellerPubkey: "seller-x" });

      expect(parseResultJson<{ details: string }>(result).details).toBe(
        "Unknown error"
      );
    });
  });

  describe("get_notifications", () => {
    it("returns permissionError without touching the DB for a read-only key", async () => {
      validateApiKeyMock.mockResolvedValueOnce(
        makeApiKey({ permissions: "read" })
      );
      const getNotifications = await getToolCallback("get_notifications");

      const result = await getNotifications({});

      expect(result.isError).toBe(true);
      expect(getUnreadMessageCountMock).not.toHaveBeenCalled();
    });

    it("always includes unreadMessages; omits ordersAsBuyer/ordersAsSeller/actionRequired when includeOrders is explicitly false", async () => {
      getUnreadMessageCountMock.mockResolvedValueOnce(3);
      const getNotifications = await getToolCallback("get_notifications");

      const result = await getNotifications({ includeOrders: false });

      const parsed = parseResultJson<Record<string, unknown>>(result);
      expect(parsed.unreadMessages).toBe(3);
      expect(parsed.ordersAsBuyer).toBeUndefined();
      expect(parsed.ordersAsSeller).toBeUndefined();
      expect(parsed.actionRequired).toBeUndefined();
      expect(listMcpOrdersMock).not.toHaveBeenCalled();
    });

    it("includes ordersAsBuyer/ordersAsSeller/actionRequired when includeOrders is omitted", async () => {
      listMcpOrdersMock.mockResolvedValueOnce([makeOrder({ order_id: "b-1" })]);
      listMcpOrdersAsSellerMock.mockResolvedValueOnce([
        makeOrder({ order_id: "s-1" }),
      ]);
      const getNotifications = await getToolCallback("get_notifications");

      const result = await getNotifications({});

      const parsed = parseResultJson<{
        ordersAsBuyer: { total: number };
        ordersAsSeller: { total: number };
      }>(result);
      expect(parsed.ordersAsBuyer.total).toBe(1);
      expect(parsed.ordersAsSeller.total).toBe(1);
    });

    it("defaults orderLimit to 10", async () => {
      const getNotifications = await getToolCallback("get_notifications");

      await getNotifications({});

      expect(listMcpOrdersMock).toHaveBeenCalledWith(BUYER_PUBKEY, 10);
      expect(listMcpOrdersAsSellerMock).toHaveBeenCalledWith(BUYER_PUBKEY, 10);
    });

    it("counts actionRequired.pendingPayments from buyer orders with payment_status OR order_status 'pending'", async () => {
      listMcpOrdersMock.mockResolvedValueOnce([
        makeOrder({
          order_id: "b-1",
          payment_status: "pending",
          order_status: "confirmed",
        }),
        makeOrder({
          order_id: "b-2",
          payment_status: "paid",
          order_status: "pending",
        }),
        makeOrder({
          order_id: "b-3",
          payment_status: "paid",
          order_status: "confirmed",
        }),
      ]);
      const getNotifications = await getToolCallback("get_notifications");

      const result = await getNotifications({});

      const parsed = parseResultJson<{
        actionRequired: { pendingPayments: number };
      }>(result);
      expect(parsed.actionRequired.pendingPayments).toBe(2);
    });

    it("counts actionRequired.ordersToFulfill from seller orders with order_status 'pending' or 'confirmed'", async () => {
      listMcpOrdersAsSellerMock.mockResolvedValueOnce([
        makeOrder({ order_id: "s-1", order_status: "pending" }),
        makeOrder({ order_id: "s-2", order_status: "confirmed" }),
        makeOrder({ order_id: "s-3", order_status: "shipped" }),
      ]);
      const getNotifications = await getToolCallback("get_notifications");

      const result = await getNotifications({});

      const parsed = parseResultJson<{
        actionRequired: { ordersToFulfill: number };
      }>(result);
      expect(parsed.actionRequired.ordersToFulfill).toBe(2);
    });

    it("returns an error-shaped result when getUnreadMessageCount throws, not an unhandled rejection", async () => {
      getUnreadMessageCountMock.mockRejectedValueOnce(new Error("db down"));
      const getNotifications = await getToolCallback("get_notifications");

      const result = await getNotifications({});

      expect(result.isError).toBe(true);
      const parsed = parseResultJson<{ error: string; details: string }>(
        result
      );
      expect(parsed.error).toBe("Failed to get notifications");
      expect(parsed.details).toBe("db down");
    });

    it("sets details to 'Unknown error' when the thrown value is not an Error instance", async () => {
      getUnreadMessageCountMock.mockRejectedValueOnce("boom");
      const getNotifications = await getToolCallback("get_notifications");

      const result = await getNotifications({});

      expect(parseResultJson<{ details: string }>(result).details).toBe(
        "Unknown error"
      );
    });
  });

  describe("list_seller_orders", () => {
    it("returns permissionError without touching the DB for a read-only key", async () => {
      validateApiKeyMock.mockResolvedValueOnce(
        makeApiKey({ permissions: "read" })
      );
      const listSellerOrders = await getToolCallback("list_seller_orders");

      const result = await listSellerOrders({});

      expect(result.isError).toBe(true);
      expect(listMcpOrdersAsSellerMock).not.toHaveBeenCalled();
    });

    it("defaults limit/offset to 50/0", async () => {
      const listSellerOrders = await getToolCallback("list_seller_orders");

      await listSellerOrders({});

      expect(listMcpOrdersAsSellerMock).toHaveBeenCalledWith(
        BUYER_PUBKEY,
        50,
        0,
        undefined
      );
    });

    it("uses the supplied limit/offset instead of the defaults when provided", async () => {
      const listSellerOrders = await getToolCallback("list_seller_orders");

      await listSellerOrders({ limit: 5, offset: 15 });

      expect(listMcpOrdersAsSellerMock).toHaveBeenCalledWith(
        BUYER_PUBKEY,
        5,
        15,
        undefined
      );
    });

    it("passes the status filter to the query instead of filtering one page", async () => {
      listMcpOrdersAsSellerMock.mockResolvedValueOnce([
        makeOrder({ order_id: "s-2", order_status: "shipped" }),
      ]);
      const listSellerOrders = await getToolCallback("list_seller_orders");

      const result = await listSellerOrders({ status: "shipped" });

      expect(listMcpOrdersAsSellerMock).toHaveBeenCalledWith(
        BUYER_PUBKEY,
        50,
        0,
        "shipped"
      );
      const parsed = parseResultJson<{
        total: number;
        orders: Array<{ orderId: string }>;
      }>(result);
      expect(parsed.total).toBe(1);
      expect(parsed.orders[0]?.orderId).toBe("s-2");
    });

    it("does not filter when params.status is omitted", async () => {
      listMcpOrdersAsSellerMock.mockResolvedValueOnce([
        makeOrder({ order_id: "s-1", order_status: "pending" }),
        makeOrder({ order_id: "s-2", order_status: "shipped" }),
      ]);
      const listSellerOrders = await getToolCallback("list_seller_orders");

      const result = await listSellerOrders({});

      expect(parseResultJson<{ total: number }>(result).total).toBe(2);
    });

    it("returns an error-shaped result when listMcpOrdersAsSeller throws, not an unhandled rejection", async () => {
      listMcpOrdersAsSellerMock.mockRejectedValueOnce(new Error("db down"));
      const listSellerOrders = await getToolCallback("list_seller_orders");

      const result = await listSellerOrders({});

      expect(result.isError).toBe(true);
      const parsed = parseResultJson<{ error: string; details: string }>(
        result
      );
      expect(parsed.error).toBe("Failed to list seller orders");
      expect(parsed.details).toBe("db down");
    });

    it("sets details to 'Unknown error' when the thrown value is not an Error instance", async () => {
      listMcpOrdersAsSellerMock.mockRejectedValueOnce("boom");
      const listSellerOrders = await getToolCallback("list_seller_orders");

      const result = await listSellerOrders({});

      expect(parseResultJson<{ details: string }>(result).details).toBe(
        "Unknown error"
      );
    });
  });
});

describe("StreamableHTTP writeHead / headersSent handling", () => {
  function createStrictNodeLikeResponse() {
    const endSpy = jest.fn();
    const writeHeadSpy = jest.fn();
    const res: MockResponse & {
      headersSent: boolean;
      writeHead: (
        statusCode: number,
        headers?: Record<string, string | number>
      ) => unknown;
      endSpy: jest.Mock;
      writeHeadSpy: jest.Mock;
    } = {
      statusCode: 200,
      jsonBody: undefined,
      headers: {},
      headersSent: false,
      endSpy,
      writeHeadSpy,
      status(code: number) {
        this.statusCode = code;
        return this;
      },
      json(payload: unknown) {
        this.jsonBody = payload;
        this.end();
        return this;
      },
      setHeader(name: string, value: string | number) {
        if (this.headersSent) {
          const err = new Error(
            "Cannot set headers after they are sent to the client"
          ) as Error & { code?: string };
          err.code = "ERR_HTTP_HEADERS_SENT";
          throw err;
        }
        this.headers[name] = value;
        return this;
      },
      writeHead(statusCode: number, headers?: Record<string, string | number>) {
        this.statusCode = statusCode;
        if (headers) {
          Object.assign(this.headers, headers);
        }
        this.headersSent = true;
        writeHeadSpy(statusCode, headers);
        return this;
      },
      end(...args: unknown[]) {
        this.headersSent = true;
        endSpy(...args);
        return this;
      },
    };
    return res;
  }

  it("does not throw ERR_HTTP_HEADERS_SENT when transport calls writeHead before end", async () => {
    StreamableHTTPServerTransportMock.mockImplementationOnce(
      (options: Record<string, unknown>) => {
        const sessionId = "session-strict-1";
        const instance: FakeTransport = {
          handleRequest: jest.fn(async (_req, res) => {
            const onSessionInitialized = options.onsessioninitialized;
            if (typeof onSessionInitialized === "function") {
              await onSessionInitialized(sessionId);
            }
            res.writeHead(200, { "content-type": "text/event-stream" });
            res.end();
          }),
          close: jest.fn(),
          options,
          sessionId,
        };
        transportInstances.push(instance);
        return instance;
      }
    );

    const req = createMockRequest({
      method: "POST",
      body: { jsonrpc: "2.0", id: 1, method: "initialize" },
    });
    const res = createStrictNodeLikeResponse();

    await expect(
      handler(req, res as unknown as NextApiResponse)
    ).resolves.toBeUndefined();

    expect(res.writeHeadSpy).toHaveBeenCalledWith(200, {
      "content-type": "text/event-stream",
    });
    expect(res.endSpy).toHaveBeenCalledTimes(1);
    expect(res.headers["X-Response-Time"]).toMatch(/^\d+ms$/);
    expect(recordRequestMock).toHaveBeenCalledTimes(1);
    expect(recordRequestMock).toHaveBeenCalledWith(
      expect.any(Number),
      true,
      "initialize"
    );
  });

  it("completes DELETE and evicts the session when transport flushes headers via writeHead", async () => {
    StreamableHTTPServerTransportMock.mockImplementationOnce(
      (options: Record<string, unknown>) => {
        const sessionId = "session-strict-delete";
        const instance: FakeTransport = {
          handleRequest: jest.fn(async (_req, res, parsedBody) => {
            if (parsedBody?.method === "initialize") {
              const onSessionInitialized = options.onsessioninitialized;
              if (typeof onSessionInitialized === "function") {
                await onSessionInitialized(sessionId);
              }
            }
            res.writeHead(200);
            res.end();
          }),
          close: jest.fn(),
          options,
          sessionId,
        };
        transportInstances.push(instance);
        return instance;
      }
    );

    const initReq = createMockRequest({
      method: "POST",
      body: { jsonrpc: "2.0", id: 1, method: "initialize" },
    });
    await handler(
      initReq,
      createStrictNodeLikeResponse() as unknown as NextApiResponse
    );

    recordRequestMock.mockClear();

    const deleteReq = createMockRequest({
      method: "DELETE",
      headers: {
        host: "localhost:5000",
        "mcp-session-id": "session-strict-delete",
      },
      body: undefined,
    });
    const deleteRes = createStrictNodeLikeResponse();

    await expect(
      handler(deleteReq, deleteRes as unknown as NextApiResponse)
    ).resolves.toBeUndefined();

    expect(deleteRes.endSpy).toHaveBeenCalledTimes(1);
    expect(deleteRes.headers["X-Response-Time"]).toMatch(/^\d+ms$/);
    expect(recordRequestMock).toHaveBeenCalledTimes(1);

    // Session must be evicted so a follow-up GET with the same session ID fails with 400.
    const followUpRes = createMockResponse();
    await handler(
      createMockRequest({
        method: "GET",
        headers: {
          host: "localhost:5000",
          "mcp-session-id": "session-strict-delete",
        },
      }),
      followUpRes as unknown as NextApiResponse
    );
    expect(followUpRes.statusCode).toBe(400);
  });

  it("records metrics only once even if res.end is invoked more than once", async () => {
    StreamableHTTPServerTransportMock.mockImplementationOnce(
      (options: Record<string, unknown>) => {
        const sessionId = "session-double-end";
        const instance: FakeTransport = {
          handleRequest: jest.fn(async (_req, res) => {
            res.writeHead(200);
            res.end();
            res.end();
          }),
          close: jest.fn(),
          options,
          sessionId,
        };
        transportInstances.push(instance);
        return instance;
      }
    );

    const req = createMockRequest({
      method: "POST",
      body: { jsonrpc: "2.0", id: 1, method: "initialize" },
    });
    const res = createStrictNodeLikeResponse();

    await handler(req, res as unknown as NextApiResponse);

    expect(recordRequestMock).toHaveBeenCalledTimes(1);
  });

  it("evicts session on DELETE even if transport.handleRequest throws", async () => {
    const initReq = createMockRequest({
      method: "POST",
      body: { jsonrpc: "2.0", id: 1, method: "initialize" },
    });
    await handler(initReq, createMockResponse() as unknown as NextApiResponse);

    const transport = transportInstances[0]!;
    transport.handleRequest.mockRejectedValueOnce(new Error("stream aborted"));

    await expect(
      handler(
        createMockRequest({
          method: "DELETE",
          headers: {
            host: "localhost:5000",
            "mcp-session-id": transport.sessionId,
          },
        }),
        createMockResponse() as unknown as NextApiResponse
      )
    ).rejects.toThrow("stream aborted");

    const followUpRes = createMockResponse();
    await handler(
      createMockRequest({
        method: "GET",
        headers: {
          host: "localhost:5000",
          "mcp-session-id": transport.sessionId,
        },
      }),
      followUpRes as unknown as NextApiResponse
    );
    expect(followUpRes.statusCode).toBe(400);
  });

  it("records GET SSE latency when headers are sent rather than total open stream duration", async () => {
    let closeStream!: () => void;
    StreamableHTTPServerTransportMock.mockImplementationOnce(
      (options: Record<string, unknown>) => {
        const sessionId = "session-get-sse";
        const instance: FakeTransport = {
          handleRequest: jest.fn(async (req, res, parsedBody) => {
            if (parsedBody?.method === "initialize") {
              const onSessionInitialized = options.onsessioninitialized;
              if (typeof onSessionInitialized === "function") {
                await onSessionInitialized(sessionId);
              }
              res.writeHead(200);
              res.end();
              return;
            }

            if (req.method === "GET") {
              jest.advanceTimersByTime(15);
              res.writeHead(200, { "content-type": "text/event-stream" });
              await new Promise<void>((resolve) => {
                closeStream = () => {
                  res.end();
                  resolve();
                };
              });
            }
          }),
          close: jest.fn(),
          options,
          sessionId,
        };
        transportInstances.push(instance);
        return instance;
      }
    );

    await handler(
      createMockRequest({
        method: "POST",
        body: { jsonrpc: "2.0", id: 1, method: "initialize" },
      }),
      createStrictNodeLikeResponse() as unknown as NextApiResponse
    );
    recordRequestMock.mockClear();

    const getRes = createStrictNodeLikeResponse();
    const getPromise = handler(
      createMockRequest({
        method: "GET",
        headers: {
          host: "localhost:5000",
          "mcp-session-id": "session-get-sse",
        },
        body: undefined,
      }),
      getRes as unknown as NextApiResponse
    );

    // Flush microtasks up to writeHead inside handleRequest.
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(getRes.headers["X-Response-Time"]).toBe("15ms");
    expect(recordRequestMock).toHaveBeenCalledTimes(1);
    expect(recordRequestMock).toHaveBeenCalledWith(15, true, undefined);

    // Simulate leaving the SSE stream open for 600ms before closing.
    jest.advanceTimersByTime(600);
    closeStream();
    await getPromise;

    expect(getRes.endSpy).toHaveBeenCalledTimes(1);
    expect(recordRequestMock).toHaveBeenCalledTimes(1);
    expect(recordRequestMock).toHaveBeenCalledWith(15, true, undefined);
  });

  it("records success=false when GET writeHead sends a >=400 status", async () => {
    StreamableHTTPServerTransportMock.mockImplementationOnce(
      (options: Record<string, unknown>) => {
        const sessionId = "session-get-error";
        const instance: FakeTransport = {
          handleRequest: jest.fn(async (req, res, parsedBody) => {
            if (parsedBody?.method === "initialize") {
              const onSessionInitialized = options.onsessioninitialized;
              if (typeof onSessionInitialized === "function") {
                await onSessionInitialized(sessionId);
              }
              res.writeHead(200);
              res.end();
              return;
            }

            if (req.method === "GET") {
              jest.advanceTimersByTime(8);
              res.writeHead(406, { "content-type": "application/json" });
              res.end();
            }
          }),
          close: jest.fn(),
          options,
          sessionId,
        };
        transportInstances.push(instance);
        return instance;
      }
    );

    await handler(
      createMockRequest({
        method: "POST",
        body: { jsonrpc: "2.0", id: 1, method: "initialize" },
      }),
      createStrictNodeLikeResponse() as unknown as NextApiResponse
    );
    recordRequestMock.mockClear();

    const getRes = createStrictNodeLikeResponse();
    await handler(
      createMockRequest({
        method: "GET",
        headers: {
          host: "localhost:5000",
          "mcp-session-id": "session-get-error",
        },
        body: undefined,
      }),
      getRes as unknown as NextApiResponse
    );

    expect(recordRequestMock).toHaveBeenCalledTimes(1);
    expect(recordRequestMock).toHaveBeenCalledWith(8, false, undefined);
  });

  it("keeps recording the full duration until res.end for POST requests", async () => {
    let finishPost!: () => void;
    StreamableHTTPServerTransportMock.mockImplementationOnce(
      (options: Record<string, unknown>) => {
        const sessionId = "session-post-duration";
        const instance: FakeTransport = {
          handleRequest: jest.fn(async (_req, res, parsedBody) => {
            if (parsedBody?.method === "initialize") {
              const onSessionInitialized = options.onsessioninitialized;
              if (typeof onSessionInitialized === "function") {
                await onSessionInitialized(sessionId);
              }
              res.writeHead(200);
              res.end();
              return;
            }

            jest.advanceTimersByTime(10);
            res.writeHead(200, { "content-type": "text/event-stream" });
            await new Promise<void>((resolve) => {
              finishPost = () => {
                res.end();
                resolve();
              };
            });
          }),
          close: jest.fn(),
          options,
          sessionId,
        };
        transportInstances.push(instance);
        return instance;
      }
    );

    await handler(
      createMockRequest({
        method: "POST",
        body: { jsonrpc: "2.0", id: 1, method: "initialize" },
      }),
      createStrictNodeLikeResponse() as unknown as NextApiResponse
    );
    recordRequestMock.mockClear();

    const postRes = createStrictNodeLikeResponse();
    const postPromise = handler(
      createMockRequest({
        method: "POST",
        headers: {
          host: "localhost:5000",
          "mcp-session-id": "session-post-duration",
        },
        body: { jsonrpc: "2.0", id: 2, method: "tools/call" },
      }),
      postRes as unknown as NextApiResponse
    );

    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    // Headers are sent at 10ms, but POST metrics wait for res.end.
    expect(postRes.headers["X-Response-Time"]).toBe("10ms");
    expect(recordRequestMock).not.toHaveBeenCalled();

    jest.advanceTimersByTime(120);
    finishPost();
    await postPromise;

    expect(recordRequestMock).toHaveBeenCalledTimes(1);
    expect(recordRequestMock).toHaveBeenCalledWith(130, true, "tools/call");
  });
});
