import type { NextApiRequest, NextApiResponse } from "next";
import handler from "@/pages/api/db/fetch-products";
import { fetchAllProductsFromDb } from "@/utils/db/db-service";

jest.mock("@/utils/db/db-service", () => ({
  fetchAllProductsFromDb: jest.fn(),
}));
jest.mock("@/utils/rate-limit", () => ({
  applyRateLimit: jest.fn(() => true),
}));

const fetchProducts = jest.mocked(fetchAllProductsFromDb);

function makeResponse() {
  const status = jest.fn();
  const json = jest.fn();
  const response = { status, json } as unknown as NextApiResponse;
  status.mockReturnValue(response);
  return { response, status, json };
}

async function requestProducts(query: NextApiRequest["query"]) {
  const { response, status, json } = makeResponse();
  await handler({ method: "GET", query } as NextApiRequest, response);
  return { status, json };
}

beforeEach(() => {
  fetchProducts.mockReset();
  fetchProducts.mockResolvedValue([]);
});

it("uses limit 500 and offset 0 when no query is given", async () => {
  const { status } = await requestProducts({});

  expect(fetchProducts).toHaveBeenCalledWith(500, 0);
  expect(status).toHaveBeenCalledWith(200);
});

it("passes a valid limit and offset through", async () => {
  await requestProducts({ limit: "50", offset: "100" });

  expect(fetchProducts).toHaveBeenCalledWith(50, 100);
});

it("caps the limit at 1000", async () => {
  await requestProducts({ limit: "5000" });

  expect(fetchProducts).toHaveBeenCalledWith(1000, 0);
});

it.each(["-5", "-1", "0", "abc"])(
  "falls back to limit 500 for limit=%s",
  async (limit) => {
    const { status } = await requestProducts({ limit });

    expect(fetchProducts).toHaveBeenCalledWith(500, 0);
    expect(status).toHaveBeenCalledWith(200);
  }
);

it("clamps a negative offset to 0", async () => {
  await requestProducts({ offset: "-20" });

  expect(fetchProducts).toHaveBeenCalledWith(500, 0);
});

it("rejects methods other than GET", async () => {
  const { response, status } = makeResponse();
  await handler({ method: "POST", query: {} } as NextApiRequest, response);

  expect(status).toHaveBeenCalledWith(405);
  expect(fetchProducts).not.toHaveBeenCalled();
});

it("answers 500 when the database read fails, so the client does not stop at an empty page", async () => {
  const errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
  fetchProducts.mockRejectedValueOnce(new Error("db down"));

  const { status, json } = await requestProducts({});

  expect(status).toHaveBeenCalledWith(500);
  expect(json).toHaveBeenCalledWith({ error: "Failed to fetch products" });
  errorSpy.mockRestore();
});
