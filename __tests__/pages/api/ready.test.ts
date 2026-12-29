import type { NextApiRequest, NextApiResponse } from "next";

const queryMock = jest.fn();

jest.mock("@/utils/db/db-service", () => ({
  getDbPool: () => ({ query: (...args: unknown[]) => queryMock(...args) }),
}));

import handler from "@/pages/api/ready";

type MockResponse = {
  statusCode: number;
  body: unknown;
  headers: Record<string, string>;
  status: (code: number) => MockResponse;
  json: (payload: unknown) => MockResponse;
  setHeader: (name: string, value: string) => MockResponse;
};

function createResponse(): MockResponse {
  const response: MockResponse = {
    statusCode: 200,
    body: undefined,
    headers: {},
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
    setHeader(name, value) {
      this.headers[name] = value;
      return this;
    },
  };
  return response;
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe("GET /api/ready", () => {
  it("returns ready when the database accepts a lightweight query", async () => {
    queryMock.mockResolvedValueOnce({ rows: [{ result: 1 }] });
    const req = { method: "GET" } as NextApiRequest;
    const res = createResponse();

    await handler(req, res as unknown as NextApiResponse);

    expect(queryMock).toHaveBeenCalledWith("SELECT 1");
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ status: "ready" });
    expect(res.headers["Cache-Control"]).toBe("no-store");
  });

  it("returns a generic 503 when the database is unavailable", async () => {
    queryMock.mockRejectedValueOnce(new Error("private connection details"));
    const errorSpy = jest.spyOn(console, "error").mockImplementation();
    const req = { method: "GET" } as NextApiRequest;
    const res = createResponse();

    await handler(req, res as unknown as NextApiResponse);

    expect(res.statusCode).toBe(503);
    expect(res.body).toEqual({ status: "not_ready" });
    expect(JSON.stringify(res.body)).not.toContain(
      "private connection details"
    );
    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("rejects methods other than GET without querying the database", async () => {
    const req = { method: "POST" } as NextApiRequest;
    const res = createResponse();

    await handler(req, res as unknown as NextApiResponse);

    expect(queryMock).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(405);
    expect(res.body).toEqual({ error: "Method not allowed" });
    expect(res.headers.Allow).toBe("GET");
  });
});
