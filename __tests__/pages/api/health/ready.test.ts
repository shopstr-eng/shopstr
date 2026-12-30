import type { NextApiRequest, NextApiResponse } from "next";

const queryMock = jest.fn();
const getDbPoolMock = jest.fn();

jest.mock("@/utils/db/db-service", () => ({
  getDbPool: () => getDbPoolMock(),
}));

type Handler = (req: NextApiRequest, res: NextApiResponse) => Promise<unknown>;

function createResponse() {
  return {
    statusCode: 0,
    jsonBody: undefined as unknown,
    headers: {} as Record<string, string>,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.jsonBody = payload;
      return this;
    },
    setHeader(key: string, value: string) {
      this.headers[key] = value;
      return this;
    },
  };
}

describe("/api/health/ready", () => {
  let handler: Handler;
  let errorSpy: jest.SpyInstance;

  beforeEach(() => {
    // A fresh module, so no check is still pending from an earlier test.
    jest.resetModules();
    handler = require("@/pages/api/health/ready").default;
    queryMock.mockReset();
    queryMock.mockResolvedValue({ rows: [{ "?column?": 1 }] });
    getDbPoolMock.mockReset();
    getDbPoolMock.mockReturnValue({ query: queryMock });
    errorSpy = jest.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.useRealTimers();
    errorSpy.mockRestore();
  });

  async function check(method = "GET") {
    const res = createResponse();
    await handler(
      { method } as NextApiRequest,
      res as unknown as NextApiResponse
    );
    return res;
  }

  function expectUnavailable(res: ReturnType<typeof createResponse>) {
    expect(res.statusCode).toBe(503);
    // Nothing about the failure reaches the caller.
    expect(res.jsonBody).toEqual({ status: "unavailable" });
    expect(res.headers["Cache-Control"]).toBe("no-store");
    expect(errorSpy).toHaveBeenCalledWith(
      "Readiness check failed:",
      expect.any(Error)
    );
  }

  it("answers 200 when the database responds", async () => {
    const res = await check();

    expect(res.statusCode).toBe(200);
    expect(res.jsonBody).toEqual({ status: "ok" });
    expect(res.headers["Cache-Control"]).toBe("no-store");
    expect(queryMock).toHaveBeenCalledWith({
      text: "SELECT 1",
      query_timeout: 2000,
    });
  });

  it("answers 503 when DATABASE_URL is missing", async () => {
    getDbPoolMock.mockImplementation(() => {
      throw new Error("DATABASE_URL environment variable is not set");
    });

    expectUnavailable(await check());
  });

  it("answers 503 when the query fails", async () => {
    queryMock.mockRejectedValue(
      new Error('password authentication failed for user "shopstr"')
    );

    expectUnavailable(await check());
  });

  it("answers 503 after two seconds without a reply", async () => {
    jest.useFakeTimers();
    queryMock.mockReturnValue(new Promise(() => undefined));
    const res = createResponse();
    const done = handler(
      { method: "GET" } as NextApiRequest,
      res as unknown as NextApiResponse
    );

    await jest.advanceTimersByTimeAsync(1999);
    expect(res.statusCode).toBe(0);

    await jest.advanceTimersByTimeAsync(1);
    await done;
    expectUnavailable(res);
  });

  it("shares one query between overlapping requests", async () => {
    let reply!: (value: unknown) => void;
    queryMock.mockReturnValue(new Promise((resolve) => (reply = resolve)));

    const first = check();
    const second = check();
    reply({ rows: [] });

    expect((await first).statusCode).toBe(200);
    expect((await second).statusCode).toBe(200);
    expect(queryMock).toHaveBeenCalledTimes(1);

    queryMock.mockResolvedValue({ rows: [] });
    await check();
    expect(queryMock).toHaveBeenCalledTimes(2);
  });

  it("only accepts GET and HEAD", async () => {
    expect((await check("HEAD")).statusCode).toBe(200);

    const res = await check("POST");
    expect(res.statusCode).toBe(405);
    expect(res.headers.Allow).toBe("GET, HEAD");
  });
});
