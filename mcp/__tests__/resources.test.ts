/** @jest-environment node */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerResources } from "@/mcp/resources";
import {
  fetchProductPageFromDb,
  fetchProductStatsFromDb,
} from "@/utils/db/db-service";

jest.mock("@/utils/db/db-service", () => ({
  fetchProductPageFromDb: jest.fn(),
  fetchProductStatsFromDb: jest.fn(),
}));

const CATALOG_URI = "shopstr://catalog/products";

const listings = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    id: `listing-${index}`,
    pubkey: "seller",
    created_at: 10_000 - index,
    kind: 30402,
    tags: [["title", `Listing ${index}`]],
    content: "",
    sig: "sig",
  }));

describe("product catalog resource", () => {
  let client: Client;

  const readCatalog = async (uri: string) => {
    const { contents } = await client.readResource({ uri });
    return JSON.parse((contents[0] as { text: string }).text);
  };

  beforeEach(async () => {
    jest.mocked(fetchProductPageFromDb).mockReset();
    jest.mocked(fetchProductStatsFromDb).mockReset();
    jest
      .mocked(fetchProductStatsFromDb)
      .mockResolvedValue({ count: 1200, latestCreatedAt: 10_000 });

    const server = new McpServer({ name: "test", version: "1.0.0" });
    registerResources(server);
    client = new Client({ name: "test-client", version: "1.0.0" });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  });

  afterEach(async () => {
    await client.close();
  });

  it("returns the first page with the total and the next cursor", async () => {
    jest.mocked(fetchProductPageFromDb).mockResolvedValue(listings(501));

    const body = await readCatalog(CATALOG_URI);

    expect(fetchProductPageFromDb).toHaveBeenCalledWith(501, undefined);
    expect(body).toMatchObject({
      count: 500,
      total: 1200,
      pageSize: 500,
      nextCursor: "9501_listing-499",
    });
    expect(body.products).toHaveLength(500);
  });

  it("reads the page after a cursor", async () => {
    jest.mocked(fetchProductPageFromDb).mockResolvedValue(listings(2));

    const body = await readCatalog(`${CATALOG_URI}?cursor=9501_listing-499`);

    expect(fetchProductPageFromDb).toHaveBeenCalledWith(501, {
      createdAt: 9501,
      id: "listing-499",
    });
    expect(body).toMatchObject({ count: 2, total: 1200, nextCursor: null });
  });

  it("has no next cursor when the last page is exactly full", async () => {
    jest.mocked(fetchProductPageFromDb).mockResolvedValue(listings(500));

    const body = await readCatalog(CATALOG_URI);

    expect(body).toMatchObject({ count: 500, nextCursor: null });
  });

  it("leaves hidden listings out of a page", async () => {
    const [visible, hidden, hiddenUpperCase, preOrder] = listings(4);
    hidden!.tags.push(["visibility", "hidden"]);
    hiddenUpperCase!.tags.push(["visibility", "HIDDEN"]);
    preOrder!.tags.push(["visibility", "pre-order"]);
    jest
      .mocked(fetchProductPageFromDb)
      .mockResolvedValue([visible!, hidden!, hiddenUpperCase!, preOrder!]);

    const body = await readCatalog(CATALOG_URI);

    expect(body.count).toBe(2);
    expect(body.products.map(({ id }: { id: string }) => id)).toEqual([
      "listing-0",
      "listing-3",
    ]);
  });

  it("keeps paging when the last listing of a page is hidden", async () => {
    const events = listings(501);
    events[499]!.tags.push(["visibility", "hidden"]);
    jest.mocked(fetchProductPageFromDb).mockResolvedValue(events);

    const body = await readCatalog(CATALOG_URI);

    expect(body).toMatchObject({ count: 499, nextCursor: "9501_listing-499" });
  });

  it("rejects a malformed cursor without querying", async () => {
    await expect(
      readCatalog(`${CATALOG_URI}?cursor=not-a-cursor`)
    ).rejects.toThrow("Invalid catalog cursor");
    expect(fetchProductPageFromDb).not.toHaveBeenCalled();
  });

  it.each([
    ["page query", fetchProductPageFromDb],
    ["count query", fetchProductStatsFromDb],
  ])(
    "fails the read without exposing the error when the %s fails",
    async (_name, query) => {
      const consoleError = jest
        .spyOn(console, "error")
        .mockImplementation(() => {});
      const failure = new Error('relation "product_events" does not exist');
      jest.mocked(fetchProductPageFromDb).mockResolvedValue([]);
      jest.mocked(query).mockRejectedValue(failure);

      const error = await readCatalog(CATALOG_URI).catch((e: Error) => e);

      expect(error.message).toContain("Unable to read the product catalog");
      expect(error.message).not.toContain("product_events");
      expect(consoleError).toHaveBeenCalledWith(
        "Failed to read the product catalog:",
        failure
      );
      consoleError.mockRestore();
    }
  );
});
