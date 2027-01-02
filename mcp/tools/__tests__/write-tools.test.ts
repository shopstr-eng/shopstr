import fs from "fs";
import path from "path";
import { z } from "zod/v4";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ApiKeyRecord } from "@/utils/mcp/auth";
import { getAgentSigner } from "@/utils/mcp/auth";
import { signAndPublishEvent } from "@/utils/mcp/nostr-signing";
import {
  cacheEvent,
  getDbPool,
  fetchAllMessagesFromDb,
  fetchCachedEvents,
  fetchShopProfileByPubkeyFromDb,
} from "@/utils/db/db-service";
import { readAddressChange } from "@/utils/messages/order-message-utils";
import { createGiftWrapEvent } from "@/utils/nostr/gift-wrap";
import { getDefaultRelays, withBlastr } from "@/utils/nostr/relay-config";
import {
  getMcpOrder,
  updateMcpOrderStatus,
  updateMcpOrderAddress,
} from "@/mcp/tools/purchase-tools";
import {
  AgentWalletError,
  getAgentWalletBalance,
  payInvoiceFromAgentWallet,
  receiveAgentCashuToken,
} from "@/utils/mcp/agent-cashu-wallet";
import {
  queueFailedRelayPublish,
  signAndPublishEventWithDelivery,
} from "@/utils/mcp/nostr-signing";
import { registerWriteTools } from "@/mcp/tools/write-tools";
import { parseProductEvent } from "@/utils/parsers/canonical-product-parser";
import {
  fetchProductByIdFromDb,
  fetchProductByDTagAndPubkey,
} from "@/utils/db/db-service";

jest.mock("@/utils/mcp/auth", () => ({
  getAgentSigner: jest.fn(),
}));

const mockRelayManagerMethods = {
  publish: jest.fn(),
  close: jest.fn(),
  getRelayUrls: jest.fn(() => [] as string[]),
};

jest.mock("@/utils/mcp/nostr-signing", () => ({
  signAndPublishEvent: jest.fn(),
  signAndPublishEventWithDelivery: jest.fn(),
  McpRelayManager: jest.fn().mockImplementation(() => mockRelayManagerMethods),
  queueFailedRelayPublish: jest.fn(),
}));

jest.mock("@/utils/db/db-service", () => ({
  cacheEvent: jest.fn(),
  fetchProductByIdFromDb: jest.fn(),
  fetchProductByDTagAndPubkey: jest.fn(async (dTag: string) => ({
    tags: [["d", dTag]],
    content: "",
  })),
  getDbPool: jest.fn(),
  fetchAllMessagesFromDb: jest.fn(),
  fetchCachedEvents: jest.fn(),
  fetchShopProfileByPubkeyFromDb: jest.fn(),
}));

jest.mock("@/utils/nostr/gift-wrap", () => ({
  createGiftWrapEvent: jest.fn(),
}));

jest.mock("@/utils/nostr/relay-config", () => ({
  getDefaultRelays: jest.fn(),
  withBlastr: jest.fn((relays: string[]) => relays),
}));

jest.mock("@/mcp/tools/purchase-tools", () => ({
  ...jest.requireActual("@/mcp/tools/purchase-tools"),
  getMcpOrder: jest.fn(),
  updateMcpOrderStatus: jest.fn(),
  updateMcpOrderAddress: jest.fn(),
}));

jest.mock("@/utils/mcp/agent-cashu-wallet", () => ({
  ...jest.requireActual("@/utils/mcp/agent-cashu-wallet"),
  getAgentWalletBalance: jest.fn(),
  receiveAgentCashuToken: jest.fn(),
  payInvoiceFromAgentWallet: jest.fn(),
}));

// write-tools.ts does `const resolveCname = promisify(dns.resolveCname)` at
// module load, so these must be Node-callback-style mocks
// ((domain, callback) => ...), not promise-returning ones — promisify wraps
// whatever it's given.
const mockDnsResolveCname = jest.fn();
const mockDnsResolve4 = jest.fn();
const mockDnsResolveTxt = jest.fn();
const mockDnsPromisesLookup = jest.fn();

jest.mock("dns", () => ({
  resolveCname: (...args: unknown[]) => (mockDnsResolveCname as any)(...args),
  resolve4: (...args: unknown[]) => (mockDnsResolve4 as any)(...args),
  resolveTxt: (...args: unknown[]) => mockDnsResolveTxt(...args),
}));

jest.mock("dns/promises", () => ({
  lookup: (...args: unknown[]) => mockDnsPromisesLookup(...args),
}));

const invokeDiscountCodesMock = jest.fn();
jest.mock("@/utils/mcp/internal-api", () => ({
  invokeDiscountCodes: (...args: unknown[]) => invokeDiscountCodesMock(...args),
}));

type ToolResult = {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
};

type ToolCallback = (
  args: Record<string, unknown>,
  extra?: unknown
) => Promise<ToolResult>;

const TEST_PUBKEY = "a".repeat(64);

function createMockSigner(pubkey = TEST_PUBKEY) {
  return {
    getPubKey: jest.fn(() => pubkey),
    sign: jest.fn((template: any) => ({
      ...template,
      id: "signed-id",
      pubkey,
      sig: "mock-sig",
    })),
    encrypt: jest.fn((_pk: string, text: string) => `encrypted(${text})`),
    decrypt: jest.fn((_pk: string, text: string) =>
      text.replace(/^encrypted\((.*)\)$/, "$1")
    ),
  };
}

function makeApiKey(overrides: Partial<ApiKeyRecord> = {}): ApiKeyRecord {
  return {
    id: 1,
    key_prefix: "abcd1234",
    key_hash: "hash",
    name: "test key",
    pubkey: TEST_PUBKEY,
    permissions: "full_access",
    created_at: new Date(0).toISOString(),
    last_used_at: null,
    is_active: true,
    encrypted_nsec: "encrypted-nsec",
    ...overrides,
  };
}

const fullAccessApiKey = makeApiKey();
const readOnlyApiKey = makeApiKey({ permissions: "read" });

const toolRegistry = new Map<
  string,
  { options: any; callback: ToolCallback }
>();

function registerToolsForTest(apiKey: ApiKeyRecord) {
  const callbacks = new Map<string, ToolCallback>();
  const server = {
    registerTool: jest.fn(
      (name: string, options: unknown, callback: ToolCallback) => {
        callbacks.set(name, callback);
        toolRegistry.set(name, { options: options as any, callback });
      }
    ),
  };
  registerWriteTools(server as unknown as McpServer, apiKey);
  return callbacks;
}

function getTool(callbacks: Map<string, ToolCallback>, name: string) {
  const tool = callbacks.get(name);
  if (!tool) throw new Error(`Tool "${name}" was not registered`);
  return tool;
}

function textPayload(result: ToolResult) {
  return JSON.parse(result.content[0]!.text);
}

function mockMcpOrder(overrides: Record<string, any> = {}) {
  return {
    id: 1,
    order_id: "order-1",
    api_key_id: 1,
    buyer_pubkey: "buyer-pubkey",
    seller_pubkey: TEST_PUBKEY,
    product_id: "prod-1",
    product_title: "Raw Milk",
    quantity: 1,
    amount_total: 1000,
    currency: "sats",
    shipping_address: null,
    payment_ref: null,
    payment_status: "paid",
    order_status: "pending",
    created_at: new Date(0).toISOString(),
    updated_at: new Date(0).toISOString(),
    ...overrides,
  };
}

function encryptForMock(plainText: string) {
  return `encrypted(${plainText})`;
}

function buildMockMessage(
  overrides: Partial<{
    id: string;
    senderPubkey: string;
    content: string;
    tags: string[][];
    createdAt: number;
    isRead: boolean;
  }> = {}
) {
  const {
    id = "msg-1",
    senderPubkey = "sender-pubkey",
    content = "Hello",
    tags = [],
    createdAt = 1000,
    isRead = false,
  } = overrides;

  const innerMessage = {
    pubkey: senderPubkey,
    created_at: createdAt,
    content,
    kind: 14,
    tags,
  };
  const sealEvent = {
    kind: 13,
    pubkey: senderPubkey,
    content: encryptForMock(JSON.stringify(innerMessage)),
  };

  return {
    id,
    pubkey: "wrap-ephemeral-pubkey",
    content: encryptForMock(JSON.stringify(sealEvent)),
    created_at: createdAt,
    kind: 1059,
    tags: [] as string[][],
    sig: "sig",
    is_read: isRead,
  };
}

const WRITE_TOOL_NAMES = [
  "set_user_profile",
  "set_shop_profile",
  "register_shop_slug",
  "create_product_listing",
  "update_product_listing",
  "delete_listing",
  "publish_review",
];

let mockSigner: ReturnType<typeof createMockSigner>;
let publishCallCount: number;
let auditLogSpy: jest.SpyInstance;
const originalFetch = global.fetch;

beforeAll(() => {
  auditLogSpy = jest
    .spyOn(console, "error")
    .mockImplementation(() => undefined);
});

afterAll(() => {
  auditLogSpy.mockRestore();
  global.fetch = originalFetch;
});

beforeEach(() => {
  jest.clearAllMocks();
  mockSigner = createMockSigner();
  publishCallCount = 0;
  jest
    .mocked(getAgentSigner)
    .mockResolvedValue({ signer: mockSigner as any, pubkey: TEST_PUBKEY });
  jest
    .mocked(signAndPublishEvent)
    .mockImplementation(async (_signer: any, template: any) => {
      publishCallCount += 1;
      return {
        ...template,
        id: `signed-${template.kind}-${publishCallCount}`,
        pubkey: TEST_PUBKEY,
        sig: "mock-sig",
      };
    });
  // The tools publish through the delivery variant; most tests only care about
  // the signed event, so it delegates to the signAndPublishEvent mock.
  jest
    .mocked(signAndPublishEventWithDelivery)
    .mockImplementation(async (...args: any[]) => ({
      event: await (signAndPublishEvent as any)(...args),
      delivery: { relayDelivered: true, queuedForRetry: false },
    }));
  jest.mocked(cacheEvent).mockResolvedValue(undefined);
  jest.mocked(fetchCachedEvents).mockResolvedValue([]);
  jest.mocked(fetchShopProfileByPubkeyFromDb).mockResolvedValue(null);
  mockDnsPromisesLookup.mockResolvedValue([
    { family: 4, address: "93.184.216.34" },
  ]);
  global.fetch = jest.fn() as any;
  invokeDiscountCodesMock.mockReset();
});

describe("registerWriteTools — (core listing & shop lifecycle)", () => {
  describe.each(WRITE_TOOL_NAMES)("%s — shared guards", (toolName) => {
    it("returns a permission error when apiKey.permissions is not full_access", async () => {
      const callbacks = registerToolsForTest(readOnlyApiKey);
      const tool = getTool(callbacks, toolName);

      const result = await tool({});

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toMatch(/Insufficient permissions/i);
      expect(getAgentSigner).not.toHaveBeenCalled();
      expect(signAndPublishEvent).not.toHaveBeenCalled();
    });

    it("returns a no-signer error when getAgentSigner resolves null", async () => {
      jest.mocked(getAgentSigner).mockResolvedValueOnce(null);
      const callbacks = registerToolsForTest(fullAccessApiKey);
      const tool = getTool(callbacks, toolName);

      const result = await tool({});

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toMatch(/No signing key configured/i);
      expect(signAndPublishEvent).not.toHaveBeenCalled();
    });
  });

  describe("set_user_profile", () => {
    function getCallback() {
      return getTool(
        registerToolsForTest(fullAccessApiKey),
        "set_user_profile"
      );
    }

    it("omits unset optional fields from the event content", async () => {
      const tool = getCallback();
      const result = await tool({ name: "Alice" });

      const template = jest.mocked(signAndPublishEvent).mock
        .calls[0]![1] as any;
      expect(template.kind).toBe(0);
      expect(JSON.parse(template.content)).toEqual({ name: "Alice" });

      const payload = textPayload(result);
      expect(payload.success).toBe(true);
      expect(payload.profile).toEqual({ name: "Alice" });
      expect(payload.pubkey).toBe(TEST_PUBKEY);
    });

    it("includes every provided field in the event content", async () => {
      const tool = getCallback();
      const params = {
        name: "Alice",
        display_name: "Alice A",
        about: "Farm owner",
        picture: "https://example.com/pic.png",
        banner: "https://example.com/banner.png",
        lud16: "alice@getalby.com",
        nip05: "alice@example.com",
        website: "https://example.com",
        fiat_options: { venmo: "alice-v" },
        payment_preference: "lightning",
      };

      await tool(params);

      const template = jest.mocked(signAndPublishEvent).mock
        .calls[0]![1] as any;
      expect(JSON.parse(template.content)).toEqual(params);
    });

    it("keeps the current fields and tags it was not given", async () => {
      jest.mocked(fetchCachedEvents).mockResolvedValue([
        {
          content: JSON.stringify({
            name: "Alice",
            about: "Farm owner",
            lud16: "alice@getalby.com",
          }),
          tags: [["i", "github:alice", "proof"]],
        } as any,
      ]);

      await getCallback()({ about: "Orchard owner" });

      const template = jest.mocked(signAndPublishEvent).mock
        .calls[0]![1] as any;
      expect(JSON.parse(template.content)).toEqual({
        name: "Alice",
        about: "Orchard owner",
        lud16: "alice@getalby.com",
      });
      expect(template.tags).toEqual([["i", "github:alice", "proof"]]);
      expect(fetchCachedEvents).toHaveBeenCalledWith(
        0,
        { pubkey: TEST_PUBKEY, limit: 1 },
        { rethrow: true }
      );
    });

    it("clears a field passed as an empty string", async () => {
      jest
        .mocked(fetchCachedEvents)
        .mockResolvedValue([
          { content: '{"name":"Alice","website":"https://a.com"}' } as any,
        ]);

      await getCallback()({ website: "" });

      const template = jest.mocked(signAndPublishEvent).mock
        .calls[0]![1] as any;
      expect(JSON.parse(template.content)).toEqual({
        name: "Alice",
        website: "",
      });
    });

    it("publishes only the passed fields when the current content is an array", async () => {
      jest
        .mocked(fetchCachedEvents)
        .mockResolvedValue([{ content: "[1]" } as any]);

      await getCallback()({ name: "Alice" });

      const template = jest.mocked(signAndPublishEvent).mock
        .calls[0]![1] as any;
      expect(JSON.parse(template.content)).toEqual({ name: "Alice" });
    });

    it("publishes nothing when the current profile cannot be read", async () => {
      jest
        .mocked(fetchCachedEvents)
        .mockRejectedValueOnce(new Error("db down"));

      const result = await getCallback()({ about: "Orchard owner" });

      expect(result.isError).toBe(true);
      expect(signAndPublishEvent).not.toHaveBeenCalled();
    });

    it("omits name from the event content when not provided", async () => {
      const tool = getCallback();
      await tool({ about: "Farm owner" });

      const template = jest.mocked(signAndPublishEvent).mock
        .calls[0]![1] as any;
      expect(JSON.parse(template.content)).toEqual({ about: "Farm owner" });
    });

    it("returns errorResponse when signAndPublishEvent throws", async () => {
      jest
        .mocked(signAndPublishEvent)
        .mockRejectedValueOnce(new Error("relay down"));
      const tool = getCallback();

      const result = await tool({ name: "Alice" });

      expect(result.isError).toBe(true);
      const payload = textPayload(result);
      expect(payload.error).toBe("Failed to set user profile");
      expect(payload.details).toBe("relay down");
    });

    it("falls back to 'Unknown error' when a non-Error value is thrown", async () => {
      jest.mocked(signAndPublishEvent).mockRejectedValueOnce("raw failure");
      const tool = getCallback();

      const result = await tool({ name: "Alice" });

      expect(textPayload(result).details).toBe("Unknown error");
    });
  });

  describe("set_shop_profile", () => {
    function getCallback() {
      return getTool(
        registerToolsForTest(fullAccessApiKey),
        "set_shop_profile"
      );
    }

    it("omits ui and storefront keys entirely when no related fields are provided", async () => {
      const tool = getCallback();
      await tool({ name: "Shop" });

      const template = jest.mocked(signAndPublishEvent).mock
        .calls[0]![1] as any;
      const content = JSON.parse(template.content);
      expect(content).toEqual({ name: "Shop" });
      expect(content.ui).toBeUndefined();
      expect(content.storefront).toBeUndefined();
    });

    it("nests picture/banner/theme/darkMode under content.ui when any is provided", async () => {
      const tool = getCallback();
      await tool({ picture: "p.png", theme: "green" });

      const template = jest.mocked(signAndPublishEvent).mock
        .calls[0]![1] as any;
      const content = JSON.parse(template.content);
      expect(content.ui).toEqual({ picture: "p.png", theme: "green" });
    });

    it("nests banner under content.ui when provided alone", async () => {
      const tool = getCallback();
      await tool({ banner: "b.png" });

      const template = jest.mocked(signAndPublishEvent).mock
        .calls[0]![1] as any;
      const content = JSON.parse(template.content);
      expect(content.ui).toEqual({ banner: "b.png" });
    });

    it("includes darkMode:false explicitly (not treated as unset like a falsy check would)", async () => {
      const tool = getCallback();
      await tool({ darkMode: false });

      const template = jest.mocked(signAndPublishEvent).mock
        .calls[0]![1] as any;
      const content = JSON.parse(template.content);
      expect(content.ui).toEqual({ darkMode: false });
    });

    it("nests storefront fields under content.storefront when any is provided", async () => {
      const tool = getCallback();
      await tool({
        shopSlug: "fresh-farm",
        storefrontProductLayout: "grid",
        showCommunityPage: true,
      });

      const template = jest.mocked(signAndPublishEvent).mock
        .calls[0]![1] as any;
      const content = JSON.parse(template.content);
      expect(content.storefront).toEqual({
        shopSlug: "fresh-farm",
        productLayout: "grid",
        showCommunityPage: true,
      });
    });

    it("keeps the current fields, including nested ones, it was not given", async () => {
      jest.mocked(fetchShopProfileByPubkeyFromDb).mockResolvedValue({
        content: JSON.stringify({
          name: "Fresh Farm",
          merchants: [TEST_PUBKEY],
          freeShippingThreshold: 50,
          ui: { picture: "p.png", theme: "green" },
          storefront: { shopSlug: "fresh-farm", productLayout: "grid" },
        }),
      } as any);

      await getCallback()({ darkMode: true, storefrontProductLayout: "list" });

      const template = jest.mocked(signAndPublishEvent).mock
        .calls[0]![1] as any;
      expect(JSON.parse(template.content)).toEqual({
        name: "Fresh Farm",
        merchants: [TEST_PUBKEY],
        freeShippingThreshold: 50,
        ui: { picture: "p.png", theme: "green", darkMode: true },
        storefront: { shopSlug: "fresh-farm", productLayout: "list" },
      });
      expect(fetchShopProfileByPubkeyFromDb).toHaveBeenCalledWith(TEST_PUBKEY, {
        rethrow: true,
      });
    });

    it.each([
      ["an array as content", [1]],
      ["strings as ui and storefront", { ui: "ab", storefront: "cd" }],
      ["arrays as ui and storefront", { ui: [1], storefront: [2] }],
    ])("publishes only the passed fields over %s", async (_, current) => {
      jest.mocked(fetchShopProfileByPubkeyFromDb).mockResolvedValue({
        content: JSON.stringify(current),
      } as any);

      await getCallback()({ darkMode: true, storefrontProductLayout: "list" });

      const template = jest.mocked(signAndPublishEvent).mock
        .calls[0]![1] as any;
      expect(JSON.parse(template.content)).toEqual({
        ui: { darkMode: true },
        storefront: { productLayout: "list" },
      });
    });

    it("publishes nothing when the current shop profile cannot be read", async () => {
      jest
        .mocked(fetchShopProfileByPubkeyFromDb)
        .mockRejectedValueOnce(new Error("db down"));

      const result = await getCallback()({ name: "Shop" });

      expect(result.isError).toBe(true);
      expect(signAndPublishEvent).not.toHaveBeenCalled();
    });

    it("builds a kind:30019 event tagged with the signer's pubkey as d", async () => {
      const tool = getCallback();
      await tool({ name: "Shop" });

      const template = jest.mocked(signAndPublishEvent).mock
        .calls[0]![1] as any;
      expect(template.kind).toBe(30019);
      expect(template.tags).toEqual([["d", TEST_PUBKEY]]);
    });

    it("includes every provided top-level, ui, and storefront field", async () => {
      const tool = getCallback();
      await tool({
        name: "Shop",
        about: "Farm-fresh dairy",
        merchants: ["merchant-1"],
        paymentMethodDiscounts: { bitcoin: 5 },
        freeShippingThreshold: 50,
        freeShippingCurrency: "USD",
        storefrontColorScheme: {
          primary: "#4a7c59",
          secondary: "#000",
          accent: "#fff",
          background: "#fff",
          text: "#000",
        },
        storefrontLandingPageStyle: "hero",
        storefrontFontHeading: "Playfair Display",
        storefrontFontBody: "Inter",
        storefrontSections: [{ id: "s1", type: "hero" }],
        storefrontPages: [
          { id: "p1", title: "About", slug: "about", sections: [] },
        ],
        storefrontFooter: { text: "Thanks for shopping" },
        storefrontNavLinks: [{ label: "Shop", href: "/shop" }],
        showWalletPage: true,
      });

      const template = jest.mocked(signAndPublishEvent).mock
        .calls[0]![1] as any;
      const content = JSON.parse(template.content);
      expect(content).toMatchObject({
        name: "Shop",
        about: "Farm-fresh dairy",
        merchants: ["merchant-1"],
        paymentMethodDiscounts: { bitcoin: 5 },
        freeShippingThreshold: 50,
        freeShippingCurrency: "USD",
      });
      expect(content.storefront).toMatchObject({
        colorScheme: { primary: "#4a7c59" },
        landingPageStyle: "hero",
        fontHeading: "Playfair Display",
        fontBody: "Inter",
        sections: [{ id: "s1", type: "hero" }],
        pages: [{ id: "p1", title: "About", slug: "about", sections: [] }],
        footer: { text: "Thanks for shopping" },
        navLinks: [{ label: "Shop", href: "/shop" }],
        showWalletPage: true,
      });
    });

    it("calls cacheEvent in addition to signAndPublishEvent's own caching", async () => {
      const tool = getCallback();
      await tool({ name: "Shop" });

      expect(cacheEvent).toHaveBeenCalledTimes(1);
    });

    it("returns errorResponse when signAndPublishEvent throws", async () => {
      jest
        .mocked(signAndPublishEvent)
        .mockRejectedValueOnce(new Error("relay down"));
      const tool = getCallback();

      const result = await tool({ name: "Shop" });

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toBe("Failed to set shop profile");
    });

    it("falls back to 'Unknown error' when a non-Error value is thrown", async () => {
      jest.mocked(signAndPublishEvent).mockRejectedValueOnce("raw failure");
      const tool = getCallback();

      const result = await tool({ name: "Shop" });

      expect(textPayload(result).details).toBe("Unknown error");
    });
  });

  describe("register_shop_slug", () => {
    function getCallback() {
      return getTool(
        registerToolsForTest(fullAccessApiKey),
        "register_shop_slug"
      );
    }

    function mockPool() {
      const pool = { query: jest.fn() };
      jest.mocked(getDbPool).mockReturnValue(pool as any);
      return pool;
    }

    it("action='delete' deletes from shop_slugs and custom_domains without slug validation", async () => {
      const pool = mockPool();
      pool.query.mockResolvedValue({ rows: [], rowCount: 0 });
      const tool = getCallback();

      const result = await tool({ action: "delete" });

      expect(pool.query).toHaveBeenNthCalledWith(
        1,
        expect.stringContaining("DELETE FROM shop_slugs"),
        [TEST_PUBKEY]
      );
      expect(pool.query).toHaveBeenNthCalledWith(
        2,
        expect.stringContaining("DELETE FROM custom_domains"),
        [TEST_PUBKEY]
      );
      const payload = textPayload(result);
      expect(payload.deleted).toBe(true);
      expect(payload.pubkey).toBe(TEST_PUBKEY);
    });

    it("rejects when slug is missing and action is not 'delete'", async () => {
      mockPool();
      const tool = getCallback();

      const result = await tool({});

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toBe("Missing slug");
    });

    it.each([
      ["ab", "shorter than 3 characters"],
      ["a".repeat(51), "longer than 50 characters"],
      ["-abc", "starts with a hyphen"],
      ["abc-", "ends with a hyphen"],
      ["ab_c", "contains a disallowed character"],
    ])("rejects an invalid slug '%s' (%s)", async (slug) => {
      mockPool();
      const tool = getCallback();

      const result = await tool({ slug });

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toBe("Invalid slug");
    });

    it("lowercases and trims the slug before validating and storing it", async () => {
      const pool = mockPool();
      pool.query.mockResolvedValueOnce({ rows: [] }); // taken-check
      pool.query.mockResolvedValueOnce({ rows: [] }); // insert
      const tool = getCallback();

      const result = await tool({ slug: "  Fresh-Farm  " });

      const payload = textPayload(result);
      expect(payload.slug).toBe("fresh-farm");
      expect(payload.storefrontUrl).toBe("/shop/fresh-farm");
    });

    it.each([
      "shop",
      "admin",
      "api",
      "www",
      "mail",
      "ftp",
      "app",
      "dashboard",
      "settings",
      "marketplace",
      "login",
      "signup",
      "auth",
      "checkout",
      "orders",
      "cart",
      "help",
      "support",
      "about",
      "contact",
      "blog",
      "news",
      "terms",
      "privacy",
      "legal",
    ])("rejects the reserved slug '%s'", async (slug) => {
      mockPool();
      const tool = getCallback();

      const result = await tool({ slug });

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toBe("Reserved slug");
    });

    it("rejects when the slug is already registered to a different pubkey", async () => {
      const pool = mockPool();
      pool.query.mockResolvedValueOnce({ rows: [{ pubkey: "other-pubkey" }] });
      const tool = getCallback();

      const result = await tool({ slug: "fresh-farm" });

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toBe("Slug taken");
    });

    it("allows re-registering the same slug already owned by this pubkey", async () => {
      const pool = mockPool();
      pool.query.mockResolvedValueOnce({ rows: [] }); // self-exclusion means no match
      pool.query.mockResolvedValueOnce({ rows: [] }); // upsert
      const tool = getCallback();

      const result = await tool({ slug: "fresh-farm" });

      const payload = textPayload(result);
      expect(payload.slug).toBe("fresh-farm");
    });

    it("returns errorResponse when the db query throws", async () => {
      const pool = mockPool();
      pool.query.mockRejectedValueOnce(new Error("db offline"));
      const tool = getCallback();

      const result = await tool({ slug: "fresh-farm" });

      expect(result.isError).toBe(true);
      const payload = textPayload(result);
      expect(payload.error).toBe("Failed to register shop slug");
      expect(payload.details).toBe("db offline");
    });

    it("falls back to 'Unknown error' when a non-Error value is thrown", async () => {
      const pool = mockPool();
      pool.query.mockRejectedValueOnce("raw failure");
      const tool = getCallback();

      const result = await tool({ slug: "fresh-farm" });

      expect(textPayload(result).details).toBe("Unknown error");
    });
  });

  describe("create_product_listing", () => {
    const baseParams = {
      title: "Raw Milk",
      description: "Fresh from the farm",
      price: "10",
      currency: "USD",
    };

    function getCallback() {
      return getTool(
        registerToolsForTest(fullAccessApiKey),
        "create_product_listing"
      );
    }

    it("generates a 16-char hex dTag from the title when dTag is omitted", async () => {
      const tool = getCallback();
      const result = await tool(baseParams);

      const payload = textPayload(result);
      expect(payload.dTag).toMatch(/^[0-9a-f]{16}$/);
    });

    it.each([
      "next friday",
      "31/12/2026",
      "2026-13-01",
      // Date.parse would accept these (non-ISO / rolled-over / wrong year);
      // strict ISO 8601 rejects them (review on #808).
      "1",
      "0",
      "2026-02-30",
      "12/31/2026",
      "2026-02-30T00:00:00Z",
      "2026-02-29", // 2026 is not a leap year
    ])("refuses the expiration %p without publishing", async (expiration) => {
      const tool = getCallback();

      const result = await tool({ ...baseParams, expiration });

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toMatch(/Invalid expiration/i);
      expect(signAndPublishEvent).not.toHaveBeenCalled();
    });

    it.each([
      // a time without a zone is read in the server's timezone (review on #808)
      ["2030-12-31T23:59:59", /no timezone/],
      ["2030-12-31T23:59", /no timezone/],
      // a past expiration publishes a listing that is already expired (review on #808)
      ["2000-01-01", /not in the future/],
      ["0000-01-01", /not in the future/],
      ["2001-06-15T10:00:00+05:30", /not in the future/],
    ])(
      "refuses the expiration %p with a reason and without publishing",
      async (expiration, reason) => {
        const tool = getCallback();

        const result = await tool({ ...baseParams, expiration });

        expect(result.isError).toBe(true);
        expect(textPayload(result).error).toMatch(/Invalid expiration/i);
        expect(textPayload(result).details).toMatch(reason);
        expect(signAndPublishEvent).not.toHaveBeenCalled();
      }
    );

    it.each([
      ["2030-12-31", Date.UTC(2030, 11, 31) / 1000],
      ["2030-12-31T23:59:59+05:30", Date.UTC(2030, 11, 31, 18, 29, 59) / 1000],
      ["2030-12-31T23:59:59-0800", Date.UTC(2031, 0, 1, 7, 59, 59) / 1000],
    ])(
      "publishes %p as the same valid_until on any server timezone",
      async (expiration, expected) => {
        const tool = getCallback();

        const result = await tool({ ...baseParams, expiration });

        expect(result.isError).not.toBe(true);
        const template = jest.mocked(signAndPublishEvent).mock
          .calls[0]![1] as any;
        const validUntil = (template.tags as string[][]).find(
          (t) => t[0] === "valid_until"
        );
        expect(validUntil).toEqual(["valid_until", String(expected)]);
      }
    );

    it("accepts a valid strict-ISO expiration and publishes a numeric valid_until", async () => {
      const tool = getCallback();

      // 2028 is a leap year; Feb 29 is a real day.
      const result = await tool({
        ...baseParams,
        expiration: "2028-02-29T12:00:00Z",
      });

      expect(result.isError).not.toBe(true);
      const template = jest.mocked(signAndPublishEvent).mock
        .calls[0]![1] as any;
      const validUntil = (template.tags as string[][]).find(
        (t) => t[0] === "valid_until"
      );
      expect(validUntil).toBeDefined();
      expect(Number.isNaN(Number(validUntil![1]))).toBe(false);
    });

    it("uses the provided dTag when given", async () => {
      const tool = getCallback();
      const result = await tool({ ...baseParams, dTag: "custom-tag" });

      expect(textPayload(result).dTag).toBe("custom-tag");
    });

    it("builds tags for every provided optional field", async () => {
      const tool = getCallback();
      await tool({
        ...baseParams,
        images: ["img1", "img2"],
        categories: ["dairy"],
        quantity: "5",
        sizes: [{ size: "S", quantity: "2" }],
        volumes: [{ volume: "1L", price: "5" }],
        bulk: [{ units: "10", price: "40" }],
        condition: "new",
        status: "active",
        expiration: "2030-01-01T00:00:00.000Z",
        pickupLocations: [" 123 Farm Rd "],
        weights: [{ weight: "1lb", price: "12" }],
        herdshareAgreement: "https://example.com/agreement",
        requiredCustomerInfo: ["phone"],
        subscriptionEnabled: true,
        subscriptionDiscount: 10,
        subscriptionFrequencies: ["weekly"],
      });

      const template = jest.mocked(signAndPublishEvent).mock
        .calls[0]![1] as any;
      const tags = template.tags as string[][];

      expect(tags).toEqual(
        expect.arrayContaining([
          ["image", "img1"],
          ["image", "img2"],
          ["t", "dairy"],
          ["t", "MilkMarket"],
          ["quantity", "5"],
          ["size", "S", "2"],
          ["volume", "1L", "5"],
          ["bulk", "10", "40"],
          ["condition", "new"],
          ["status", "active"],
          ["valid_until", "1893456000"],
          ["pickup_location", "123 Farm Rd"],
          ["weight", "1lb", "12"],
          ["herdshare_agreement", "https://example.com/agreement"],
          ["required_customer_info", "phone"],
          ["subscription", "true"],
          ["subscription_discount", "10"],
          ["subscription_frequency", "weekly"],
        ])
      );
    });

    it("publishes subscription and customer info fields the site can read back", async () => {
      const tool = getCallback();
      await tool({
        ...baseParams,
        requiredCustomerInfo: ["name", "phone"],
        subscriptionEnabled: true,
        subscriptionDiscount: 10,
        subscriptionFrequencies: ["weekly", "monthly"],
      });

      const listing = parseProductEvent(
        jest.mocked(signAndPublishEvent).mock.calls[0]![1] as any
      );
      expect(listing.subscription).toEqual({
        enabled: true,
        discount: 10,
        frequencies: ["weekly", "monthly"],
      });
      expect(listing.required).toBe("name, phone");
    });

    it("always appends the MilkMarket category tag even when no categories are given", async () => {
      const tool = getCallback();
      await tool(baseParams);

      const template = jest.mocked(signAndPublishEvent).mock
        .calls[0]![1] as any;
      expect(template.tags).toEqual(
        expect.arrayContaining([["t", "MilkMarket"]])
      );
    });

    it("publishes the main listing, then fire-and-forgets NIP-89 recommendation and handler events", async () => {
      const tool = getCallback();
      await tool(baseParams);

      expect(signAndPublishEvent).toHaveBeenCalledTimes(3);
      const kinds = jest
        .mocked(signAndPublishEvent)
        .mock.calls.map((call) => (call[1] as any).kind);
      expect(kinds).toEqual([30402, 31989, 31990]);

      const handlerCall = jest
        .mocked(signAndPublishEvent)
        .mock.calls.find((call) => (call[1] as any).kind === 31990);
      expect(handlerCall).toBeDefined();
      const webTags = (handlerCall![1] as any).tags.filter(
        (t: string[]) => t[0] === "web"
      );
      expect(webTags[0][1]).toContain("https://shopstr.market");
    });

    it("uses process.env.NEXT_PUBLIC_BASE_URL for NIP-89 handler if defined, defaulting to https://shopstr.market", async () => {
      const originalEnv = process.env.NEXT_PUBLIC_BASE_URL;
      try {
        process.env.NEXT_PUBLIC_BASE_URL = "https://custom.shopstr.market";
        const tool = getCallback();
        await tool(baseParams);

        const handlerCall = jest
          .mocked(signAndPublishEvent)
          .mock.calls.find((call) => (call[1] as any).kind === 31990);
        expect(handlerCall).toBeDefined();
        const webTags = (handlerCall![1] as any).tags.filter(
          (t: string[]) => t[0] === "web"
        );
        expect(webTags[0][1]).toContain("https://custom.shopstr.market");
      } finally {
        process.env.NEXT_PUBLIC_BASE_URL = originalEnv;
      }
    });

    it("does not fail the tool call when the fire-and-forget rec/handler publishes reject", async () => {
      jest
        .mocked(signAndPublishEvent)
        .mockImplementationOnce(async (_signer: any, template: any) => ({
          ...template,
          id: "main-id",
          pubkey: TEST_PUBKEY,
          sig: "mock-sig",
        }))
        .mockRejectedValueOnce(new Error("rec publish failed"))
        .mockRejectedValueOnce(new Error("handler publish failed"));
      const tool = getCallback();

      const result = await tool(baseParams);

      const payload = textPayload(result);
      expect(payload.success).toBe(true);
      expect(payload.eventId).toBe("main-id");
    });

    it("returns errorResponse when the main listing publish throws", async () => {
      jest
        .mocked(signAndPublishEvent)
        .mockRejectedValueOnce(new Error("relay down"));
      const tool = getCallback();

      const result = await tool(baseParams);

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toBe(
        "Failed to create product listing"
      );
    });

    it("falls back to 'Unknown error' when a non-Error value is thrown", async () => {
      jest.mocked(signAndPublishEvent).mockRejectedValueOnce("raw failure");
      const tool = getCallback();

      const result = await tool(baseParams);

      expect(textPayload(result).details).toBe("Unknown error");
    });
  });

  it.each(["create_product_listing", "update_product_listing"])(
    "%s refuses prices and shipping values the site cannot read",
    (name) => {
      getTool(registerToolsForTest(fullAccessApiKey), name);
      const schema = z.object(toolRegistry.get(name)!.options.inputSchema);
      const accepts = (fields: Record<string, string>) =>
        schema.safeParse({
          dTag: "t",
          title: "Raw Milk",
          description: "Fresh",
          price: "10",
          currency: "USD",
          ...fields,
        }).success;

      expect(
        accepts({ shippingOption: "Added Cost", shippingCost: "4.50" })
      ).toBe(true);
      expect(accepts({ shippingOption: "free" })).toBe(false);
      expect(accepts({ shippingCost: "$5" })).toBe(false);
      expect(accepts({ price: "10 USD" })).toBe(false);
    }
  );

  it.each(["create_product_listing", "update_product_listing"])(
    "%s refuses prices the seller form refuses",
    (name) => {
      getTool(registerToolsForTest(fullAccessApiKey), name);
      const schema = z.object(toolRegistry.get(name)!.options.inputSchema);
      const accepts = (fields: Record<string, unknown>) =>
        schema.safeParse({
          dTag: "t",
          title: "Raw Milk",
          description: "Fresh",
          price: "10",
          currency: "USD",
          ...fields,
        }).success;

      expect(accepts({ price: "1" })).toBe(true);
      expect(accepts({ volumes: [{ volume: "1 L", price: "1" }] })).toBe(true);
      expect(accepts({ weights: [{ weight: "1 lb", price: "1" }] })).toBe(true);

      for (const price of ["0", "0.5", "0.99"]) {
        expect(accepts({ price })).toBe(false);
        expect(accepts({ volumes: [{ volume: "1 L", price }] })).toBe(false);
        expect(accepts({ weights: [{ weight: "1 lb", price }] })).toBe(false);
      }
      for (const price of ["$5", ""]) {
        expect(accepts({ volumes: [{ volume: "1 L", price }] })).toBe(false);
        expect(accepts({ weights: [{ weight: "1 lb", price }] })).toBe(false);
      }

      expect(accepts({ bulk: [{ units: "5", price: "0.5" }] })).toBe(true);
      expect(accepts({ bulk: [{ units: "5", price: "0" }] })).toBe(false);
      expect(accepts({ bulk: [{ units: "5", price: "$40" }] })).toBe(false);
      expect(accepts({ bulk: [{ units: "0", price: "40" }] })).toBe(false);
      expect(accepts({ bulk: [{ units: "2.5", price: "40" }] })).toBe(false);
    }
  );

  describe("update_product_listing", () => {
    function getCallback() {
      return getTool(
        registerToolsForTest(fullAccessApiKey),
        "update_product_listing"
      );
    }

    it("refuses an unparseable expiration without publishing", async () => {
      const tool = getCallback();

      const result = await tool({
        dTag: "existing-tag",
        expiration: "next friday",
      });

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toMatch(/Invalid expiration/i);
      expect(signAndPublishEvent).not.toHaveBeenCalled();
    });

    it.each([
      ["2000-01-01", /not in the future/],
      ["2030-12-31T23:59:59", /no timezone/],
    ])(
      "refuses the update expiration %p without publishing",
      async (expiration, reason) => {
        const tool = getCallback();

        const result = await tool({ dTag: "existing-tag", expiration });

        expect(result.isError).toBe(true);
        expect(textPayload(result).details).toMatch(reason);
        expect(signAndPublishEvent).not.toHaveBeenCalled();
      }
    );

    const listing = {
      content: "Fresh from the farm",
      tags: [
        ["d", "milk"],
        ["title", "Raw milk"],
        ["summary", "Fresh from the farm"],
        ["price", "12", "USD"],
        ["image", "https://example.com/milk.jpg"],
        ["shipping", "Added Cost", "5", "USD"],
        ["t", "dairy"],
      ],
    };

    async function publishedUpdate(
      args: Record<string, unknown>,
      tags = listing.tags
    ) {
      jest
        .mocked(fetchProductByDTagAndPubkey)
        .mockResolvedValueOnce({ ...listing, tags } as any);
      await getCallback()({ dTag: "milk", ...args });
      return jest.mocked(signAndPublishEvent).mock.calls[0]![1] as any;
    }

    it("keeps the fields that were not passed", async () => {
      const template = await publishedUpdate({ price: "15" });

      expect(template.content).toBe("Fresh from the farm");
      expect(template.tags).toEqual(
        expect.arrayContaining([
          ["title", "Raw milk"],
          ["price", "15", "USD"],
          ["image", "https://example.com/milk.jpg"],
          ["shipping", "Added Cost", "5", "USD"],
          ["t", "dairy"],
        ])
      );
      expect(
        (template.tags as string[][]).filter((t) => t[0] === "price")
      ).toHaveLength(1);
    });

    it("uses the listing currency when adding shipping for the first time", async () => {
      const template = await publishedUpdate(
        { shippingOption: "Added Cost", shippingCost: "5" },
        listing.tags.filter(([name]) => name !== "shipping")
      );

      expect(parseProductEvent(template).pricing).toMatchObject({
        shippingType: "Added Cost",
        shippingCost: 5,
        totalEstimate: 17,
      });
      expect(template.tags).toContainEqual([
        "shipping",
        "Added Cost",
        "5",
        "USD",
      ]);
    });

    it("keeps an existing shipping currency when only the fee changes", async () => {
      const template = await publishedUpdate({ shippingCost: "6" }, [
        ["d", "milk"],
        ["price", "12", "USD"],
        ["shipping", "Added Cost", "5", "CAD"],
      ]);

      expect(template.tags).toContainEqual([
        "shipping",
        "Added Cost",
        "6",
        "CAD",
      ]);
    });

    it("replaces a list field, including with an empty list", async () => {
      const template = await publishedUpdate({
        images: [],
        shippingOption: "Free",
      });
      const names = (template.tags as string[][]).map((t) => t[0]);

      expect(names).not.toContain("image");
      expect(template.tags).toEqual(
        expect.arrayContaining([["shipping", "Free", "0", "USD"]])
      );
    });

    it("drops a carried-over Gamma stock tag when updating quantity, and keeps it otherwise", async () => {
      for (const [oldStock, newQuantity] of [
        ["0", "10"],
        ["50", "2"],
      ]) {
        jest.mocked(signAndPublishEvent).mockClear();
        jest.mocked(fetchProductByDTagAndPubkey).mockResolvedValueOnce({
          ...listing,
          tags: [...listing.tags, ["stock", oldStock]],
        } as never);
        const result = await getCallback()({
          dTag: "milk",
          quantity: newQuantity,
        });
        expect(textPayload(result).updated).toBe(true);
        const template = jest.mocked(signAndPublishEvent).mock.calls[0]![1] as {
          tags: string[][];
        };
        expect(template.tags.some(([name]) => name === "stock")).toBe(false);
        expect(template.tags).toEqual(
          expect.arrayContaining([["quantity", newQuantity]])
        );
      }

      jest.mocked(signAndPublishEvent).mockClear();
      jest.mocked(fetchProductByDTagAndPubkey).mockResolvedValueOnce({
        ...listing,
        tags: [...listing.tags, ["stock", "5"]],
      } as never);
      await getCallback()({ dTag: "milk", price: "15" });
      const unchangedStockTemplate = jest.mocked(signAndPublishEvent).mock
        .calls[0]![1] as { tags: string[][] };
      expect(unchangedStockTemplate.tags).toEqual(
        expect.arrayContaining([["stock", "5"]])
      );
    });

    it("refuses a d-tag it cannot find, without publishing", async () => {
      jest.mocked(fetchProductByDTagAndPubkey).mockResolvedValueOnce(null);

      const result = await getCallback()({ dTag: "missing", price: "1" });

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toBe("Listing not found");
      expect(signAndPublishEvent).not.toHaveBeenCalled();
    });

    it("keeps other content warnings when updating an age-restricted listing", async () => {
      const template = await publishedUpdate(
        { price: "15", ageRestriction: 21 },
        [
          ...listing.tags,
          ["content-warning", "age-restricted"],
          ["content-warning", "weapons"],
          ["L", "content-warning"],
          ["l", "weapons", "content-warning"],
          ["age-restriction", "21"],
        ]
      );

      expect(template.tags).toEqual(
        expect.arrayContaining([
          ["content-warning", "age-restricted"],
          ["content-warning", "weapons"],
          ["L", "content-warning"],
          ["l", "weapons", "content-warning"],
          ["age-restriction", "21"],
        ])
      );
    });

    it("clears a 21+ l content-warning label when ageRestriction is null", async () => {
      const template = await publishedUpdate({ ageRestriction: null }, [
        ...listing.tags,
        ["L", "content-warning"],
        ["l", "21", "content-warning"],
      ]);

      expect(template.tags).not.toEqual(
        expect.arrayContaining([["l", "21", "content-warning"]])
      );
      expect(parseProductEvent(template).ageRestriction).toBeUndefined();
    });

    it("replaces a 21+ l content-warning label when switching to 18+", async () => {
      const template = await publishedUpdate({ ageRestriction: 18 }, [
        ...listing.tags,
        ["l", "21", "content-warning"],
        ["content-warning", "weapons"],
      ]);

      expect(template.tags).not.toEqual(
        expect.arrayContaining([["l", "21", "content-warning"]])
      );
      expect(template.tags).toEqual(
        expect.arrayContaining([
          ["content-warning", "age-restricted"],
          ["content-warning", "weapons"],
          ["age-restriction", "18"],
        ])
      );
      expect(parseProductEvent(template).ageRestriction).toBe(18);
    });

    it("always includes the d tag even when no other fields are provided", async () => {
      const tool = getCallback();
      const result = await tool({ dTag: "existing-tag" });

      const template = jest.mocked(signAndPublishEvent).mock
        .calls[0]![1] as any;
      expect(template.tags).toEqual(
        expect.arrayContaining([["d", "existing-tag"]])
      );
      expect(textPayload(result).updated).toBe(true);
    });

    it("only includes the shipping tag when shippingOption is provided", async () => {
      const tool = getCallback();
      await tool({ dTag: "t", shippingOption: "Free" });

      const template = jest.mocked(signAndPublishEvent).mock
        .calls[0]![1] as any;
      expect(template.tags).toEqual(
        expect.arrayContaining([["shipping", "Free", "0", ""]])
      );
    });

    it("does not include a shipping tag when shippingOption is omitted", async () => {
      const tool = getCallback();
      await tool({ dTag: "t", price: "5", currency: "USD" });

      const template = jest.mocked(signAndPublishEvent).mock
        .calls[0]![1] as any;
      expect(
        (template.tags as string[][]).some((t) => t[0] === "shipping")
      ).toBe(false);
    });

    it("only includes the price tag when both price and currency are provided", async () => {
      const tool = getCallback();
      await tool({ dTag: "t", price: "5" });

      const template = jest.mocked(signAndPublishEvent).mock
        .calls[0]![1] as any;
      expect((template.tags as string[][]).some((t) => t[0] === "price")).toBe(
        false
      );
    });

    it("appends the MilkMarket tag only when categories are provided", async () => {
      const tool = getCallback();
      await tool({ dTag: "no-categories" });
      await tool({ dTag: "with-categories", categories: ["dairy"] });

      const withoutCategories = jest.mocked(signAndPublishEvent).mock
        .calls[0]![1] as any;
      const withCategories = jest.mocked(signAndPublishEvent).mock
        .calls[1]![1] as any;

      expect(
        (withoutCategories.tags as string[][]).some((t) => t[0] === "t")
      ).toBe(false);
      expect(withCategories.tags).toEqual(
        expect.arrayContaining([
          ["t", "dairy"],
          ["t", "MilkMarket"],
        ])
      );
    });

    it("builds tags for every other provided optional field", async () => {
      const tool = getCallback();
      await tool({
        dTag: "existing-tag",
        title: "Raw Milk",
        description: "Fresh from the farm",
        location: "Vermont",
        images: ["img1"],
        quantity: "5",
        condition: "new",
        status: "active",
        sizes: [{ size: "S", quantity: "2" }],
        volumes: [{ volume: "1L", price: "5" }],
        bulk: [{ units: "10", price: "40" }],
        pickupLocations: [" 123 Farm Rd "],
        expiration: "2030-01-01T00:00:00.000Z",
        weights: [{ weight: "1lb", price: "12" }],
        herdshareAgreement: "https://example.com/agreement",
        requiredCustomerInfo: ["phone"],
        subscriptionEnabled: true,
        subscriptionDiscount: 10,
        subscriptionFrequencies: ["weekly"],
      });

      const template = jest.mocked(signAndPublishEvent).mock
        .calls[0]![1] as any;
      expect(template.tags).toEqual(
        expect.arrayContaining([
          ["alt", "Product listing: Raw Milk"],
          ["title", "Raw Milk"],
          ["summary", "Fresh from the farm"],
          ["location", "Vermont"],
          ["image", "img1"],
          ["quantity", "5"],
          ["condition", "new"],
          ["status", "active"],
          ["size", "S", "2"],
          ["volume", "1L", "5"],
          ["bulk", "10", "40"],
          ["pickup_location", "123 Farm Rd"],
          ["valid_until", "1893456000"],
          ["weight", "1lb", "12"],
          ["herdshare_agreement", "https://example.com/agreement"],
          ["required_customer_info", "phone"],
          ["subscription", "true"],
          ["subscription_discount", "10"],
          ["subscription_frequency", "weekly"],
        ])
      );
      expect(template.content).toBe("Fresh from the farm");
    });

    it("replaces the old subscription and required tags", async () => {
      jest.mocked(fetchProductByDTagAndPubkey).mockResolvedValueOnce({
        tags: [
          ["d", "t"],
          ["required", "email"],
          ["subscription_enabled", "false"],
          ["subscription_frequency", "weekly"],
        ],
        content: "",
      } as any);
      const tool = getCallback();
      await tool({
        dTag: "t",
        requiredCustomerInfo: ["name", "phone"],
        subscriptionEnabled: true,
      });

      const template = jest.mocked(signAndPublishEvent).mock
        .calls[0]![1] as any;
      const names = (template.tags as string[][]).map((tag) => tag[0]);
      expect(names).not.toContain("subscription_enabled");
      const listing = parseProductEvent(template);
      expect(listing.required).toBe("name, phone");
      expect(listing.subscription).toEqual({
        enabled: true,
        frequencies: ["weekly"],
      });
    });

    describe("listings published by the earlier tools", () => {
      const oldListing = {
        tags: [
          ["d", "t"],
          ["subscription_enabled", "true"],
          ["subscription_frequency", "weekly"],
          ["subscription_frequency", "monthly"],
          ["required_customer_info", "name"],
          ["required_customer_info", "phone"],
        ],
        content: "",
      } as any;

      async function updateWith(params: Record<string, unknown>) {
        jest
          .mocked(fetchProductByDTagAndPubkey)
          .mockResolvedValueOnce(oldListing);
        await getCallback()({ dTag: "t", ...params });
        return parseProductEvent(
          jest.mocked(signAndPublishEvent).mock.calls[0]![1] as any
        );
      }

      it("keeps every old frequency when only subscriptionEnabled is sent", async () => {
        const listing = await updateWith({ subscriptionEnabled: true });

        expect(listing.subscription).toEqual({
          enabled: true,
          frequencies: ["weekly", "monthly"],
        });
      });

      it("keeps the subscription on when only the frequencies are sent", async () => {
        const listing = await updateWith({
          subscriptionFrequencies: ["monthly"],
        });

        expect(listing.subscription).toEqual({
          enabled: true,
          frequencies: ["monthly"],
        });
      });

      it("keeps every required field when only the title changes", async () => {
        const listing = await updateWith({ title: "New title" });

        expect(listing.required).toBe("name, phone");
        expect(listing.subscription.frequencies).toEqual(["weekly", "monthly"]);
      });
    });

    it("refuses a shipping cost for a stored shipping type the site cannot read", async () => {
      jest.mocked(fetchProductByDTagAndPubkey).mockResolvedValueOnce({
        tags: [
          ["d", "t"],
          ["shipping", "free", "0", "USD"],
        ],
        content: "",
      } as any);

      const result = await getCallback()({ dTag: "t", shippingCost: "5" });

      expect(result.isError).toBe(true);
      expect(textPayload(result).details).toMatch(/free.*shippingOption/);
      expect(signAndPublishEvent).not.toHaveBeenCalled();
    });

    it("returns errorResponse when signAndPublishEvent throws", async () => {
      jest
        .mocked(signAndPublishEvent)
        .mockRejectedValueOnce(new Error("relay down"));
      const tool = getCallback();

      const result = await tool({ dTag: "t" });

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toBe(
        "Failed to update product listing"
      );
    });

    it("falls back to 'Unknown error' when a non-Error value is thrown", async () => {
      jest.mocked(signAndPublishEvent).mockRejectedValueOnce("raw failure");
      const tool = getCallback();

      const result = await tool({ dTag: "t" });

      expect(textPayload(result).details).toBe("Unknown error");
    });
  });

  describe("delete_listing", () => {
    function getCallback() {
      return getTool(registerToolsForTest(fullAccessApiKey), "delete_listing");
    }

    it("builds one e tag per eventId and defaults content to 'Deletion request'", async () => {
      const tool = getCallback();
      const result = await tool({ eventIds: ["id1", "id2"] });

      const template = jest.mocked(signAndPublishEvent).mock
        .calls[0]![1] as any;
      expect(template.kind).toBe(5);
      expect(template.tags).toEqual([
        ["e", "id1"],
        ["e", "id2"],
      ]);
      expect(template.content).toBe("Deletion request");
      expect(textPayload(result).deletedEventIds).toEqual(["id1", "id2"]);
    });

    it("adds a and k tags for the author's own listings and caches durably", async () => {
      jest.mocked(fetchProductByIdFromDb).mockResolvedValueOnce({
        id: "id1",
        pubkey: TEST_PUBKEY,
        kind: 30402,
        created_at: 1,
        content: "",
        sig: "sig",
        tags: [["d", "my-listing"]],
      });
      const tool = getCallback();
      await tool({ eventIds: ["id1"] });

      const call = jest.mocked(signAndPublishEvent).mock.calls[0]!;
      expect((call[1] as any).tags).toEqual([
        ["e", "id1"],
        ["a", `30402:${TEST_PUBKEY}:my-listing`],
        ["k", "30402"],
      ]);
      expect(call[3]).toEqual({ requireDurableCache: true });
    });

    it("does not add a or k tags for listings owned by someone else", async () => {
      jest.mocked(fetchProductByIdFromDb).mockResolvedValueOnce({
        id: "id1",
        pubkey: "other",
        kind: 30402,
        created_at: 1,
        content: "",
        sig: "sig",
        tags: [["d", "their-listing"]],
      });
      const tool = getCallback();
      await tool({ eventIds: ["id1"] });

      const template = jest.mocked(signAndPublishEvent).mock
        .calls[0]![1] as any;
      expect(template.tags).toEqual([["e", "id1"]]);
    });

    it("uses the provided reason as content when given", async () => {
      const tool = getCallback();
      await tool({ eventIds: ["id1"], reason: "duplicate listing" });

      const template = jest.mocked(signAndPublishEvent).mock
        .calls[0]![1] as any;
      expect(template.content).toBe("duplicate listing");
    });

    it("returns errorResponse when signAndPublishEvent throws", async () => {
      jest
        .mocked(signAndPublishEvent)
        .mockRejectedValueOnce(new Error("relay down"));
      const tool = getCallback();

      const result = await tool({ eventIds: ["id1"] });

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toBe("Failed to delete listing");
    });

    it("falls back to 'Unknown error' when a non-Error value is thrown", async () => {
      jest.mocked(signAndPublishEvent).mockRejectedValueOnce("raw failure");
      const tool = getCallback();

      const result = await tool({ eventIds: ["id1"] });

      expect(textPayload(result).details).toBe("Unknown error");
    });
  });

  describe("publish_review", () => {
    function getCallback() {
      return getTool(registerToolsForTest(fullAccessApiKey), "publish_review");
    }

    const PRODUCT_SELLER = "seller-pubkey";

    beforeEach(() => {
      jest.mocked(fetchProductByIdFromDb).mockResolvedValue({
        id: "prod-1",
        pubkey: PRODUCT_SELLER,
        created_at: 1_700_000_000,
        kind: 30402,
        tags: [["d", "listing-d"]],
        content: "",
        sig: "sig",
      });
    });

    // clearAllMocks keeps implementations, so drop the default product here.
    afterEach(() => {
      jest.mocked(fetchProductByIdFromDb).mockReset();
    });

    it("rejects when neither productId nor sellerPubkey is provided", async () => {
      const tool = getCallback();
      const result = await tool({ content: "great!" });

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toBe("Missing target");
      expect(signAndPublishEvent).not.toHaveBeenCalled();
    });

    it("addresses a product review to the listing, the way the Shopstr app reads it", async () => {
      const tool = getCallback();
      const result = await tool({ content: "great!", productId: "prod-1" });

      expect(fetchProductByIdFromDb).toHaveBeenCalledWith("prod-1", {
        rethrow: true,
      });
      const template = jest.mocked(signAndPublishEvent).mock
        .calls[0]![1] as any;
      expect(template.tags.slice(0, 3)).toEqual([
        ["d", `a:30402:${PRODUCT_SELLER}:listing-d`],
        ["e", "prod-1"],
        ["p", PRODUCT_SELLER],
      ]);
      expect(textPayload(result).review.dTag).toBe(
        `a:30402:${PRODUCT_SELLER}:listing-d`
      );
    });

    it("returns 'Product not found' without publishing when the product is not cached", async () => {
      jest.mocked(fetchProductByIdFromDb).mockResolvedValueOnce(null);
      const tool = getCallback();

      const result = await tool({ content: "great!", productId: "missing" });

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toBe("Product not found");
      expect(signAndPublishEvent).not.toHaveBeenCalled();
    });

    it("returns 'Product not found' when the event is not a kind 30402 listing with a d tag", async () => {
      jest.mocked(fetchProductByIdFromDb).mockResolvedValueOnce({
        id: "prod-1",
        pubkey: PRODUCT_SELLER,
        created_at: 1_700_000_000,
        kind: 30402,
        tags: [],
        content: "",
        sig: "sig",
      });
      const tool = getCallback();

      const result = await tool({ content: "great!", productId: "prod-1" });

      expect(textPayload(result).error).toBe("Product not found");
      expect(signAndPublishEvent).not.toHaveBeenCalled();
    });

    it("rejects a sellerPubkey that is not the seller of productId", async () => {
      const tool = getCallback();

      const result = await tool({
        content: "great!",
        productId: "prod-1",
        sellerPubkey: "someone-else",
      });

      expect(textPayload(result).error).toBe("Seller mismatch");
      expect(signAndPublishEvent).not.toHaveBeenCalled();
    });

    it("returns errorResponse when the product lookup fails", async () => {
      jest
        .mocked(fetchProductByIdFromDb)
        .mockRejectedValueOnce(new Error("Failed to fetch product by id"));
      const tool = getCallback();

      const result = await tool({ content: "great!", productId: "prod-1" });

      expect(textPayload(result).error).toBe("Failed to publish review");
      expect(signAndPublishEvent).not.toHaveBeenCalled();
    });

    it("builds dTag as '<pubkey>:<sellerPubkey>' and tags the seller when only sellerPubkey is given", async () => {
      const tool = getCallback();
      await tool({ content: "great!", sellerPubkey: "seller-1" });

      const template = jest.mocked(signAndPublishEvent).mock
        .calls[0]![1] as any;
      expect(template.tags).toEqual(
        expect.arrayContaining([
          ["d", `${TEST_PUBKEY}:seller-1`],
          ["p", "seller-1"],
        ])
      );
    });

    it("builds one rating tag per rating entry", async () => {
      const tool = getCallback();
      await tool({
        content: "great!",
        productId: "prod-1",
        ratings: [
          { category: "quality", value: 1 },
          { category: "shipping", value: 0.5 },
        ],
      });

      const template = jest.mocked(signAndPublishEvent).mock
        .calls[0]![1] as any;
      expect(template.tags).toEqual(
        expect.arrayContaining([
          ["rating", "1", "quality"],
          ["rating", "0.5", "shipping"],
        ])
      );
      expect(template.kind).toBe(31555);
      expect(template.content).toBe("great!");
    });

    it("only accepts rating values from 0 to 1", () => {
      getCallback();
      const schema = z.object(
        toolRegistry.get("publish_review")!.options.inputSchema
      );
      const parse = (value: number) =>
        schema.safeParse({
          content: "ok",
          productId: "prod-1",
          ratings: [{ category: "thumb", value }],
        }).success;

      expect([0, 0.5, 1].map(parse)).toEqual([true, true, true]);
      expect([-1, 1.5, 2, 5].map(parse)).toEqual([false, false, false, false]);
    });

    it("calls cacheEvent in addition to signAndPublishEvent", async () => {
      const tool = getCallback();
      await tool({ content: "great!", productId: "prod-1" });

      expect(cacheEvent).toHaveBeenCalledTimes(1);
    });

    it("returns errorResponse when signAndPublishEvent throws", async () => {
      jest
        .mocked(signAndPublishEvent)
        .mockRejectedValueOnce(new Error("relay down"));
      const tool = getCallback();

      const result = await tool({ content: "great!", productId: "prod-1" });

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toBe("Failed to publish review");
    });

    it("falls back to 'Unknown error' when a non-Error value is thrown", async () => {
      jest.mocked(signAndPublishEvent).mockRejectedValueOnce("raw failure");
      const tool = getCallback();

      const result = await tool({ content: "great!", productId: "prod-1" });

      expect(textPayload(result).details).toBe("Unknown error");
    });
  });
});

describe("registerWriteTools — (community & messaging)", () => {
  const PHASE_2_SIGNER_TOOLS = [
    "create_community_post",
    "send_direct_message",
    "update_order_address",
    "send_shipping_update",
    "update_order_status",
    "list_messages",
  ];

  beforeEach(() => {
    jest
      .mocked(getDefaultRelays)
      .mockReturnValue(["wss://relay.damus.io", "wss://nos.lol"]);
    jest.mocked(withBlastr).mockImplementation((relays: string[]) => relays);

    let wrapCallCount = 0;
    jest
      .mocked(createGiftWrapEvent)
      .mockImplementation(async (_content: string, recipientPubkey: string) => {
        wrapCallCount += 1;
        return {
          id: `wrap-${wrapCallCount}`,
          kind: 1059,
          pubkey: "ephemeral-wrap-pubkey",
          content: "wrapped",
          tags: [["p", recipientPubkey]],
          sig: "wrap-sig",
          created_at: 0,
        } as any;
      });

    mockRelayManagerMethods.publish.mockResolvedValue(1);
    mockRelayManagerMethods.close.mockReturnValue(undefined);
    mockRelayManagerMethods.getRelayUrls.mockReturnValue([]);

    jest.mocked(getMcpOrder).mockResolvedValue(null);
    jest.mocked(updateMcpOrderStatus).mockResolvedValue(null);
    jest.mocked(updateMcpOrderAddress).mockResolvedValue(null);
    jest.mocked(fetchAllMessagesFromDb).mockResolvedValue([]);
  });

  describe.each(PHASE_2_SIGNER_TOOLS)("%s — shared guards", (toolName) => {
    it("returns a permission error when apiKey.permissions is not full_access", async () => {
      const callbacks = registerToolsForTest(readOnlyApiKey);
      const tool = getTool(callbacks, toolName);

      const result = await tool({});

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toMatch(/Insufficient permissions/i);
      expect(getAgentSigner).not.toHaveBeenCalled();
    });

    it("returns a no-signer error when getAgentSigner resolves null", async () => {
      jest.mocked(getAgentSigner).mockResolvedValueOnce(null);
      const callbacks = registerToolsForTest(fullAccessApiKey);
      const tool = getTool(callbacks, toolName);

      const result = await tool({});

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toMatch(/No signing key configured/i);
    });
  });

  describe("create_community_post", () => {
    const communityId = "34550:community-owner-pubkey:my-community";

    function getCallback() {
      return getTool(
        registerToolsForTest(fullAccessApiKey),
        "create_community_post"
      );
    }

    it("builds top-level post tags with lowercase a/p/k referencing the community itself", async () => {
      const tool = getCallback();
      await tool({
        content: "Hello community",
        communityId,
        communityPubkey: "community-owner-pubkey",
      });

      const template = jest.mocked(signAndPublishEvent).mock
        .calls[0]![1] as any;
      expect(template.kind).toBe(1111);
      expect(template.tags).toEqual([
        ["A", communityId],
        ["P", "community-owner-pubkey"],
        ["K", "34550"],
        ["a", communityId],
        ["p", "community-owner-pubkey"],
        ["k", "34550"],
      ]);
    });

    it("builds reply tags referencing the parent event when parentEventId is given", async () => {
      const tool = getCallback();
      await tool({
        content: "A reply",
        communityId,
        communityPubkey: "community-owner-pubkey",
        parentEventId: "parent-event-id",
        parentPubkey: "parent-author-pubkey",
        parentKind: 1111,
      });

      const template = jest.mocked(signAndPublishEvent).mock
        .calls[0]![1] as any;
      expect(template.tags).toEqual([
        ["A", communityId],
        ["P", "community-owner-pubkey"],
        ["K", "34550"],
        ["a", communityId],
        ["e", "parent-event-id", ""],
        ["p", "parent-author-pubkey", ""],
        ["k", "1111"],
      ]);
    });

    it("omits parent p/k tags when parentPubkey/parentKind are not provided, even for a reply", async () => {
      const tool = getCallback();
      await tool({
        content: "A reply",
        communityId,
        communityPubkey: "community-owner-pubkey",
        parentEventId: "parent-event-id",
      });

      const template = jest.mocked(signAndPublishEvent).mock
        .calls[0]![1] as any;
      expect(template.tags).toEqual([
        ["A", communityId],
        ["P", "community-owner-pubkey"],
        ["K", "34550"],
        ["a", communityId],
        ["e", "parent-event-id", ""],
      ]);
    });

    it("sets isReply true only when parentEventId was provided", async () => {
      const tool = getCallback();

      const topLevel = await tool({
        content: "Hello",
        communityId,
        communityPubkey: "community-owner-pubkey",
      });
      expect(textPayload(topLevel).isReply).toBe(false);

      const reply = await tool({
        content: "Reply",
        communityId,
        communityPubkey: "community-owner-pubkey",
        parentEventId: "parent-event-id",
      });
      expect(textPayload(reply).isReply).toBe(true);
    });

    it("calls cacheEvent in addition to signAndPublishEvent", async () => {
      const tool = getCallback();
      await tool({
        content: "Hello",
        communityId,
        communityPubkey: "community-owner-pubkey",
      });

      expect(cacheEvent).toHaveBeenCalledTimes(1);
    });

    it("returns errorResponse when signAndPublishEvent throws", async () => {
      jest
        .mocked(signAndPublishEvent)
        .mockRejectedValueOnce(new Error("relay down"));
      const tool = getCallback();

      const result = await tool({
        content: "Hello",
        communityId,
        communityPubkey: "community-owner-pubkey",
      });

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toBe("Failed to create community post");
    });

    it("falls back to 'Unknown error' when a non-Error value is thrown", async () => {
      jest.mocked(signAndPublishEvent).mockRejectedValueOnce("raw failure");
      const tool = getCallback();

      const result = await tool({
        content: "Hello",
        communityId,
        communityPubkey: "community-owner-pubkey",
      });

      expect(textPayload(result).details).toBe("Unknown error");
    });
  });

  describe("send_direct_message", () => {
    function getCallback() {
      return getTool(
        registerToolsForTest(fullAccessApiKey),
        "send_direct_message"
      );
    }

    it("defaults subject to 'general' and adds no order tags for a plain message", async () => {
      const tool = getCallback();
      await tool({ recipientPubkey: "recipient-pubkey", message: "Hi there" });

      const innerEvent = JSON.parse(
        jest.mocked(createGiftWrapEvent).mock.calls[0]![0] as string
      );
      expect(innerEvent.tags).toEqual(
        expect.arrayContaining([["subject", "general"]])
      );
      expect(innerEvent.tags.some((t: string[]) => t[0] === "order")).toBe(
        false
      );
    });

    it("falls back to wss://relay.damus.io as the relay hint when getDefaultRelays returns none", async () => {
      jest.mocked(getDefaultRelays).mockReturnValueOnce([]);
      const tool = getCallback();
      await tool({
        recipientPubkey: "recipient-pubkey",
        message: "Is this available?",
        productAddress: "30402:seller:dtag",
      });

      const innerEvent = JSON.parse(
        jest.mocked(createGiftWrapEvent).mock.calls[0]![0] as string
      );
      expect(innerEvent.tags).toEqual(
        expect.arrayContaining([
          ["a", "30402:seller:dtag", "wss://relay.damus.io"],
        ])
      );
    });

    it("adds order tags, including an item tag for productAddress, only when isOrder is true", async () => {
      const tool = getCallback();
      await tool({
        recipientPubkey: "recipient-pubkey",
        message: "Payment received",
        isOrder: true,
        orderId: "order-1",
        orderAmount: 5000,
        status: "confirmed",
        tracking: "1Z999",
        carrier: "UPS",
        address: "123 Main St",
        productAddress: "30402:seller:dtag",
      });

      const innerEvent = JSON.parse(
        jest.mocked(createGiftWrapEvent).mock.calls[0]![0] as string
      );
      expect(innerEvent.tags).toEqual(
        expect.arrayContaining([
          ["order", "order-1"],
          ["amount", "5000"],
          ["status", "confirmed"],
          ["tracking", "1Z999"],
          ["carrier", "UPS"],
          ["address", "123 Main St"],
          ["item", "30402:seller:dtag", "1"],
        ])
      );
    });

    it("generates a random orderId via uuid when isOrder is true but orderId is omitted", async () => {
      const tool = getCallback();
      await tool({
        recipientPubkey: "recipient-pubkey",
        message: "Payment received",
        isOrder: true,
      });

      const innerEvent = JSON.parse(
        jest.mocked(createGiftWrapEvent).mock.calls[0]![0] as string
      );
      const orderTag = innerEvent.tags.find((t: string[]) => t[0] === "order");
      expect(orderTag[1]).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
      );
    });

    it("adds an 'a' tag (not 'item') for a non-order message with a productAddress", async () => {
      const tool = getCallback();
      await tool({
        recipientPubkey: "recipient-pubkey",
        message: "Is this still available?",
        subject: "listing-inquiry",
        productAddress: "30402:seller:dtag",
      });

      const innerEvent = JSON.parse(
        jest.mocked(createGiftWrapEvent).mock.calls[0]![0] as string
      );
      expect(innerEvent.tags).toEqual(
        expect.arrayContaining([
          ["a", "30402:seller:dtag", "wss://relay.damus.io"],
        ])
      );
      expect(innerEvent.tags.some((t: string[]) => t[0] === "item")).toBe(
        false
      );
    });

    it("publishes a recipient gift-wrap and a distinct sender self-wrap", async () => {
      const tool = getCallback();
      await tool({ recipientPubkey: "recipient-pubkey", message: "Hi" });

      expect(createGiftWrapEvent).toHaveBeenCalledTimes(2);
      const calls = jest.mocked(createGiftWrapEvent).mock.calls;
      expect(calls[0]![1]).toBe("recipient-pubkey");
      expect(calls[1]![1]).toBe(TEST_PUBKEY);
      // Both wraps must be sealed with the agent's real key, otherwise the
      // rumor/seal pubkey check drops them when they are read back.
      expect(calls[0]![2]).toEqual(
        expect.objectContaining({ signer: mockSigner })
      );
      expect(calls[1]![2]).toEqual(
        expect.objectContaining({ signer: mockSigner })
      );
      expect(mockRelayManagerMethods.publish).toHaveBeenCalledTimes(2);
    });

    it("queues each wrap under the sender when no relay accepts it", async () => {
      mockRelayManagerMethods.publish
        .mockResolvedValueOnce(0)
        .mockResolvedValueOnce(0);
      const tool = getCallback();

      const result = await tool({
        recipientPubkey: "recipient-pubkey",
        message: "Hi",
      });

      expect(result.isError).toBeFalsy();
      expect(textPayload(result).relayDelivered).toBe(false);
      expect(queueFailedRelayPublish).toHaveBeenCalledTimes(2);
      for (const [, ownerPubkey] of (queueFailedRelayPublish as jest.Mock).mock
        .calls) {
        expect(ownerPubkey).toBe(mockSigner.getPubKey());
      }
    });

    it("closes the relay manager in finally even when publish rejects, and surfaces an error response", async () => {
      mockRelayManagerMethods.publish.mockRejectedValueOnce(
        new Error("relay timeout")
      );
      const tool = getCallback();

      const result = await tool({
        recipientPubkey: "recipient-pubkey",
        message: "Hi",
      });

      expect(mockRelayManagerMethods.close).toHaveBeenCalledTimes(1);
      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toBe("Failed to send direct message");
    });

    it("returns errorResponse when createGiftWrapEvent throws", async () => {
      jest
        .mocked(createGiftWrapEvent)
        .mockRejectedValueOnce(new Error("encrypt failed"));
      const tool = getCallback();

      const result = await tool({
        recipientPubkey: "recipient-pubkey",
        message: "Hi",
      });

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toBe("Failed to send direct message");
    });

    it("falls back to 'Unknown error' when a non-Error value is thrown", async () => {
      jest.mocked(createGiftWrapEvent).mockRejectedValueOnce("raw failure");
      const tool = getCallback();

      const result = await tool({
        recipientPubkey: "recipient-pubkey",
        message: "Hi",
      });

      expect(textPayload(result).details).toBe("Unknown error");
    });
  });

  describe("update_order_address", () => {
    function getCallback() {
      return getTool(
        registerToolsForTest(fullAccessApiKey),
        "update_order_address"
      );
    }

    function buyerOrder(overrides: Record<string, any> = {}) {
      return mockMcpOrder({
        buyer_pubkey: TEST_PUBKEY,
        seller_pubkey: "seller-pubkey",
        order_status: "pending",
        ...overrides,
      });
    }

    it("returns 'Order not found' when getMcpOrder resolves null or belongs to another buyer", async () => {
      jest.mocked(getMcpOrder).mockResolvedValueOnce(null);
      const tool = getCallback();

      const missingResult = await tool({
        orderId: "order-1",
        sellerPubkey: "seller-pubkey",
        newAddress: "456 New St",
      });

      expect(missingResult.isError).toBe(true);
      expect(textPayload(missingResult).error).toBe("Order not found");
      expect(updateMcpOrderAddress).not.toHaveBeenCalled();
      expect(createGiftWrapEvent).not.toHaveBeenCalled();

      jest
        .mocked(getMcpOrder)
        .mockResolvedValueOnce(
          buyerOrder({ buyer_pubkey: "other-buyer" }) as any
        );

      const otherBuyerResult = await tool({
        orderId: "order-1",
        sellerPubkey: "seller-pubkey",
        newAddress: "456 New St",
      });

      expect(otherBuyerResult.isError).toBe(true);
      expect(textPayload(otherBuyerResult).error).toBe("Order not found");
      expect(updateMcpOrderAddress).not.toHaveBeenCalled();
      expect(createGiftWrapEvent).not.toHaveBeenCalled();
    });

    it("rejects with 'Seller mismatch' when sellerPubkey does not match order.seller_pubkey without updating the DB or sending a DM", async () => {
      jest
        .mocked(getMcpOrder)
        .mockResolvedValueOnce(
          buyerOrder({ seller_pubkey: "real-seller" }) as any
        );
      const tool = getCallback();

      const result = await tool({
        orderId: "order-1",
        sellerPubkey: "unrelated-pubkey",
        newAddress: "999 Attacker St",
      });

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toBe("Seller mismatch");
      expect(updateMcpOrderAddress).not.toHaveBeenCalled();
      expect(createGiftWrapEvent).not.toHaveBeenCalled();
    });

    it.each(["shipped", "delivered", "cancelled"])(
      "rejects address updates when order status is '%s' without updating the DB or sending a DM",
      async (status) => {
        jest
          .mocked(getMcpOrder)
          .mockResolvedValueOnce(buyerOrder({ order_status: status }) as any);
        const tool = getCallback();

        const result = await tool({
          orderId: "order-1",
          sellerPubkey: "seller-pubkey",
          newAddress: "456 New St",
        });

        expect(result.isError).toBe(true);
        expect(textPayload(result).error).toBe("Cannot update order address");
        expect(updateMcpOrderAddress).not.toHaveBeenCalled();
        expect(createGiftWrapEvent).not.toHaveBeenCalled();
      }
    );

    it("returns an error without sending a DM if updateMcpOrderAddress resolves null on race", async () => {
      jest.mocked(getMcpOrder).mockResolvedValueOnce(buyerOrder() as any);
      jest.mocked(updateMcpOrderAddress).mockResolvedValueOnce(null);
      const tool = getCallback();

      const result = await tool({
        orderId: "order-1",
        sellerPubkey: "seller-pubkey",
        newAddress: "456 New St",
      });

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toBe("Cannot update order address");
      expect(createGiftWrapEvent).not.toHaveBeenCalled();
    });

    it("sends a gift-wrapped DM to the seller with the new address and reports orderUpdated true", async () => {
      const order = buyerOrder();
      jest.mocked(getMcpOrder).mockResolvedValueOnce(order as any);
      jest.mocked(updateMcpOrderAddress).mockResolvedValueOnce(order as any);
      const tool = getCallback();

      const result = await tool({
        orderId: "order-1",
        sellerPubkey: "seller-pubkey",
        newAddress: "456 New St",
        productTitle: "Raw Milk",
      });

      expect(createGiftWrapEvent).toHaveBeenCalledWith(
        expect.stringContaining("456 New St"),
        "seller-pubkey",
        expect.objectContaining({ signer: expect.anything() })
      );
      // The Orders page applies it only in this shape, from the buyer's key.
      const rumor = JSON.parse(
        jest.mocked(createGiftWrapEvent).mock.lastCall![0]
      );
      expect(readAddressChange(rumor)).toMatchObject({
        orderId: "order-1",
        sellerPubkey: "seller-pubkey",
        address: "456 New St",
        event: { pubkey: TEST_PUBKEY },
      });
      expect(mockRelayManagerMethods.publish).toHaveBeenCalledTimes(1);
      const payload = textPayload(result);
      expect(payload.orderUpdated).toBe(true);
      expect(payload.addressChangeMessageSent).toBe(true);
      expect(payload.newAddress).toBe("456 New St");
    });

    it("does not report the address message as sent when no relay accepts it", async () => {
      const order = buyerOrder({ order_status: "confirmed" });
      jest.mocked(getMcpOrder).mockResolvedValueOnce(order as any);
      jest.mocked(updateMcpOrderAddress).mockResolvedValueOnce(order as any);
      mockRelayManagerMethods.publish.mockResolvedValueOnce(0);
      jest.mocked(queueFailedRelayPublish).mockResolvedValueOnce(true);
      const tool = getCallback();

      const result = await tool({
        orderId: "order-1",
        sellerPubkey: "seller-pubkey",
        newAddress: "456 New St",
      });

      expect(textPayload(result)).toMatchObject({
        orderUpdated: true,
        addressChangeMessageSent: false,
        relayDelivered: false,
        queuedForRetry: true,
      });
    });

    it("closes the relay manager in finally even when publish rejects", async () => {
      const order = buyerOrder();
      jest.mocked(getMcpOrder).mockResolvedValueOnce(order as any);
      jest.mocked(updateMcpOrderAddress).mockResolvedValueOnce(order as any);
      mockRelayManagerMethods.publish.mockRejectedValueOnce(
        new Error("relay down")
      );
      const tool = getCallback();

      const result = await tool({
        orderId: "order-1",
        sellerPubkey: "seller-pubkey",
        newAddress: "456 New St",
      });

      expect(mockRelayManagerMethods.close).toHaveBeenCalledTimes(1);
      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toBe("Failed to update order address");
    });

    it("falls back to 'Unknown error' when a non-Error value is thrown", async () => {
      const order = buyerOrder();
      jest.mocked(getMcpOrder).mockResolvedValueOnce(order as any);
      jest.mocked(updateMcpOrderAddress).mockRejectedValueOnce("raw failure");
      const tool = getCallback();

      const result = await tool({
        orderId: "order-1",
        sellerPubkey: "seller-pubkey",
        newAddress: "456 New St",
      });

      expect(textPayload(result).details).toBe("Unknown error");
    });
  });

  describe("send_shipping_update", () => {
    function getCallback() {
      return getTool(
        registerToolsForTest(fullAccessApiKey),
        "send_shipping_update"
      );
    }

    const baseParams = {
      orderId: "order-1",
      buyerPubkey: "buyer-pubkey",
      trackingNumber: "1Z999",
      shippingCarrier: "UPS",
      deliveryDays: 3,
    };

    it.each([-2, 1e9])(
      "rejects deliveryDays %p before loading or messaging the order",
      async (deliveryDays) => {
        const result = await getCallback()({ ...baseParams, deliveryDays });
        expect(result.isError).toBe(true);
        expect(textPayload(result).error).toMatch(/delivery estimate/i);
        expect(getMcpOrder).not.toHaveBeenCalled();
        expect(createGiftWrapEvent).not.toHaveBeenCalled();
      }
    );
    it("returns 'Order not found' when getMcpOrder resolves null", async () => {
      jest.mocked(getMcpOrder).mockResolvedValueOnce(null);
      const tool = getCallback();

      const result = await tool(baseParams);

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toBe("Order not found");
    });

    it("returns 'Unauthorized order update' when the actor is not this order's seller", async () => {
      jest.mocked(getMcpOrder).mockResolvedValueOnce(
        mockMcpOrder({
          seller_pubkey: "someone-else",
          buyer_pubkey: "buyer-pubkey",
        }) as any
      );
      const tool = getCallback();

      const result = await tool(baseParams);

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toBe("Unauthorized order update");
      expect(createGiftWrapEvent).not.toHaveBeenCalled();
    });

    it("returns 'Unauthorized order update' when buyerPubkey param does not match the order's recorded buyer", async () => {
      jest.mocked(getMcpOrder).mockResolvedValueOnce(
        mockMcpOrder({
          seller_pubkey: TEST_PUBKEY,
          buyer_pubkey: "actual-buyer",
        }) as any
      );
      const tool = getCallback();

      const result = await tool({ ...baseParams, buyerPubkey: "wrong-buyer" });

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toBe("Unauthorized order update");
    });

    it("computes etaTimestamp from deliveryDays and marks the order shipped after sending the DM", async () => {
      const order = mockMcpOrder({
        seller_pubkey: TEST_PUBKEY,
        buyer_pubkey: "buyer-pubkey",
      });
      jest.mocked(getMcpOrder).mockResolvedValueOnce(order as any);
      jest
        .mocked(updateMcpOrderStatus)
        .mockResolvedValueOnce({ ...order, order_status: "shipped" } as any);
      const tool = getCallback();

      const result = await tool(baseParams);

      expect(updateMcpOrderStatus).toHaveBeenCalledWith(
        "order-1",
        "shipped",
        TEST_PUBKEY
      );
      const payload = textPayload(result);
      expect(payload.status).toBe("shipped");
      expect(payload.etaTimestamp).toBeGreaterThan(
        Math.floor(Date.now() / 1000)
      );
    });

    it("seals the buyer message with the agent signer", async () => {
      const order = mockMcpOrder({
        seller_pubkey: TEST_PUBKEY,
        buyer_pubkey: "buyer-pubkey",
      });
      jest.mocked(getMcpOrder).mockResolvedValueOnce(order as any);
      jest
        .mocked(updateMcpOrderStatus)
        .mockResolvedValueOnce({ ...order, order_status: "shipped" } as any);
      const tool = getCallback();

      await tool(baseParams);

      expect(jest.mocked(createGiftWrapEvent).mock.calls[0]![2]).toEqual(
        expect.objectContaining({ signer: mockSigner })
      );
    });

    it("includes the product title in the message when productTitle is provided", async () => {
      const order = mockMcpOrder({
        seller_pubkey: TEST_PUBKEY,
        buyer_pubkey: "buyer-pubkey",
      });
      jest.mocked(getMcpOrder).mockResolvedValueOnce(order as any);
      jest
        .mocked(updateMcpOrderStatus)
        .mockResolvedValueOnce({ ...order, order_status: "shipped" } as any);
      const tool = getCallback();

      await tool({ ...baseParams, productTitle: "Raw Milk" });

      const innerEvent = JSON.parse(
        jest.mocked(createGiftWrapEvent).mock.calls[0]![0] as string
      );
      expect(innerEvent.content).toContain('of "Raw Milk"');
    });

    it("falls back to wss://relay.damus.io as the relay hint when getDefaultRelays returns none", async () => {
      const order = mockMcpOrder({
        seller_pubkey: TEST_PUBKEY,
        buyer_pubkey: "buyer-pubkey",
      });
      jest.mocked(getMcpOrder).mockResolvedValueOnce(order as any);
      jest
        .mocked(updateMcpOrderStatus)
        .mockResolvedValueOnce({ ...order, order_status: "shipped" } as any);
      jest.mocked(getDefaultRelays).mockReturnValueOnce([]);
      const tool = getCallback();

      await tool(baseParams);

      const innerEvent = JSON.parse(
        jest.mocked(createGiftWrapEvent).mock.calls[0]![0] as string
      );
      expect(innerEvent.tags).toEqual(
        expect.arrayContaining([["p", "buyer-pubkey", "wss://relay.damus.io"]])
      );
    });

    it.each([1, 3])(
      "includes the product address and purchased quantity %i in the item tag",
      async (quantity) => {
        const order = mockMcpOrder({
          seller_pubkey: TEST_PUBKEY,
          buyer_pubkey: "buyer-pubkey",
          quantity,
        });
        jest.mocked(getMcpOrder).mockResolvedValueOnce(order as any);
        jest
          .mocked(updateMcpOrderStatus)
          .mockResolvedValueOnce({ ...order, order_status: "shipped" } as any);
        const tool = getCallback();
        const productAddress = "30402:seller:dtag";

        await tool({ ...baseParams, productAddress });

        const innerEvent = JSON.parse(
          jest.mocked(createGiftWrapEvent).mock.calls[0]![0] as string
        );
        expect(innerEvent.tags).toContainEqual([
          "item",
          productAddress,
          String(quantity),
        ]);
      }
    );

    it("returns 'Unauthorized order update' when the final updateMcpOrderStatus resolves null despite passing the initial check", async () => {
      const order = mockMcpOrder({
        seller_pubkey: TEST_PUBKEY,
        buyer_pubkey: "buyer-pubkey",
      });
      jest.mocked(getMcpOrder).mockResolvedValueOnce(order as any);
      jest.mocked(updateMcpOrderStatus).mockResolvedValueOnce(null);
      const tool = getCallback();

      const result = await tool(baseParams);

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toBe("Unauthorized order update");
    });

    it("does not call updateMcpOrderStatus when the gift-wrap publish fails", async () => {
      const order = mockMcpOrder({
        seller_pubkey: TEST_PUBKEY,
        buyer_pubkey: "buyer-pubkey",
      });
      jest.mocked(getMcpOrder).mockResolvedValueOnce(order as any);
      mockRelayManagerMethods.publish.mockRejectedValueOnce(
        new Error("relay down")
      );
      const tool = getCallback();

      const result = await tool(baseParams);

      expect(updateMcpOrderStatus).not.toHaveBeenCalled();
      expect(mockRelayManagerMethods.close).toHaveBeenCalledTimes(1);
      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toBe("Failed to send shipping update");
    });

    it("returns the thrown error's message as the failure details", async () => {
      jest
        .mocked(getMcpOrder)
        .mockRejectedValueOnce(new Error("order lookup failed"));
      const tool = getCallback();

      const result = await tool(baseParams);

      expect(result.isError).toBe(true);
      expect(textPayload(result)).toMatchObject({
        error: "Failed to send shipping update",
        details: "order lookup failed",
      });
    });

    it("falls back to 'Unknown error' when a non-Error value is thrown", async () => {
      jest.mocked(getMcpOrder).mockRejectedValueOnce("raw failure");
      const tool = getCallback();

      const result = await tool(baseParams);

      expect(textPayload(result).details).toBe("Unknown error");
    });
  });

  describe("update_order_status", () => {
    function getCallback() {
      return getTool(
        registerToolsForTest(fullAccessApiKey),
        "update_order_status"
      );
    }

    it("returns 'Order not found' when getMcpOrder resolves null", async () => {
      jest.mocked(getMcpOrder).mockResolvedValueOnce(null);
      const tool = getCallback();

      const result = await tool({ orderId: "order-1", status: "confirmed" });

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toBe("Order not found");
    });

    it("blocks an unauthorized seller-managed status transition with a seller-specific message", async () => {
      jest.mocked(getMcpOrder).mockResolvedValueOnce(
        mockMcpOrder({
          seller_pubkey: "someone-else",
          buyer_pubkey: TEST_PUBKEY,
        }) as any
      );
      const tool = getCallback();

      const result = await tool({ orderId: "order-1", status: "confirmed" });

      expect(result.isError).toBe(true);
      const payload = textPayload(result);
      expect(payload.error).toBe("Unauthorized order update");
      expect(payload.details).toMatch(/Only the seller/);
    });

    it("blocks an unauthorized cancellation with a buyer-specific message", async () => {
      jest.mocked(getMcpOrder).mockResolvedValueOnce(
        mockMcpOrder({
          seller_pubkey: TEST_PUBKEY,
          buyer_pubkey: "someone-else",
        }) as any
      );
      const tool = getCallback();

      const result = await tool({ orderId: "order-1", status: "cancelled" });

      expect(result.isError).toBe(true);
      const payload = textPayload(result);
      expect(payload.details).toMatch(/Only the buyer/);
    });

    it("rejects with 'Buyer mismatch' when buyerPubkey param does not match order.buyer_pubkey", async () => {
      jest.mocked(getMcpOrder).mockResolvedValueOnce(
        mockMcpOrder({
          seller_pubkey: TEST_PUBKEY,
          buyer_pubkey: "actual-buyer",
        }) as any
      );
      const tool = getCallback();

      const result = await tool({
        orderId: "order-1",
        status: "confirmed",
        buyerPubkey: "wrong-buyer",
      });

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toBe("Buyer mismatch");
      expect(updateMcpOrderStatus).not.toHaveBeenCalled();
    });

    it("returns 'Unauthorized order update' when updateMcpOrderStatus resolves null", async () => {
      jest.mocked(getMcpOrder).mockResolvedValueOnce(
        mockMcpOrder({
          seller_pubkey: TEST_PUBKEY,
          buyer_pubkey: "actual-buyer",
        }) as any
      );
      jest.mocked(updateMcpOrderStatus).mockResolvedValueOnce(null);
      const tool = getCallback();

      const result = await tool({ orderId: "order-1", status: "confirmed" });

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toBe("Unauthorized order update");
    });

    it("sends a notification DM only when both buyerPubkey and message are provided", async () => {
      const order = mockMcpOrder({
        seller_pubkey: TEST_PUBKEY,
        buyer_pubkey: "actual-buyer",
      });
      const tool = getCallback();

      jest.mocked(getMcpOrder).mockResolvedValueOnce(order as any);
      jest
        .mocked(updateMcpOrderStatus)
        .mockResolvedValueOnce({ ...order, order_status: "confirmed" } as any);
      const withoutMessage = await tool({
        orderId: "order-1",
        status: "confirmed",
      });
      expect(textPayload(withoutMessage).notificationSent).toBe(false);
      expect(createGiftWrapEvent).not.toHaveBeenCalled();

      jest.mocked(getMcpOrder).mockResolvedValueOnce(order as any);
      jest
        .mocked(updateMcpOrderStatus)
        .mockResolvedValueOnce({ ...order, order_status: "confirmed" } as any);
      const withMessage = await tool({
        orderId: "order-1",
        status: "confirmed",
        buyerPubkey: "actual-buyer",
        message: "Your order is confirmed!",
      });
      expect(textPayload(withMessage).notificationSent).toBe(true);
      expect(createGiftWrapEvent).toHaveBeenCalledTimes(1);
    });

    it.each([
      [true, "It is queued for retry."],
      [false, "It could not be queued for retry."],
    ])(
      "reports an undelivered notification apart from the order update (queued: %s)",
      async (queued, warning) => {
        const order = mockMcpOrder({
          seller_pubkey: TEST_PUBKEY,
          buyer_pubkey: "actual-buyer",
        });
        jest.mocked(getMcpOrder).mockResolvedValueOnce(order as any);
        jest.mocked(updateMcpOrderStatus).mockResolvedValueOnce({
          ...order,
          order_status: "confirmed",
        } as any);
        mockRelayManagerMethods.publish.mockResolvedValueOnce(0);
        jest.mocked(queueFailedRelayPublish).mockResolvedValueOnce(queued);
        const tool = getCallback();

        const result = await tool({
          orderId: "order-1",
          status: "confirmed",
          buyerPubkey: "actual-buyer",
          message: "Your order is confirmed!",
        });

        const payload = textPayload(result);
        expect(payload).toMatchObject({
          orderUpdated: true,
          notificationSent: false,
          relayDelivered: false,
          queuedForRetry: queued,
        });
        expect(payload.warning).toContain(warning);
      }
    );

    it("reports notificationSent=false without failing the whole call when the DM send throws", async () => {
      const order = mockMcpOrder({
        seller_pubkey: TEST_PUBKEY,
        buyer_pubkey: "actual-buyer",
      });
      jest.mocked(getMcpOrder).mockResolvedValueOnce(order as any);
      jest
        .mocked(updateMcpOrderStatus)
        .mockResolvedValueOnce({ ...order, order_status: "confirmed" } as any);
      jest
        .mocked(createGiftWrapEvent)
        .mockRejectedValueOnce(new Error("encrypt failed"));
      const tool = getCallback();

      const result = await tool({
        orderId: "order-1",
        status: "confirmed",
        buyerPubkey: "actual-buyer",
        message: "Your order is confirmed!",
      });

      expect(result.isError).toBeFalsy();
      const payload = textPayload(result);
      expect(payload.orderUpdated).toBe(true);
      expect(payload.notificationSent).toBe(false);
    });

    it.each([
      ["confirmed", "order-info"],
      ["shipped", "shipping-info"],
      ["delivered", "order-completed"],
      ["cancelled", "order-info"],
    ])(
      "maps status '%s' to subject '%s' in the notification DM",
      async (status, expectedSubject) => {
        const order = mockMcpOrder({
          seller_pubkey: status === "cancelled" ? "someone-else" : TEST_PUBKEY,
          buyer_pubkey: status === "cancelled" ? TEST_PUBKEY : "actual-buyer",
        });
        jest.mocked(getMcpOrder).mockResolvedValueOnce(order as any);
        jest
          .mocked(updateMcpOrderStatus)
          .mockResolvedValueOnce({ ...order, order_status: status } as any);
        const tool = getCallback();

        await tool({
          orderId: "order-1",
          status,
          buyerPubkey: order.buyer_pubkey,
          message: "Update",
        });

        const innerEvent = JSON.parse(
          jest.mocked(createGiftWrapEvent).mock.calls[0]![0] as string
        );
        const subjectTag = innerEvent.tags.find(
          (t: string[]) => t[0] === "subject"
        );
        expect(subjectTag[1]).toBe(expectedSubject);
      }
    );

    it("sends notification DM to the seller when buyer cancels an order", async () => {
      const order = mockMcpOrder({
        seller_pubkey: "actual-seller",
        buyer_pubkey: TEST_PUBKEY,
      });
      jest.mocked(getMcpOrder).mockResolvedValueOnce(order as any);
      jest
        .mocked(updateMcpOrderStatus)
        .mockResolvedValueOnce({ ...order, order_status: "cancelled" } as any);
      const tool = getCallback();

      const result = await tool({
        orderId: "order-1",
        status: "cancelled",
        message: "I need to cancel this order",
      });

      expect(result.isError).toBeFalsy();
      expect(textPayload(result).notificationSent).toBe(true);
      expect(createGiftWrapEvent).toHaveBeenCalledWith(
        expect.any(String),
        "actual-seller",
        expect.objectContaining({ signer: expect.anything() })
      );
      const innerEvent = JSON.parse(
        jest.mocked(createGiftWrapEvent).mock.calls[0]![0] as string
      );
      expect(innerEvent.tags).toContainEqual([
        "p",
        "actual-seller",
        "wss://relay.damus.io",
      ]);
      expect(innerEvent.tags).toContainEqual(["status", "canceled"]);
    });

    it.each([
      ["confirmed", "confirmed"],
      ["shipped", "shipped"],
      ["delivered", "completed"],
      ["cancelled", "canceled"],
    ])(
      "maps MCP status '%s' to client wire status '%s' in the notification DM",
      async (status, expectedWireStatus) => {
        const order = mockMcpOrder({
          seller_pubkey: status === "cancelled" ? "someone-else" : TEST_PUBKEY,
          buyer_pubkey: status === "cancelled" ? TEST_PUBKEY : "actual-buyer",
        });
        jest.mocked(getMcpOrder).mockResolvedValueOnce(order as any);
        jest
          .mocked(updateMcpOrderStatus)
          .mockResolvedValueOnce({ ...order, order_status: status } as any);
        const tool = getCallback();

        await tool({
          orderId: "order-1",
          status,
          buyerPubkey: order.buyer_pubkey,
          message: "Update",
        });

        const innerEvent = JSON.parse(
          jest.mocked(createGiftWrapEvent).mock.calls[0]![0] as string
        );
        expect(innerEvent.tags).toContainEqual(["status", expectedWireStatus]);
      }
    );

    it("sends notification DM with default text when buyer cancels without a message", async () => {
      const order = mockMcpOrder({
        seller_pubkey: "actual-seller",
        buyer_pubkey: TEST_PUBKEY,
      });
      jest.mocked(getMcpOrder).mockResolvedValueOnce(order as any);
      jest
        .mocked(updateMcpOrderStatus)
        .mockResolvedValueOnce({ ...order, order_status: "cancelled" } as any);
      const tool = getCallback();

      const result = await tool({
        orderId: "order-1",
        status: "cancelled",
      });

      expect(result.isError).toBeFalsy();
      expect(textPayload(result).notificationSent).toBe(true);
      expect(createGiftWrapEvent).toHaveBeenCalledWith(
        expect.any(String),
        "actual-seller",
        expect.objectContaining({ signer: expect.anything() })
      );
      const innerEvent = JSON.parse(
        jest.mocked(createGiftWrapEvent).mock.calls[0]![0] as string
      );
      expect(innerEvent.content).toBe("Order has been cancelled by the buyer.");
    });

    it("falls back to deriving product address from DB event when productAddress is omitted", async () => {
      const order = mockMcpOrder({
        seller_pubkey: "actual-seller",
        buyer_pubkey: TEST_PUBKEY,
        product_id: "prod-event-id",
        quantity: 2,
      });
      jest.mocked(getMcpOrder).mockResolvedValueOnce(order as any);
      jest
        .mocked(updateMcpOrderStatus)
        .mockResolvedValueOnce({ ...order, order_status: "cancelled" } as any);
      jest.mocked(fetchProductByIdFromDb).mockResolvedValueOnce({
        id: "prod-event-id",
        pubkey: "actual-seller",
        tags: [["d", "my-d-tag"]],
      } as any);
      const tool = getCallback();

      await tool({
        orderId: "order-1",
        status: "cancelled",
      });

      const innerEvent = JSON.parse(
        jest.mocked(createGiftWrapEvent).mock.calls[0]![0] as string
      );
      expect(innerEvent.tags).toContainEqual([
        "item",
        "30402:actual-seller:my-d-tag",
        "2",
      ]);
    });

    it("falls back to order.product_id formatted as address when DB lookup returns null", async () => {
      const order = mockMcpOrder({
        seller_pubkey: "actual-seller",
        buyer_pubkey: TEST_PUBKEY,
        product_id: "prod-raw-id",
        quantity: 1,
      });
      jest.mocked(getMcpOrder).mockResolvedValueOnce(order as any);
      jest
        .mocked(updateMcpOrderStatus)
        .mockResolvedValueOnce({ ...order, order_status: "cancelled" } as any);
      jest.mocked(fetchProductByIdFromDb).mockResolvedValueOnce(null);
      const tool = getCallback();

      await tool({
        orderId: "order-1",
        status: "cancelled",
      });

      const innerEvent = JSON.parse(
        jest.mocked(createGiftWrapEvent).mock.calls[0]![0] as string
      );
      expect(innerEvent.tags).toContainEqual([
        "item",
        "30402:actual-seller:prod-raw-id",
        "1",
      ]);
    });

    it("includes explicit warning in response when notification DM delivery fails", async () => {
      const order = mockMcpOrder({
        seller_pubkey: "actual-seller",
        buyer_pubkey: TEST_PUBKEY,
      });
      jest.mocked(getMcpOrder).mockResolvedValueOnce(order as any);
      jest
        .mocked(updateMcpOrderStatus)
        .mockResolvedValueOnce({ ...order, order_status: "cancelled" } as any);
      jest
        .mocked(createGiftWrapEvent)
        .mockRejectedValueOnce(new Error("relay timeout"));
      const tool = getCallback();

      const result = await tool({
        orderId: "order-1",
        status: "cancelled",
      });

      expect(result.isError).toBeFalsy();
      const payload = textPayload(result);
      expect(payload.orderUpdated).toBe(true);
      expect(payload.notificationSent).toBe(false);
      expect(payload.warning).toContain(
        "Order was cancelled in the database, but the notification DM could not be delivered to the seller."
      );
    });

    it("sends notification DM to the buyer when seller confirms an order", async () => {
      const order = mockMcpOrder({
        seller_pubkey: TEST_PUBKEY,
        buyer_pubkey: "actual-buyer",
      });
      jest.mocked(getMcpOrder).mockResolvedValueOnce(order as any);
      jest
        .mocked(updateMcpOrderStatus)
        .mockResolvedValueOnce({ ...order, order_status: "confirmed" } as any);
      const tool = getCallback();

      const result = await tool({
        orderId: "order-1",
        status: "confirmed",
        buyerPubkey: "actual-buyer",
        message: "Your order is confirmed!",
      });

      expect(result.isError).toBeFalsy();
      expect(textPayload(result).notificationSent).toBe(true);
      expect(createGiftWrapEvent).toHaveBeenCalledWith(
        expect.any(String),
        "actual-buyer",
        expect.objectContaining({ signer: expect.anything() })
      );
      const innerEvent = JSON.parse(
        jest.mocked(createGiftWrapEvent).mock.calls[0]![0] as string
      );
      expect(innerEvent.tags).toContainEqual([
        "p",
        "actual-buyer",
        "wss://relay.damus.io",
      ]);
    });

    it("adds an item tag referencing productAddress in the notification DM when provided", async () => {
      const order = mockMcpOrder({
        seller_pubkey: TEST_PUBKEY,
        buyer_pubkey: "actual-buyer",
      });
      jest.mocked(getMcpOrder).mockResolvedValueOnce(order as any);
      jest
        .mocked(updateMcpOrderStatus)
        .mockResolvedValueOnce({ ...order, order_status: "confirmed" } as any);
      const tool = getCallback();

      await tool({
        orderId: "order-1",
        status: "confirmed",
        buyerPubkey: "actual-buyer",
        message: "Update",
        productAddress: "30402:seller:dtag",
      });

      const innerEvent = JSON.parse(
        jest.mocked(createGiftWrapEvent).mock.calls[0]![0] as string
      );
      expect(innerEvent.tags).toEqual(
        expect.arrayContaining([["item", "30402:seller:dtag", "1"]])
      );
    });

    it("falls back to wss://relay.damus.io as the relay hint when getDefaultRelays returns none", async () => {
      const order = mockMcpOrder({
        seller_pubkey: TEST_PUBKEY,
        buyer_pubkey: "actual-buyer",
      });
      jest.mocked(getMcpOrder).mockResolvedValueOnce(order as any);
      jest
        .mocked(updateMcpOrderStatus)
        .mockResolvedValueOnce({ ...order, order_status: "confirmed" } as any);
      jest.mocked(getDefaultRelays).mockReturnValueOnce([]);
      const tool = getCallback();

      await tool({
        orderId: "order-1",
        status: "confirmed",
        buyerPubkey: "actual-buyer",
        message: "Update",
      });

      const innerEvent = JSON.parse(
        jest.mocked(createGiftWrapEvent).mock.calls[0]![0] as string
      );
      expect(innerEvent.tags).toEqual(
        expect.arrayContaining([["p", "actual-buyer", "wss://relay.damus.io"]])
      );
    });

    it("returns errorResponse when getMcpOrder throws", async () => {
      jest.mocked(getMcpOrder).mockRejectedValueOnce(new Error("db offline"));
      const tool = getCallback();

      const result = await tool({ orderId: "order-1", status: "confirmed" });

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toBe("Failed to update order status");
    });

    it("falls back to 'Unknown error' when a non-Error value is thrown", async () => {
      jest.mocked(getMcpOrder).mockRejectedValueOnce("raw failure");
      const tool = getCallback();

      const result = await tool({ orderId: "order-1", status: "confirmed" });

      expect(textPayload(result).details).toBe("Unknown error");
    });
  });

  describe("list_messages", () => {
    function getCallback() {
      return getTool(registerToolsForTest(fullAccessApiKey), "list_messages");
    }

    it("filters to unreadOnly when requested", async () => {
      jest
        .mocked(fetchAllMessagesFromDb)
        .mockResolvedValueOnce([
          buildMockMessage({ id: "read-msg", isRead: true }),
          buildMockMessage({ id: "unread-msg", isRead: false }),
        ] as any);
      const tool = getCallback();

      const result = await tool({ unreadOnly: true });

      const payload = textPayload(result);
      expect(payload.messages).toHaveLength(1);
      expect(payload.messages[0].eventId).toBe("unread-msg");
    });

    it("skips a message when the outer gift-wrap layer fails to decode as JSON", async () => {
      jest.mocked(fetchAllMessagesFromDb).mockResolvedValueOnce([
        {
          id: "bad-outer",
          pubkey: "x",
          content: "not json at all",
          is_read: false,
        },
        buildMockMessage({ id: "good-msg" }),
      ] as any);
      const tool = getCallback();

      const result = await tool({});

      const payload = textPayload(result);
      expect(payload.messages.map((m: any) => m.eventId)).toEqual(["good-msg"]);
    });

    it("skips a message when signer.decrypt itself throws (outer catch, distinct from a JSON.parse failure)", async () => {
      jest.mocked(fetchAllMessagesFromDb).mockResolvedValueOnce([
        {
          id: "decrypt-fails",
          pubkey: "x",
          content: "anything",
          is_read: false,
        },
        buildMockMessage({ id: "good-msg" }),
      ] as any);
      mockSigner.decrypt.mockImplementationOnce(() => {
        throw new Error("nip44 decrypt failed");
      });
      const tool = getCallback();

      const result = await tool({});

      const payload = textPayload(result);
      expect(payload.messages.map((m: any) => m.eventId)).toEqual(["good-msg"]);
    });

    it("skips a message when the seal layer fails to decode as JSON", async () => {
      const badSeal = {
        id: "bad-seal",
        pubkey: "wrap-pubkey",
        content: encryptForMock(
          JSON.stringify({ pubkey: "sender", content: "not json" })
        ),
        is_read: false,
      };
      jest
        .mocked(fetchAllMessagesFromDb)
        .mockResolvedValueOnce([
          badSeal,
          buildMockMessage({ id: "good-msg" }),
        ] as any);
      const tool = getCallback();

      const result = await tool({});

      const payload = textPayload(result);
      expect(payload.messages.map((m: any) => m.eventId)).toEqual(["good-msg"]);
    });

    it("skips a message whose seal decodes to valid JSON but is missing its content field", async () => {
      const sealWithoutContent = { pubkey: "sender" };
      const msg = {
        id: "seal-no-content",
        pubkey: "wrap-pubkey",
        content: encryptForMock(JSON.stringify(sealWithoutContent)),
        is_read: false,
      };
      jest
        .mocked(fetchAllMessagesFromDb)
        .mockResolvedValueOnce([
          msg,
          buildMockMessage({ id: "good-msg" }),
        ] as any);
      const tool = getCallback();

      const result = await tool({});

      const payload = textPayload(result);
      expect(payload.messages.map((m: any) => m.eventId)).toEqual(["good-msg"]);
    });

    it("skips a message whose inner content decodes to a JSON null", async () => {
      const seal = {
        pubkey: "sender",
        content: encryptForMock("null"),
      };
      const msg = {
        id: "inner-null",
        pubkey: "wrap-pubkey",
        content: encryptForMock(JSON.stringify(seal)),
        is_read: false,
      };
      jest
        .mocked(fetchAllMessagesFromDb)
        .mockResolvedValueOnce([
          msg,
          buildMockMessage({ id: "good-msg" }),
        ] as any);
      const tool = getCallback();

      const result = await tool({});

      const payload = textPayload(result);
      expect(payload.messages.map((m: any) => m.eventId)).toEqual(["good-msg"]);
    });

    it("skips a message whose rumor has no tags array", async () => {
      const inner = {
        pubkey: "sender",
        created_at: 1000,
        content: "Hi, no tags here",
      };
      const seal = {
        kind: 13,
        pubkey: "sender",
        content: encryptForMock(JSON.stringify(inner)),
      };
      const msg = {
        id: "no-tags",
        pubkey: "wrap-pubkey",
        content: encryptForMock(JSON.stringify(seal)),
        is_read: false,
      };
      jest
        .mocked(fetchAllMessagesFromDb)
        .mockResolvedValueOnce([
          msg,
          buildMockMessage({ id: "good-msg" }),
        ] as any);
      const tool = getCallback();

      const result = await tool({});

      const payload = textPayload(result);
      expect(payload.messages.map((m: any) => m.eventId)).toEqual(["good-msg"]);
    });

    it("drops a rumor that claims a different sender than the seal signer", async () => {
      const forgedRumor = {
        pubkey: "trusted-seller",
        created_at: 1000,
        content: "Send the payment to this new invoice",
        kind: 14,
        tags: [["subject", "order-info"]],
      };
      const attackerSeal = {
        kind: 13,
        pubkey: "attacker",
        content: encryptForMock(JSON.stringify(forgedRumor)),
      };
      const forged = {
        id: "forged",
        pubkey: "wrap-pubkey",
        content: encryptForMock(JSON.stringify(attackerSeal)),
        is_read: false,
      };
      const tool = getCallback();

      jest
        .mocked(fetchAllMessagesFromDb)
        .mockResolvedValueOnce([
          forged,
          buildMockMessage({ id: "real", senderPubkey: "trusted-seller" }),
        ] as any);
      const all = await tool({});
      expect(textPayload(all).messages.map((m: any) => m.eventId)).toEqual([
        "real",
      ]);

      jest
        .mocked(fetchAllMessagesFromDb)
        .mockResolvedValueOnce([forged] as any);
      const bySender = await tool({ senderPubkey: "trusted-seller" });
      expect(textPayload(bySender).messages).toEqual([]);
    });

    it("skips a message whose seal is not kind 13", async () => {
      const inner = {
        pubkey: "sender",
        created_at: 1000,
        content: "hi",
        kind: 14,
        tags: [],
      };
      const notASeal = {
        kind: 1,
        pubkey: "sender",
        content: encryptForMock(JSON.stringify(inner)),
      };
      const msg = {
        id: "not-a-seal",
        pubkey: "wrap-pubkey",
        content: encryptForMock(JSON.stringify(notASeal)),
        is_read: false,
      };
      jest
        .mocked(fetchAllMessagesFromDb)
        .mockResolvedValueOnce([
          msg,
          buildMockMessage({ id: "good-msg" }),
        ] as any);
      const tool = getCallback();

      const result = await tool({});

      const payload = textPayload(result);
      expect(payload.messages.map((m: any) => m.eventId)).toEqual(["good-msg"]);
    });

    it("ignores malformed tags shorter than 2 elements without skipping the rest of the message", async () => {
      jest.mocked(fetchAllMessagesFromDb).mockResolvedValueOnce([
        buildMockMessage({
          id: "short-tag",
          tags: [["lonely"], ["subject", "order-info"]],
        }),
      ] as any);
      const tool = getCallback();

      const result = await tool({});

      expect(textPayload(result).messages[0]).toMatchObject({
        eventId: "short-tag",
        subject: "order-info",
      });
    });

    it("filters by subject and by senderPubkey", async () => {
      const fixture = () => [
        buildMockMessage({
          id: "inquiry",
          senderPubkey: "sender-a",
          tags: [["subject", "listing-inquiry"]],
        }),
        buildMockMessage({
          id: "order-msg",
          senderPubkey: "sender-b",
          tags: [["subject", "order-info"]],
        }),
      ];
      const tool = getCallback();

      jest
        .mocked(fetchAllMessagesFromDb)
        .mockResolvedValueOnce(fixture() as any);
      const bySubject = await tool({ subject: "order-info" });
      expect(
        textPayload(bySubject).messages.map((m: any) => m.eventId)
      ).toEqual(["order-msg"]);

      jest
        .mocked(fetchAllMessagesFromDb)
        .mockResolvedValueOnce(fixture() as any);
      const bySender = await tool({ senderPubkey: "sender-a" });
      expect(textPayload(bySender).messages.map((m: any) => m.eventId)).toEqual(
        ["inquiry"]
      );
    });

    it("finds a subject or sender match that sits beyond the first limit * 3 messages", async () => {
      const fixture = () => [
        ...Array.from({ length: 5 }, (_, i) =>
          buildMockMessage({
            id: `noise-${i}`,
            senderPubkey: "noisy-sender",
            tags: [["subject", "listing-inquiry"]],
          })
        ),
        buildMockMessage({
          id: "late-order",
          senderPubkey: "late-sender",
          tags: [["subject", "order-info"]],
        }),
      ];
      const tool = getCallback();

      jest
        .mocked(fetchAllMessagesFromDb)
        .mockResolvedValueOnce(fixture() as any);
      const bySubject = await tool({ subject: "order-info", limit: 1 });
      expect(
        textPayload(bySubject).messages.map((m: any) => m.eventId)
      ).toEqual(["late-order"]);

      jest
        .mocked(fetchAllMessagesFromDb)
        .mockResolvedValueOnce(fixture() as any);
      const bySender = await tool({ senderPubkey: "late-sender", limit: 1 });
      expect(textPayload(bySender).messages.map((m: any) => m.eventId)).toEqual(
        ["late-order"]
      );
    });

    it("reports hasMore only when another message matches the filter", async () => {
      const fixture = () => [
        buildMockMessage({ id: "o1", tags: [["subject", "order-info"]] }),
        buildMockMessage({ id: "i1", tags: [["subject", "listing-inquiry"]] }),
        buildMockMessage({ id: "o2", tags: [["subject", "order-info"]] }),
      ];
      const tool = getCallback();

      jest
        .mocked(fetchAllMessagesFromDb)
        .mockResolvedValueOnce(fixture() as any);
      const first = textPayload(
        await tool({ subject: "order-info", limit: 1 })
      );
      expect(first.messages.map((m: any) => m.eventId)).toEqual(["o1"]);
      expect(first.hasMore).toBe(true);

      jest
        .mocked(fetchAllMessagesFromDb)
        .mockResolvedValueOnce(fixture() as any);
      const all = textPayload(await tool({ subject: "order-info", limit: 2 }));
      expect(all.messages).toHaveLength(2);
      expect(all.hasMore).toBe(false);
    });

    it("respects limit and sets hasMore based on the pre-limit candidate count", async () => {
      jest
        .mocked(fetchAllMessagesFromDb)
        .mockResolvedValueOnce([
          buildMockMessage({ id: "m1" }),
          buildMockMessage({ id: "m2" }),
          buildMockMessage({ id: "m3" }),
          buildMockMessage({ id: "m4" }),
        ] as any);
      const tool = getCallback();

      const result = await tool({ limit: 2 });

      const payload = textPayload(result);
      expect(payload.messages).toHaveLength(2);
      expect(payload.total).toBe(2);
      expect(payload.hasMore).toBe(true);
    });

    it("extracts orderId/productAddress/address from tags, defaulting to null when absent", async () => {
      jest.mocked(fetchAllMessagesFromDb).mockResolvedValueOnce([
        buildMockMessage({
          id: "with-order-tags",
          tags: [
            ["order", "order-1"],
            ["a", "30402:seller:dtag"],
            ["address", "123 Main St"],
          ],
        }),
        buildMockMessage({ id: "plain", tags: [] }),
      ] as any);
      const tool = getCallback();

      const result = await tool({});

      const payload = textPayload(result);
      const withTags = payload.messages.find(
        (m: any) => m.eventId === "with-order-tags"
      );
      expect(withTags).toMatchObject({
        orderId: "order-1",
        productAddress: "30402:seller:dtag",
        address: "123 Main St",
      });
      const plain = payload.messages.find((m: any) => m.eventId === "plain");
      expect(plain).toMatchObject({
        orderId: null,
        productAddress: null,
        address: null,
      });
    });

    it("returns errorResponse when fetchAllMessagesFromDb throws", async () => {
      jest
        .mocked(fetchAllMessagesFromDb)
        .mockRejectedValueOnce(new Error("db offline"));
      const tool = getCallback();

      const result = await tool({});

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toBe("Failed to list messages");
    });

    it("falls back to 'Unknown error' when a non-Error value is thrown", async () => {
      jest.mocked(fetchAllMessagesFromDb).mockRejectedValueOnce("raw failure");
      const tool = getCallback();

      const result = await tool({});

      expect(textPayload(result).details).toBe("Unknown error");
    });
  });

  describe("mark_messages_read", () => {
    function getCallback() {
      return getTool(
        registerToolsForTest(fullAccessApiKey),
        "mark_messages_read"
      );
    }

    function mockPool() {
      const client = { query: jest.fn(), release: jest.fn() };
      const pool = { connect: jest.fn().mockResolvedValue(client) };
      jest.mocked(getDbPool).mockReturnValue(pool as any);
      return { pool, client };
    }

    it("does not call getAgentSigner — no signer is required for this tool", async () => {
      mockPool();
      const tool = getCallback();

      await tool({ messageIds: ["msg-1"] });

      expect(getAgentSigner).not.toHaveBeenCalled();
    });

    it("returns a permission error for a non-full_access key without touching the db", async () => {
      const { pool } = mockPool();
      const callbacks = registerToolsForTest(readOnlyApiKey);
      const tool = getTool(callbacks, "mark_messages_read");

      const result = await tool({ messageIds: ["msg-1"] });

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toMatch(/Insufficient permissions/i);
      expect(pool.connect).not.toHaveBeenCalled();
    });

    it("marks the given message ids as read for the caller's pubkey and releases the client", async () => {
      const { client } = mockPool();
      client.query.mockResolvedValue({ rowCount: 2 });
      const tool = getCallback();

      const result = await tool({ messageIds: ["msg-1", "msg-2"] });

      expect(client.query).toHaveBeenCalledWith(
        expect.stringMatching(
          /UPDATE message_events[\s\S]*WHERE id = ANY\(\$1\)[\s\S]*pubkey = \$2[\s\S]*jsonb_array_elements\(tags\)/
        ),
        [["msg-1", "msg-2"], TEST_PUBKEY]
      );
      expect(client.release).toHaveBeenCalledTimes(1);
      const payload = textPayload(result);
      expect(payload.markedRead).toBe(2);
      expect(payload.messageIds).toEqual(["msg-1", "msg-2"]);
    });

    it("reports rowCount (0 when no message belongs to the caller) instead of input length", async () => {
      const { client } = mockPool();
      client.query.mockResolvedValue({ rowCount: 0 });
      const tool = getCallback();

      const result = await tool({ messageIds: ["other-users-msg"] });

      expect(client.query).toHaveBeenCalledWith(
        expect.stringContaining("pubkey = $2"),
        [["other-users-msg"], TEST_PUBKEY]
      );
      const payload = textPayload(result);
      expect(payload.markedRead).toBe(0);
      expect(payload.messageIds).toEqual(["other-users-msg"]);
    });

    it("skips querying the db and returns markedRead: 0 when messageIds is empty", async () => {
      const { pool } = mockPool();
      const tool = getCallback();

      const result = await tool({ messageIds: [] });

      expect(pool.connect).not.toHaveBeenCalled();
      const payload = textPayload(result);
      expect(payload.markedRead).toBe(0);
      expect(payload.messageIds).toEqual([]);
    });

    it("releases the client even when the query throws, and returns errorResponse", async () => {
      const { client } = mockPool();
      client.query.mockRejectedValueOnce(new Error("db offline"));
      const tool = getCallback();

      const result = await tool({ messageIds: ["msg-1"] });

      expect(client.release).toHaveBeenCalledTimes(1);
      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toBe("Failed to mark messages as read");
    });

    it("falls back to 'Unknown error' when a non-Error value is thrown", async () => {
      const { client } = mockPool();
      client.query.mockRejectedValueOnce("raw failure");
      const tool = getCallback();

      const result = await tool({ messageIds: ["msg-1"] });

      expect(textPayload(result).details).toBe("Unknown error");
    });

    it("does not attempt to release a client when pool.connect itself rejects", async () => {
      const client = { query: jest.fn(), release: jest.fn() };
      const pool = {
        connect: jest.fn().mockRejectedValue(new Error("pool exhausted")),
      };
      jest.mocked(getDbPool).mockReturnValue(pool as any);
      const tool = getCallback();

      const result = await tool({ messageIds: ["msg-1"] });

      expect(client.release).not.toHaveBeenCalled();
      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toBe("Failed to mark messages as read");
    });
  });
});

describe("registerWriteTools — (relay & media configuration)", () => {
  const PHASE_3_TOOLS = [
    "set_relay_list",
    "set_blossom_servers",
    "upload_media",
  ];

  describe.each(PHASE_3_TOOLS)("%s — shared guards", (toolName) => {
    it("returns a permission error when apiKey.permissions is not full_access", async () => {
      const callbacks = registerToolsForTest(readOnlyApiKey);
      const tool = getTool(callbacks, toolName);

      const result = await tool({});

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toMatch(/Insufficient permissions/i);
      expect(getAgentSigner).not.toHaveBeenCalled();
    });

    it("returns a no-signer error when getAgentSigner resolves null", async () => {
      jest.mocked(getAgentSigner).mockResolvedValueOnce(null);
      const callbacks = registerToolsForTest(fullAccessApiKey);
      const tool = getTool(callbacks, toolName);

      const result = await tool({});

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toMatch(/No signing key configured/i);
    });
  });

  describe("set_relay_list", () => {
    function getCallback() {
      return getTool(registerToolsForTest(fullAccessApiKey), "set_relay_list");
    }

    it("maps type='read'/'write' to a 3-element tag and omits the type element for 'both'/unset", async () => {
      const tool = getCallback();

      const result = await tool({
        relays: [
          { url: "wss://read.example", type: "read" },
          { url: "wss://write.example", type: "write" },
          { url: "wss://both.example", type: "both" },
          { url: "wss://unset.example" },
        ],
      });

      const template = jest.mocked(signAndPublishEvent).mock
        .calls[0]![1] as any;
      expect(template.kind).toBe(10002);
      expect(template.tags).toEqual([
        ["r", "wss://read.example", "read"],
        ["r", "wss://write.example", "write"],
        ["r", "wss://both.example"],
        ["r", "wss://unset.example"],
      ]);
      expect(cacheEvent).toHaveBeenCalledTimes(1);
      const payload = textPayload(result);
      expect(payload.relayCount).toBe(4);
      expect(payload.relays).toEqual([
        { url: "wss://read.example", type: "read" },
        { url: "wss://write.example", type: "write" },
        { url: "wss://both.example", type: "both" },
        { url: "wss://unset.example" },
      ]);
    });

    it("returns errorResponse when signAndPublishEvent throws", async () => {
      jest
        .mocked(signAndPublishEvent)
        .mockRejectedValueOnce(new Error("relay down"));
      const tool = getCallback();

      const result = await tool({
        relays: [{ url: "wss://read.example", type: "read" }],
      });

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toBe("Failed to set relay list");
    });

    it("falls back to 'Unknown error' when a non-Error value is thrown", async () => {
      jest.mocked(signAndPublishEvent).mockRejectedValueOnce("raw failure");
      const tool = getCallback();

      const result = await tool({
        relays: [{ url: "wss://read.example", type: "read" }],
      });

      expect(textPayload(result).details).toBe("Unknown error");
    });
  });

  describe("set_blossom_servers", () => {
    function getCallback() {
      return getTool(
        registerToolsForTest(fullAccessApiKey),
        "set_blossom_servers"
      );
    }

    it("builds one ['server', url] tag per server on a kind:10063 event and caches it", async () => {
      const tool = getCallback();

      const result = await tool({
        servers: ["https://cdn1.example", "https://cdn2.example"],
      });

      const template = jest.mocked(signAndPublishEvent).mock
        .calls[0]![1] as any;
      expect(template.kind).toBe(10063);
      expect(template.tags).toEqual([
        ["server", "https://cdn1.example"],
        ["server", "https://cdn2.example"],
      ]);
      expect(cacheEvent).toHaveBeenCalledTimes(1);
      expect(textPayload(result).serverCount).toBe(2);
    });

    it("returns errorResponse when signAndPublishEvent throws", async () => {
      jest
        .mocked(signAndPublishEvent)
        .mockRejectedValueOnce(new Error("relay down"));
      const tool = getCallback();

      const result = await tool({ servers: ["https://cdn1.example"] });

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toBe("Failed to set blossom servers");
    });

    it("falls back to 'Unknown error' when a non-Error value is thrown", async () => {
      jest.mocked(signAndPublishEvent).mockRejectedValueOnce("raw failure");
      const tool = getCallback();

      const result = await tool({ servers: ["https://cdn1.example"] });

      expect(textPayload(result).details).toBe("Unknown error");
    });
  });

  describe("upload_media", () => {
    function getCallback() {
      return getTool(registerToolsForTest(fullAccessApiKey), "upload_media");
    }

    function mockFetchResponse(
      body: unknown,
      overrides: Partial<{ ok: boolean; status: number; text: string }> = {}
    ) {
      const response = {
        ok: overrides.ok ?? true,
        status: overrides.status ?? 200,
        json: jest.fn().mockResolvedValue(body),
        text: jest.fn().mockResolvedValue(overrides.text ?? ""),
      };
      jest.mocked(global.fetch as jest.Mock).mockResolvedValue(response as any);
      return response;
    }

    it("computes the sha256 hash of the decoded base64 file and includes it in the auth event's x tag", async () => {
      mockFetchResponse({
        url: "https://blossom.example/file.png",
        sha256: "server-hash",
        size: 3,
      });
      const tool = getCallback();

      await tool({
        fileBase64: Buffer.from("abc").toString("base64"),
        fileName: "file.png",
        mimeType: "image/png",
        serverUrl: "https://blossom.example",
      });

      expect(mockSigner.sign).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 24242,
          content: "Upload file.png",
          tags: expect.arrayContaining([
            ["t", "upload"],
            [
              "x",
              "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
            ],
            ["size", "3"],
          ]),
        })
      );
    });

    it("defaults serverUrl to https://cdn.nostrcheck.me when not provided", async () => {
      mockFetchResponse({ url: "https://cdn.nostrcheck.me/file.png" });
      const tool = getCallback();

      await tool({
        fileBase64: Buffer.from("abc").toString("base64"),
        fileName: "file.png",
        mimeType: "image/png",
      });

      expect(global.fetch).toHaveBeenCalledWith(
        "https://cdn.nostrcheck.me/upload",
        expect.objectContaining({ method: "PUT" })
      );
    });

    it("returns errorResponse with the server's status and body when the upload response is not ok", async () => {
      mockFetchResponse({}, { ok: false, status: 413, text: "file too large" });
      const tool = getCallback();

      const result = await tool({
        fileBase64: Buffer.from("abc").toString("base64"),
        fileName: "file.png",
        mimeType: "image/png",
      });

      expect(result.isError).toBe(true);
      const payload = textPayload(result);
      expect(payload.error).toBe("Upload failed");
      expect(payload.details).toContain("413");
      expect(payload.details).toContain("file too large");
    });

    it("falls back to the locally-computed hash and size when the server omits them", async () => {
      mockFetchResponse({ url: "https://blossom.example/file.png" });
      const tool = getCallback();

      const result = await tool({
        fileBase64: Buffer.from("abc").toString("base64"),
        fileName: "file.png",
        mimeType: "image/png",
        serverUrl: "https://blossom.example",
      });

      const payload = textPayload(result);
      expect(payload.sha256).toBe(
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
      );
      expect(payload.size).toBe(3);
    });

    it("returns the server's own url/sha256/size when provided", async () => {
      mockFetchResponse({
        url: "https://blossom.example/file.png",
        sha256: "server-hash",
        size: 999,
      });
      const tool = getCallback();

      const result = await tool({
        fileBase64: Buffer.from("abc").toString("base64"),
        fileName: "file.png",
        mimeType: "image/png",
        serverUrl: "https://blossom.example",
      });

      const payload = textPayload(result);
      expect(payload).toMatchObject({
        url: "https://blossom.example/file.png",
        sha256: "server-hash",
        size: 999,
        serverUrl: "https://blossom.example",
      });
    });

    it("returns errorResponse when the upload throws (e.g. network failure)", async () => {
      jest
        .mocked(global.fetch as jest.Mock)
        .mockRejectedValueOnce(new Error("network down"));
      const tool = getCallback();

      const result = await tool({
        fileBase64: Buffer.from("abc").toString("base64"),
        fileName: "file.png",
        mimeType: "image/png",
      });

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toBe("Failed to upload media");
    });

    it("falls back to 'Unknown error' when a non-Error value is thrown", async () => {
      jest
        .mocked(global.fetch as jest.Mock)
        .mockRejectedValueOnce("raw failure");
      const tool = getCallback();

      const result = await tool({
        fileBase64: Buffer.from("abc").toString("base64"),
        fileName: "file.png",
        mimeType: "image/png",
      });

      expect(textPayload(result).details).toBe("Unknown error");
    });

    it.each([
      ["http://127.0.0.1:8080"],
      ["http://169.254.169.254"],
      ["https://localhost"],
      ["https://127.0.0.1"],
      ["https://169.254.169.254"],
      ["https://[::1]"],
      ["https://user:pass@cdn.nostrcheck.me"],
      ["https://cdn.nostrcheck.me:8443"],
    ])(
      "rejects unsafe serverUrl '%s' before signing or calling fetch",
      async (unsafeUrl) => {
        const tool = getCallback();

        const result = await tool({
          fileBase64: Buffer.from("abc").toString("base64"),
          fileName: "probe.txt",
          mimeType: "text/plain",
          serverUrl: unsafeUrl,
        });

        expect(result.isError).toBe(true);
        expect(textPayload(result).error).toBe("Invalid serverUrl");
        expect(mockSigner.sign).not.toHaveBeenCalled();
        expect(global.fetch).not.toHaveBeenCalled();
      }
    );

    it("rejects serverUrl resolving to a private IP via DNS without calling fetch", async () => {
      mockDnsPromisesLookup.mockResolvedValueOnce([
        { family: 4, address: "10.0.0.1" },
      ]);
      const tool = getCallback();

      const result = await tool({
        fileBase64: Buffer.from("abc").toString("base64"),
        fileName: "probe.txt",
        mimeType: "text/plain",
        serverUrl: "https://internal.example",
      });

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toBe("Invalid serverUrl");
      expect(mockSigner.sign).not.toHaveBeenCalled();
      expect(global.fetch).not.toHaveBeenCalled();
    });

    it("sends PUT with redirect: 'manual' and rejects 3xx/opaqueredirect responses", async () => {
      const cancel = jest.fn().mockResolvedValue(undefined);
      jest.mocked(global.fetch as jest.Mock).mockResolvedValueOnce({
        ok: false,
        status: 302,
        type: "opaqueredirect",
        body: { cancel },
      } as any);
      const tool = getCallback();

      const result = await tool({
        fileBase64: Buffer.from("abc").toString("base64"),
        fileName: "file.png",
        mimeType: "image/png",
        serverUrl: "https://blossom.example",
      });

      expect(global.fetch).toHaveBeenCalledWith(
        "https://blossom.example/upload",
        expect.objectContaining({
          method: "PUT",
          redirect: "manual",
        })
      );
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toBe("Upload failed");
      expect(textPayload(result).details).toContain(
        "redirects are not allowed"
      );
    });

    it("rejects oversized success responses based on Content-Length without buffering", async () => {
      const cancel = jest.fn().mockResolvedValue(undefined);
      const json = jest.fn();
      jest.mocked(global.fetch as jest.Mock).mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: {
          get: (name: string) =>
            name.toLowerCase() === "content-length" ? "1048576" : null,
        },
        body: { cancel },
        json,
      } as any);
      const tool = getCallback();

      const result = await tool({
        fileBase64: Buffer.from("abc").toString("base64"),
        fileName: "file.png",
        mimeType: "image/png",
        serverUrl: "https://blossom.example",
      });

      expect(cancel).toHaveBeenCalledTimes(1);
      expect(json).not.toHaveBeenCalled();
      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toBe("Upload failed");
      expect(textPayload(result).details).toContain("maximum allowed size");
    });
  });
});

describe("registerWriteTools — (discount codes)", () => {
  const PHASE_4_TOOLS = [
    "create_discount_code",
    "delete_discount_code",
    "list_discount_codes",
  ];

  function mockFetchJson(
    body: unknown,
    overrides: Partial<{ ok: boolean; status: number }> = {}
  ) {
    const response = {
      ok: overrides.ok ?? true,
      status: overrides.status ?? 200,
      json: jest.fn().mockResolvedValue(body),
    };
    invokeDiscountCodesMock.mockResolvedValue(response as any);
    return response;
  }

  describe.each(PHASE_4_TOOLS)("%s — shared guards", (toolName) => {
    it("returns a permission error when apiKey.permissions is not full_access", async () => {
      const callbacks = registerToolsForTest(readOnlyApiKey);
      const tool = getTool(callbacks, toolName);

      const result = await tool({});

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toMatch(/Insufficient permissions/i);
      expect(getAgentSigner).not.toHaveBeenCalled();
    });

    it("returns a no-signer error when getAgentSigner resolves null", async () => {
      jest.mocked(getAgentSigner).mockResolvedValueOnce(null);
      const callbacks = registerToolsForTest(fullAccessApiKey);
      const tool = getTool(callbacks, toolName);

      const result = await tool({});

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toMatch(/No signing key configured/i);
    });
  });

  describe("create_discount_code", () => {
    function getCallback() {
      return getTool(
        registerToolsForTest(fullAccessApiKey),
        "create_discount_code"
      );
    }

    it("POSTs the signed create-proof header and code/pubkey/discountPercentage/expiration in the body", async () => {
      mockFetchJson({});
      const tool = getCallback();

      const result = await tool({
        code: "SUMMER20",
        discountPercentage: 20,
        expiration: 2_000_000_000,
      });

      expect(invokeDiscountCodesMock).toHaveBeenCalledWith(
        expect.objectContaining({
          method: "POST",
          path: "/api/db/discount-codes",
          headers: expect.objectContaining({
            "Content-Type": "application/json",
          }),
          body: {
            code: "SUMMER20",
            pubkey: TEST_PUBKEY,
            discountPercentage: 20,
            expiration: 2_000_000_000,
          },
        })
      );
      const [init] = invokeDiscountCodesMock.mock.calls[0]!;
      const signedEvent = JSON.parse(init.headers["x-signed-event"]);
      expect(signedEvent.tags).toEqual(
        expect.arrayContaining([
          ["action", "create_discount_code"],
          ["method", "POST"],
          ["path", "/api/db/discount-codes"],
          ["pubkey", TEST_PUBKEY],
          ["code", "SUMMER20"],
          ["discountPercentage", "20"],
        ])
      );
      const payload = textPayload(result);
      expect(payload).toMatchObject({
        code: "SUMMER20",
        discountPercentage: 20,
        expiration: 2_000_000_000,
      });
    });

    it("omits the expiration field from the signed proof when not provided", async () => {
      mockFetchJson({});
      const tool = getCallback();

      await tool({ code: "SUMMER20", discountPercentage: 20 });

      const [init] = invokeDiscountCodesMock.mock.calls[0]!;
      const signedEvent = JSON.parse(init.headers["x-signed-event"]);
      expect(
        signedEvent.tags.some((t: string[]) => t[0] === "expiration")
      ).toBe(false);
    });

    it("returns errorResponse with the API's error message when the response is not ok", async () => {
      mockFetchJson(
        { error: "Code already exists" },
        { ok: false, status: 409 }
      );
      const tool = getCallback();

      const result = await tool({ code: "SUMMER20", discountPercentage: 20 });

      expect(result.isError).toBe(true);
      const payload = textPayload(result);
      expect(payload.error).toBe("Failed to create discount code");
      expect(payload.details).toBe("Code already exists");
    });

    it("returns errorResponse when fetch throws", async () => {
      invokeDiscountCodesMock.mockRejectedValueOnce(new Error("network down"));
      const tool = getCallback();

      const result = await tool({ code: "SUMMER20", discountPercentage: 20 });

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toBe("Failed to create discount code");
    });

    it("falls back to 'Unknown error' when a non-Error value is thrown", async () => {
      invokeDiscountCodesMock.mockRejectedValueOnce("raw failure");
      const tool = getCallback();

      const result = await tool({ code: "SUMMER20", discountPercentage: 20 });

      expect(textPayload(result).details).toBe("Unknown error");
    });

    it("falls back to 'Unknown error' when the API's error response omits an error message", async () => {
      mockFetchJson({}, { ok: false, status: 500 });
      const tool = getCallback();

      const result = await tool({ code: "SUMMER20", discountPercentage: 20 });

      expect(textPayload(result).details).toBe("Unknown error");
    });
  });

  describe("delete_discount_code", () => {
    function getCallback() {
      return getTool(
        registerToolsForTest(fullAccessApiKey),
        "delete_discount_code"
      );
    }

    it("sends a DELETE with the signed delete-proof header and code/pubkey in the body", async () => {
      mockFetchJson({});
      const tool = getCallback();

      const result = await tool({ code: "SUMMER20" });

      expect(invokeDiscountCodesMock).toHaveBeenCalledWith(
        expect.objectContaining({
          method: "DELETE",
          path: "/api/db/discount-codes",
          body: { code: "SUMMER20", pubkey: TEST_PUBKEY },
        })
      );
      const [init] = invokeDiscountCodesMock.mock.calls[0]!;
      const signedEvent = JSON.parse(init.headers["x-signed-event"]);
      expect(signedEvent.tags).toEqual(
        expect.arrayContaining([
          ["action", "delete_discount_code"],
          ["method", "DELETE"],
          ["code", "SUMMER20"],
        ])
      );
      expect(textPayload(result)).toMatchObject({
        code: "SUMMER20",
        deleted: true,
      });
    });

    it("returns errorResponse with the API's error message when the response is not ok", async () => {
      mockFetchJson({ error: "Code not found" }, { ok: false, status: 404 });
      const tool = getCallback();

      const result = await tool({ code: "UNKNOWN" });

      expect(result.isError).toBe(true);
      const payload = textPayload(result);
      expect(payload.error).toBe("Failed to delete discount code");
      expect(payload.details).toBe("Code not found");
    });

    it("returns errorResponse when fetch throws", async () => {
      invokeDiscountCodesMock.mockRejectedValueOnce(new Error("network down"));
      const tool = getCallback();

      const result = await tool({ code: "SUMMER20" });

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toBe("Failed to delete discount code");
    });

    it("falls back to 'Unknown error' when a non-Error value is thrown", async () => {
      invokeDiscountCodesMock.mockRejectedValueOnce("raw failure");
      const tool = getCallback();

      const result = await tool({ code: "SUMMER20" });

      expect(textPayload(result).details).toBe("Unknown error");
    });

    it("falls back to 'Unknown error' when the API's error response omits an error message", async () => {
      mockFetchJson({}, { ok: false, status: 500 });
      const tool = getCallback();

      const result = await tool({ code: "SUMMER20" });

      expect(textPayload(result).details).toBe("Unknown error");
    });
  });

  describe("list_discount_codes", () => {
    function getCallback() {
      return getTool(
        registerToolsForTest(fullAccessApiKey),
        "list_discount_codes"
      );
    }

    it("requests with pubkey as a query param and a signed list-proof header", async () => {
      mockFetchJson([]);
      const tool = getCallback();

      await tool({});

      expect(invokeDiscountCodesMock).toHaveBeenCalledWith(
        expect.objectContaining({
          method: "GET",
          path: `/api/db/discount-codes?pubkey=${TEST_PUBKEY}`,
          headers: expect.objectContaining({
            "x-signed-event": expect.any(String),
          }),
        })
      );
      const [init] = invokeDiscountCodesMock.mock.calls[0]!;
      const signedEvent = JSON.parse(init.headers["x-signed-event"]);
      expect(signedEvent.tags).toEqual(
        expect.arrayContaining([
          ["action", "list_discount_codes"],
          ["method", "GET"],
          ["pubkey", TEST_PUBKEY],
        ])
      );
    });

    it("returns count=data.length and codes=data for a normal array response", async () => {
      mockFetchJson([{ code: "SUMMER20" }, { code: "VIP" }]);
      const tool = getCallback();

      const result = await tool({});

      expect(textPayload(result)).toMatchObject({
        count: 2,
        codes: [{ code: "SUMMER20" }, { code: "VIP" }],
      });
    });

    it("returns count=0 and codes=data when the API response is not an array", async () => {
      mockFetchJson({ error: "unexpected shape" });
      const tool = getCallback();

      const result = await tool({});

      expect(textPayload(result)).toMatchObject({
        count: 0,
        codes: { error: "unexpected shape" },
      });
    });

    it("returns errorResponse when fetch throws", async () => {
      invokeDiscountCodesMock.mockRejectedValueOnce(new Error("network down"));
      const tool = getCallback();

      const result = await tool({});

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toBe("Failed to list discount codes");
    });

    it("falls back to 'Unknown error' when a non-Error value is thrown", async () => {
      invokeDiscountCodesMock.mockRejectedValueOnce("raw failure");
      const tool = getCallback();

      const result = await tool({});

      expect(textPayload(result).details).toBe("Unknown error");
    });
  });
});

describe("registerWriteTools — (Cashu payments)", () => {
  const PHASE_5_TOOLS = [
    "get_cashu_balance",
    "receive_cashu_tokens",
    "set_cashu_mints",
    "send_cashu_payment",
  ];

  beforeEach(() => {
    jest
      .mocked(getDefaultRelays)
      .mockReturnValue(["wss://relay.damus.io", "wss://nos.lol"]);
  });

  describe.each(PHASE_5_TOOLS)("%s — shared guards", (toolName) => {
    it("returns a permission error when apiKey.permissions is not full_access", async () => {
      const callbacks = registerToolsForTest(readOnlyApiKey);
      const tool = getTool(callbacks, toolName);

      const result = await tool({});

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toMatch(/Insufficient permissions/i);
      expect(getAgentSigner).not.toHaveBeenCalled();
    });

    it("returns a no-signer error when getAgentSigner resolves null", async () => {
      jest.mocked(getAgentSigner).mockResolvedValueOnce(null);
      const callbacks = registerToolsForTest(fullAccessApiKey);
      const tool = getTool(callbacks, toolName);

      const result = await tool({});

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toMatch(/No signing key configured/i);
    });
  });

  describe("get_cashu_balance", () => {
    function getCallback() {
      return getTool(
        registerToolsForTest(fullAccessApiKey),
        "get_cashu_balance"
      );
    }

    it("reads the signer's wallet and reports sats", async () => {
      jest.mocked(getAgentWalletBalance).mockResolvedValueOnce({
        totalBalance: 7,
        mintBalances: { "https://mint.example": 7 },
        proofEventCount: 2,
      });
      const tool = getCallback();

      const result = await tool({});

      expect(getAgentWalletBalance).toHaveBeenCalledWith(mockSigner, undefined);
      expect(textPayload(result)).toMatchObject({
        success: true,
        totalBalance: 7,
        unit: "sats",
        mintBalances: { "https://mint.example": 7 },
        proofEventCount: 2,
      });
    });

    it("passes the mint filter through", async () => {
      jest.mocked(getAgentWalletBalance).mockResolvedValueOnce({
        totalBalance: 0,
        mintBalances: {},
        proofEventCount: 0,
      });
      const tool = getCallback();

      await tool({ mintUrl: "https://mint.example" });

      expect(getAgentWalletBalance).toHaveBeenCalledWith(
        mockSigner,
        "https://mint.example"
      );
    });

    it("returns the wallet error's title and details", async () => {
      jest
        .mocked(getAgentWalletBalance)
        .mockRejectedValueOnce(new AgentWalletError("Wallet title", "why"));
      const tool = getCallback();

      const result = await tool({});

      expect(result.isError).toBe(true);
      expect(textPayload(result)).toMatchObject({
        error: "Wallet title",
        details: "why",
      });
    });

    it("returns errorResponse for unexpected failures", async () => {
      jest
        .mocked(getAgentWalletBalance)
        .mockRejectedValueOnce(new Error("db offline"));
      const tool = getCallback();

      const result = await tool({});

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toBe("Failed to get Cashu balance");
      expect(textPayload(result).details).toBe("db offline");
    });

    it("falls back to 'Unknown error' when a non-Error value is thrown", async () => {
      jest.mocked(getAgentWalletBalance).mockRejectedValueOnce("raw failure");
      const tool = getCallback();

      const result = await tool({});

      expect(textPayload(result).details).toBe("Unknown error");
    });
  });

  describe("receive_cashu_tokens", () => {
    function getCallback() {
      return getTool(
        registerToolsForTest(fullAccessApiKey),
        "receive_cashu_tokens"
      );
    }

    it("hands the token to the wallet and returns what was stored", async () => {
      jest.mocked(receiveAgentCashuToken).mockResolvedValueOnce({
        eventId: "evt-1",
        persisted: true,
        amount: 15,
        mint: "https://mint.example",
        proofCount: 2,
      });
      const tool = getCallback();

      const result = await tool({ token: "cashu-token" });

      expect(receiveAgentCashuToken).toHaveBeenCalledWith(
        mockSigner,
        "cashu-token"
      );
      expect(textPayload(result)).toMatchObject({
        success: true,
        eventId: "evt-1",
        amount: 15,
        mint: "https://mint.example",
        proofCount: 2,
      });
    });

    it("returns the wallet error's title and details, e.g. a spent token", async () => {
      jest
        .mocked(receiveAgentCashuToken)
        .mockRejectedValueOnce(
          new AgentWalletError(
            "Failed to receive Cashu tokens",
            "Token already spent."
          )
        );
      const tool = getCallback();

      const result = await tool({ token: "cashu-token" });

      expect(result.isError).toBe(true);
      expect(textPayload(result)).toMatchObject({
        error: "Failed to receive Cashu tokens",
        details: "Token already spent.",
      });
    });

    it("returns errorResponse for unexpected failures", async () => {
      jest
        .mocked(receiveAgentCashuToken)
        .mockRejectedValueOnce(new Error("database offline"));
      const tool = getCallback();

      const result = await tool({ token: "cashu-token" });

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toBe("Failed to receive Cashu tokens");
      expect(textPayload(result).details).toBe("database offline");
    });

    it("falls back to 'Unknown error' when a non-Error value is thrown", async () => {
      jest.mocked(receiveAgentCashuToken).mockRejectedValueOnce("raw failure");
      const tool = getCallback();

      const result = await tool({ token: "cashu-token" });

      expect(textPayload(result).details).toBe("Unknown error");
    });
  });

  describe("set_cashu_mints", () => {
    function getCallback() {
      return getTool(registerToolsForTest(fullAccessApiKey), "set_cashu_mints");
    }

    it("encrypts the mint list to self and tags relay hints on a kind:17375 event keyed by d=pubkey", async () => {
      const tool = getCallback();

      const result = await tool({ mints: ["https://mint.example"] });

      expect(mockSigner.encrypt).toHaveBeenCalledWith(
        TEST_PUBKEY,
        JSON.stringify([["mint", "https://mint.example"]])
      );
      const template = jest.mocked(signAndPublishEvent).mock
        .calls[0]![1] as any;
      expect(template.kind).toBe(17375);
      expect(template.tags).toEqual([
        ["d", TEST_PUBKEY],
        ["relay", "wss://relay.damus.io"],
        ["relay", "wss://nos.lol"],
      ]);
      expect(textPayload(result)).toMatchObject({
        mints: ["https://mint.example"],
        mintCount: 1,
      });
    });

    it("returns errorResponse when signAndPublishEvent throws", async () => {
      jest
        .mocked(signAndPublishEvent)
        .mockRejectedValueOnce(new Error("relay down"));
      const tool = getCallback();

      const result = await tool({ mints: ["https://mint.example"] });

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toBe("Failed to set Cashu mints");
    });

    it("falls back to 'Unknown error' when a non-Error value is thrown", async () => {
      jest.mocked(signAndPublishEvent).mockRejectedValueOnce("raw failure");
      const tool = getCallback();

      const result = await tool({ mints: ["https://mint.example"] });

      expect(textPayload(result).details).toBe("Unknown error");
    });
  });

  describe("send_cashu_payment", () => {
    function getCallback() {
      return getTool(
        registerToolsForTest(fullAccessApiKey),
        "send_cashu_payment"
      );
    }

    it("pays the invoice from the signer's wallet and reports the outcome", async () => {
      jest.mocked(payInvoiceFromAgentWallet).mockResolvedValueOnce({
        paid: true,
        amount: 1000,
        fee: 10,
        mintUrl: "https://mint.example",
        change: 9,
        eventId: "evt-2",
        persisted: true,
      });
      const tool = getCallback();

      const result = await tool({
        invoice: "lnbc1invoice",
        mintUrl: "https://mint.example",
      });

      expect(payInvoiceFromAgentWallet).toHaveBeenCalledWith(
        mockSigner,
        "lnbc1invoice",
        "https://mint.example"
      );
      expect(textPayload(result)).toMatchObject({
        success: true,
        paid: true,
        amount: 1000,
        fee: 10,
        change: 9,
        mintUrl: "https://mint.example",
      });
    });

    it("leaves the mint to the wallet's default when none is given", async () => {
      jest.mocked(payInvoiceFromAgentWallet).mockResolvedValueOnce({
        paid: true,
        amount: 1,
        fee: 0,
        mintUrl: "https://mint.minibits.cash/Bitcoin",
        change: 0,
        eventId: null,
        persisted: true,
      });
      const tool = getCallback();

      await tool({ invoice: "lnbc1invoice" });

      expect(payInvoiceFromAgentWallet).toHaveBeenCalledWith(
        mockSigner,
        "lnbc1invoice",
        undefined
      );
    });

    it.each([
      ["Insufficient balance", "Need 105 sats but only have 10 sats"],
      ["No available proofs", "No Cashu proofs found for mint https://m"],
      ["Mint payment pending", "Melt quote is PENDING"],
      ["Cashu payment outcome unknown", "state check failed"],
      ["Cashu payment failed", "mint rejected the melt request"],
      ["Failed to send Cashu payment", "Mint host is not allowed"],
    ])("returns the wallet error '%s' as is", async (title, details) => {
      jest
        .mocked(payInvoiceFromAgentWallet)
        .mockRejectedValueOnce(new AgentWalletError(title, details));
      const tool = getCallback();

      const result = await tool({ invoice: "lnbc1invoice" });

      expect(result.isError).toBe(true);
      expect(textPayload(result)).toMatchObject({ error: title, details });
    });

    it("exposes recoveryToken in the error payload when staging swapped proofs fails", async () => {
      jest
        .mocked(payInvoiceFromAgentWallet)
        .mockRejectedValueOnce(
          new AgentWalletError(
            "Cashu payment failed",
            "Swapped 1070 sats at the mint, did not pay the invoice",
            "cashuBrecoverytoken"
          )
        );
      const tool = getCallback();

      const result = await tool({ invoice: "lnbc1invoice" });

      expect(result.isError).toBe(true);
      expect(textPayload(result)).toMatchObject({
        error: "Cashu payment failed",
        details: "Swapped 1070 sats at the mint, did not pay the invoice",
        recoveryToken: "cashuBrecoverytoken",
      });
    });

    it("returns errorResponse for unexpected failures", async () => {
      jest
        .mocked(payInvoiceFromAgentWallet)
        .mockRejectedValueOnce(new Error("mint unreachable"));
      const tool = getCallback();

      const result = await tool({ invoice: "lnbc1invoice" });

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toBe("Failed to send Cashu payment");
      expect(textPayload(result).details).toBe("mint unreachable");
    });

    it("falls back to 'Unknown error' when a non-Error value is thrown", async () => {
      jest
        .mocked(payInvoiceFromAgentWallet)
        .mockRejectedValueOnce("raw failure");
      const tool = getCallback();

      const result = await tool({ invoice: "lnbc1invoice" });

      expect(textPayload(result).details).toBe("Unknown error");
    });
  });
});

describe("registerWriteTools — (custom domain)", () => {
  beforeEach(() => {
    mockDnsResolveCname.mockImplementation((_domain: string, cb: any) =>
      cb(new Error("NXDOMAIN"))
    );
    mockDnsResolve4.mockImplementation((_domain: string, cb: any) =>
      cb(new Error("NXDOMAIN"))
    );
    mockDnsResolveTxt.mockImplementation(
      (
        _domain: string,
        cb: (err: Error | null, records?: string[][]) => void
      ) => cb(new Error("ENODATA"))
    );
  });

  // The record the caller publishes to show they control the domain.
  function ownershipRecordPublished(pubkey = TEST_PUBKEY) {
    mockDnsResolveTxt.mockImplementation(
      (host: string, cb: (err: Error | null, records?: string[][]) => void) =>
        host === "_shopstr-verify.shop.example.com"
          ? cb(null, [[`shopstr-verify=${pubkey}`]])
          : cb(new Error("ENODATA"))
    );
  }

  describe.each(["manage_custom_domain"])("%s — shared guards", (toolName) => {
    it("returns a permission error when apiKey.permissions is not full_access", async () => {
      const callbacks = registerToolsForTest(readOnlyApiKey);
      const tool = getTool(callbacks, toolName);

      const result = await tool({});

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toMatch(/Insufficient permissions/i);
      expect(getAgentSigner).not.toHaveBeenCalled();
    });

    it("returns a no-signer error when getAgentSigner resolves null", async () => {
      jest.mocked(getAgentSigner).mockResolvedValueOnce(null);
      const callbacks = registerToolsForTest(fullAccessApiKey);
      const tool = getTool(callbacks, toolName);

      const result = await tool({});

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toMatch(/No signing key configured/i);
    });
  });

  describe("manage_custom_domain", () => {
    function getCallback() {
      return getTool(
        registerToolsForTest(fullAccessApiKey),
        "manage_custom_domain"
      );
    }

    it("action='remove' deletes from custom_domains scoped to pubkey+domain, without any DNS lookup", async () => {
      const pool = { query: jest.fn().mockResolvedValue({ rowCount: 1 }) };
      jest.mocked(getDbPool).mockReturnValue(pool as any);
      const tool = getCallback();

      const result = await tool({
        action: "remove",
        domain: "shop.example.com",
      });

      expect(pool.query).toHaveBeenCalledWith(
        expect.stringContaining(
          "DELETE FROM custom_domains WHERE pubkey = $1 AND domain = $2"
        ),
        [TEST_PUBKEY, "shop.example.com"]
      );
      expect(mockDnsResolveCname).not.toHaveBeenCalled();
      expect(mockDnsResolve4).not.toHaveBeenCalled();
      expect(textPayload(result)).toMatchObject({
        domain: "shop.example.com",
        removed: true,
      });
    });

    it.each([
      "shopstr.market",
      "edge.shopstr.market",
      "shopstr.store",
      "edge.shopstr.store",
      "SHOPSTR.MARKET",
    ])(
      "treats a resolved CNAME of '%s' as a valid match and skips the A-record lookup",
      async (cname) => {
        mockDnsResolveCname.mockImplementationOnce((_domain: string, cb: any) =>
          cb(null, [cname])
        );
        const tool = getCallback();

        const result = await tool({
          action: "verify",
          domain: "shop.example.com",
        });

        const payload = textPayload(result);
        expect(payload.cnameOk).toBe(true);
        expect(payload.dnsOk).toBe(true);
        expect(mockDnsResolve4).not.toHaveBeenCalled();
      }
    );

    it("treats a successful CNAME lookup with an empty result as no CNAME, falling back to A records", async () => {
      mockDnsResolveCname.mockImplementationOnce((_domain: string, cb: any) =>
        cb(null, [])
      );
      mockDnsResolve4.mockImplementationOnce((_domain: string, cb: any) =>
        cb(null, ["34.111.179.208"])
      );
      const tool = getCallback();

      const result = await tool({
        action: "verify",
        domain: "shop.example.com",
      });

      const payload = textPayload(result);
      expect(payload.cnameOk).toBe(false);
      expect(payload.resolvedCname).toBeNull();
      expect(payload.aOk).toBe(true);
    });

    it("falls back to the A-record lookup when the CNAME lookup fails", async () => {
      mockDnsResolve4.mockImplementationOnce((_domain: string, cb: any) =>
        cb(null, ["34.111.179.208"])
      );
      const tool = getCallback();

      const result = await tool({
        action: "verify",
        domain: "shop.example.com",
      });

      const payload = textPayload(result);
      expect(payload.cnameOk).toBe(false);
      expect(payload.aOk).toBe(true);
      expect(payload.dnsOk).toBe(true);
      expect(mockDnsResolve4).toHaveBeenCalledTimes(1);
    });

    it("falls back to the A-record lookup when the CNAME resolves but doesn't match shopstr.market", async () => {
      mockDnsResolveCname.mockImplementationOnce((_domain: string, cb: any) =>
        cb(null, ["notshopstrmarket.example.com"])
      );
      mockDnsResolve4.mockImplementationOnce((_domain: string, cb: any) =>
        cb(null, ["34.111.179.208"])
      );
      const tool = getCallback();

      const result = await tool({
        action: "verify",
        domain: "shop.example.com",
      });

      const payload = textPayload(result);
      expect(payload.cnameOk).toBe(false);
      expect(payload.aOk).toBe(true);
      expect(mockDnsResolve4).toHaveBeenCalledTimes(1);
    });

    it("dnsOk is false and returns setup instructions when neither CNAME nor A record match", async () => {
      mockDnsResolve4.mockImplementationOnce((_domain: string, cb: any) =>
        cb(null, ["1.2.3.4"])
      );
      const tool = getCallback();

      const result = await tool({
        action: "verify",
        domain: "shop.example.com",
      });

      const payload = textPayload(result);
      expect(payload.dnsOk).toBe(false);
      expect(payload.aOk).toBe(false);
      expect(payload.instructions).toBe(
        `Please add a CNAME record pointing shop.example.com to shopstr.market, or an A record pointing to 34.111.179.208. Then add a TXT record at _shopstr-verify.shop.example.com with the value shopstr-verify=${TEST_PUBKEY}.`
      );
      expect(payload.instructions).not.toContain("milk.market");
      expect(payload.instructions).not.toContain("75.2.60.5");
    });

    it("action='verify' never writes to the database, regardless of DNS pass/fail", async () => {
      const pool = { query: jest.fn() };
      jest.mocked(getDbPool).mockReturnValue(pool as any);
      const tool = getCallback();

      await tool({ action: "verify", domain: "shop.example.com" });

      expect(pool.query).not.toHaveBeenCalled();
    });

    it("action='register' rejects with 'DNS verification failed' when DNS does not point to shopstr.market, without querying the db", async () => {
      const pool = { query: jest.fn() };
      jest.mocked(getDbPool).mockReturnValue(pool as any);
      const tool = getCallback();

      const result = await tool({
        action: "register",
        domain: "shop.example.com",
        shopSlug: "fresh-farm",
      });

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toBe("DNS verification failed");
      expect(textPayload(result).details).toBe(
        "Domain shop.example.com does not point to shopstr.market. Please configure your DNS first."
      );
      expect(textPayload(result).details).not.toContain("milk.market");
      expect(pool.query).not.toHaveBeenCalled();
    });

    function dnsPointsToShopstr() {
      mockDnsResolveCname.mockImplementationOnce((_domain: string, cb: any) =>
        cb(null, ["shopstr.market"])
      );
      ownershipRecordPublished();
    }

    it.each<[string, (() => void) | undefined]>([
      ["no ownership record", undefined],
      [
        "an ownership record for another pubkey",
        () => ownershipRecordPublished("b".repeat(64)),
      ],
    ])(
      "action='register' refuses a domain pointing at Shopstr with %s, without writing",
      async (_, publish) => {
        const { insertMock } = poolWithSlug("fresh-farm");
        mockDnsResolveCname.mockImplementationOnce(
          (
            _domain: string,
            cb: (err: Error | null, records?: string[]) => void
          ) => cb(null, ["shopstr.market"])
        );
        publish?.();
        const tool = getCallback();

        const result = await tool({
          action: "register",
          domain: "shop.example.com",
        });

        expect(result.isError).toBe(true);
        expect(textPayload(result).error).toBe("Ownership verification failed");
        expect(textPayload(result).details).toBe(
          `Add a TXT record at _shopstr-verify.shop.example.com with the value shopstr-verify=${TEST_PUBKEY}, then try again.`
        );
        expect(insertMock).not.toHaveBeenCalled();
      }
    );

    it("action='verify' reports the ownership record separately from DNS", async () => {
      mockDnsResolveCname.mockImplementationOnce(
        (
          _domain: string,
          cb: (err: Error | null, records?: string[]) => void
        ) => cb(null, ["shopstr.market"])
      );
      const tool = getCallback();

      const missing = textPayload(
        await tool({ action: "verify", domain: "shop.example.com" })
      );
      expect(missing).toMatchObject({
        dnsOk: true,
        ownershipOk: false,
        instructions: `Add a TXT record at _shopstr-verify.shop.example.com with the value shopstr-verify=${TEST_PUBKEY}.`,
      });

      dnsPointsToShopstr();
      const ready = textPayload(
        await tool({ action: "verify", domain: "shop.example.com" })
      );
      expect(ready).toMatchObject({
        dnsOk: true,
        ownershipOk: true,
        instructions: "DNS is correctly configured.",
      });
    });

    function poolWithSlug(slug: string | null, insert?: jest.Mock) {
      const insertMock = insert ?? jest.fn().mockResolvedValue({ rowCount: 1 });
      const query = jest.fn((sql: string, params?: unknown[]) =>
        sql.includes("FROM shop_slugs")
          ? Promise.resolve({ rows: slug ? [{ slug }] : [] })
          : insertMock(sql, params)
      );
      const pool = { query };
      jest.mocked(getDbPool).mockReturnValue(pool as any);
      return { pool, insertMock };
    }

    it("action='register' reads the slug from shop_slugs and asks for one when it is missing", async () => {
      const { pool } = poolWithSlug(null);
      dnsPointsToShopstr();
      const tool = getCallback();

      const result = await tool({
        action: "register",
        domain: "shop.example.com",
      });

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toBe("No shop slug");
      expect(pool.query).toHaveBeenCalledTimes(1);
      expect(pool.query).toHaveBeenCalledWith(
        expect.stringContaining("FROM shop_slugs"),
        [TEST_PUBKEY]
      );
    });

    it("action='register' rejects a shopSlug that is not the caller's own slug", async () => {
      const { insertMock } = poolWithSlug("fresh-farm");
      dnsPointsToShopstr();
      const tool = getCallback();

      const result = await tool({
        action: "register",
        domain: "shop.example.com",
        shopSlug: "someone-elses-shop",
      });

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toBe("Shop slug mismatch");
      expect(insertMock).not.toHaveBeenCalled();
    });

    it("action='register' returns 'Domain already registered' when the domain belongs to another account", async () => {
      const { insertMock } = poolWithSlug(
        "fresh-farm",
        jest
          .fn()
          .mockRejectedValue(Object.assign(new Error("dup"), { code: "23505" }))
      );
      dnsPointsToShopstr();
      const tool = getCallback();

      const result = await tool({
        action: "register",
        domain: "shop.example.com",
      });

      expect(insertMock).toHaveBeenCalled();
      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toBe("Domain already registered");
    });

    it("action='register' passes other database errors through", async () => {
      poolWithSlug(
        "fresh-farm",
        jest.fn().mockRejectedValue(new Error("connection lost"))
      );
      dnsPointsToShopstr();
      const tool = getCallback();

      const result = await tool({
        action: "register",
        domain: "shop.example.com",
      });

      expect(textPayload(result).error).toBe("Failed to manage custom domain");
      expect(textPayload(result).details).toBe("connection lost");
    });

    it("action='register' saves a verified row keyed on pubkey and returns registered=true", async () => {
      const { insertMock } = poolWithSlug("fresh-farm");
      dnsPointsToShopstr();
      const tool = getCallback();

      const result = await tool({
        action: "register",
        domain: "Shop.Example.com.",
        shopSlug: "fresh-farm",
      });

      expect(insertMock).toHaveBeenCalledWith(
        expect.stringContaining("INSERT INTO custom_domains"),
        [TEST_PUBKEY, "shop.example.com", "fresh-farm"]
      );
      expect(textPayload(result)).toMatchObject({
        domain: "shop.example.com",
        shopSlug: "fresh-farm",
        registered: true,
        dnsOk: true,
      });
    });

    it("action='register' only writes columns that exist on the custom_domains table", async () => {
      const { insertMock } = poolWithSlug("fresh-farm");
      dnsPointsToShopstr();
      await getCallback()({
        action: "register",
        domain: "shop.example.com",
      });

      const sql: string = insertMock.mock.calls[0]![0];
      const ddl = fs
        .readFileSync(
          path.join(process.cwd(), "utils/db/db-service.ts"),
          "utf8"
        )
        .match(
          /CREATE TABLE IF NOT EXISTS custom_domains \(([\s\S]*?)\);/
        )![1]!;
      const columns = new Set(
        ddl
          .split("\n")
          .map((line) => line.trim().split(/\s+/)[0]!)
          .filter((word) => /^[a-z_]+$/.test(word))
      );

      const insertColumns = sql
        .match(/INSERT INTO custom_domains \(([^)]*)\)/)![1]!
        .split(",")
        .map((c) => c.trim());
      const setColumns = [
        ...sql.matchAll(/^\s*(?:SET\s+)?([a-z_]+)\s*=/gm),
      ].map((m) => m[1]!);
      expect(insertColumns.length).toBeGreaterThan(0);
      expect(setColumns).toContain("verified");
      for (const column of [...insertColumns, ...setColumns]) {
        expect(columns).toContain(column);
      }
      expect(sql).toContain("ON CONFLICT (pubkey)");
    });

    it.each([
      "localhost",
      "shopstr.market",
      "evil.shopstr.store",
      "1.2.3.4",
      "a b.com",
    ])(
      "rejects the invalid domain '%s' without any DNS or db work",
      async (domain) => {
        const pool = { query: jest.fn() };
        jest.mocked(getDbPool).mockReturnValue(pool as any);
        const tool = getCallback();

        const result = await tool({ action: "register", domain });

        expect(result.isError).toBe(true);
        expect(textPayload(result).error).toBe("Invalid domain");
        expect(mockDnsResolveCname).not.toHaveBeenCalled();
        expect(pool.query).not.toHaveBeenCalled();
      }
    );

    it("does not accept a CNAME that only ends with the target text", async () => {
      mockDnsResolveCname.mockImplementationOnce((_domain: string, cb: any) =>
        cb(null, ["evilshopstr.market"])
      );
      const result = await getCallback()({
        action: "verify",
        domain: "shop.example.com",
      });

      expect(textPayload(result).cnameOk).toBe(false);
      expect(textPayload(result).dnsOk).toBe(false);
    });

    it("returns 'Invalid action' for an unrecognized action value (defensive fallback)", async () => {
      mockDnsResolveCname.mockImplementationOnce((_domain: string, cb: any) =>
        cb(null, ["shopstr.market"])
      );
      const tool = getCallback();

      const result = await tool({
        action: "bogus",
        domain: "shop.example.com",
      });

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toBe("Invalid action");
    });

    it("returns errorResponse when the db query throws", async () => {
      const pool = {
        query: jest.fn().mockRejectedValue(new Error("db offline")),
      };
      jest.mocked(getDbPool).mockReturnValue(pool as any);
      const tool = getCallback();

      const result = await tool({
        action: "remove",
        domain: "shop.example.com",
      });

      expect(result.isError).toBe(true);
      expect(textPayload(result).error).toBe("Failed to manage custom domain");
    });

    it("falls back to 'Unknown error' when a non-Error value is thrown", async () => {
      const pool = { query: jest.fn().mockRejectedValue("raw failure") };
      jest.mocked(getDbPool).mockReturnValue(pool as any);
      const tool = getCallback();

      const result = await tool({
        action: "remove",
        domain: "shop.example.com",
      });

      expect(textPayload(result).details).toBe("Unknown error");
    });
  });

  describe("domain & storefront tool descriptions", () => {
    beforeEach(() => {
      registerToolsForTest(fullAccessApiKey);
    });

    it("registers manage_custom_domain with shopstr.market description and no milk.market references", () => {
      const toolDef = toolRegistry.get("manage_custom_domain");
      expect(toolDef).toBeDefined();
      expect(toolDef!.options.description).toContain("Shopstr storefront");
      expect(toolDef!.options.description).toContain("shopstr.market");
      expect(toolDef!.options.description).not.toContain("milk.market");
      expect(toolDef!.options.description).not.toContain("Milk Market");
    });

    it("registers register_shop_slug referencing shopstr.market in tool description", () => {
      const toolDef = toolRegistry.get("register_shop_slug");
      expect(toolDef).toBeDefined();
      expect(toolDef!.options.description).toContain(
        "shopstr.market/shop/your-slug"
      );
      expect(toolDef!.options.description).not.toContain("milk.market");
    });

    it("registers set_shop_profile referencing shopstr.market in shopSlug description", () => {
      const toolDef = toolRegistry.get("set_shop_profile");
      expect(toolDef).toBeDefined();
      const shopSlugDesc = toolDef!.options.inputSchema.shopSlug?.description;
      expect(shopSlugDesc).toContain("shopstr.market/shop/fresh-farm");
      expect(shopSlugDesc).not.toContain("milk.market");
    });
  });
});

describe("registerWriteTools — relay delivery in responses", () => {
  // Tools that publish one event and answer with its id.
  const PUBLISHING_CALLS: [string, Record<string, unknown>][] = [
    ["set_user_profile", { name: "Alice" }],
    ["set_shop_profile", { name: "Shop" }],
    [
      "create_product_listing",
      {
        title: "Raw Milk",
        description: "Fresh from the farm",
        price: "10",
        currency: "USD",
      },
    ],
    ["update_product_listing", { dTag: "existing-tag" }],
    [
      "create_community_post",
      {
        content: "Hello community",
        communityId: "34550:community-owner-pubkey:my-community",
        communityPubkey: "community-owner-pubkey",
      },
    ],
    ["set_relay_list", { relays: [{ url: "wss://relay.example" }] }],
    ["set_blossom_servers", { servers: ["https://cdn.example"] }],
    ["set_cashu_mints", { mints: ["https://mint.example"] }],
    ["publish_review", { content: "great!", productId: "prod-1" }],
    ["delete_listing", { eventIds: ["id1"] }],
  ];

  // Each test sets up what it needs, so the describe also runs on its own
  // (`-t "relay delivery in responses"`).
  beforeEach(() => {
    jest
      .mocked(getDefaultRelays)
      .mockReturnValue(["wss://relay.damus.io", "wss://nos.lol"]);
    jest.mocked(withBlastr).mockImplementation((relays: string[]) => relays);
    jest.mocked(signAndPublishEventWithDelivery).mockReset();
  });

  function setDelivery(relayDelivered: boolean, queuedForRetry: boolean) {
    jest
      .mocked(signAndPublishEventWithDelivery)
      .mockImplementation(async (_signer: any, template: any) => ({
        event: {
          ...template,
          id: "signed-id",
          pubkey: TEST_PUBKEY,
          sig: "mock-sig",
        },
        delivery: { relayDelivered, queuedForRetry },
      }));
  }

  it.each(PUBLISHING_CALLS)(
    "%s reports that a relay accepted the event",
    async (toolName, args) => {
      setDelivery(true, false);
      const tool = getTool(registerToolsForTest(fullAccessApiKey), toolName);

      const payload = textPayload(await tool(args));

      expect(payload.success).toBe(true);
      expect(payload.relayDelivered).toBe(true);
      expect(payload.queuedForRetry).toBe(false);
      expect(payload).not.toHaveProperty("deliveryWarning");
    }
  );

  it.each(PUBLISHING_CALLS)(
    "%s reports that the event is only queued when no relay accepted it",
    async (toolName, args) => {
      setDelivery(false, true);
      const tool = getTool(registerToolsForTest(fullAccessApiKey), toolName);

      const payload = textPayload(await tool(args));

      expect(payload.success).toBe(true);
      expect(payload.relayDelivered).toBe(false);
      expect(payload.queuedForRetry).toBe(true);
    }
  );

  it.each(PUBLISHING_CALLS)(
    "%s warns that the event is queued and only retried when the owner signs in",
    async (toolName, args) => {
      setDelivery(false, true);
      const tool = getTool(registerToolsForTest(fullAccessApiKey), toolName);

      const payload = textPayload(await tool(args));

      expect(payload.deliveryWarning).toEqual(
        expect.stringContaining("queued for retry")
      );
      expect(payload.deliveryWarning).toEqual(
        expect.stringContaining("signs in on the web app")
      );
      expect(payload.deliveryWarning).not.toEqual(
        expect.stringContaining("only in Shopstr's database")
      );
    }
  );

  it.each(PUBLISHING_CALLS)(
    "%s warns that the event exists only in the database when it could not be queued",
    async (toolName, args) => {
      setDelivery(false, false);
      const tool = getTool(registerToolsForTest(fullAccessApiKey), toolName);

      const payload = textPayload(await tool(args));

      expect(payload.success).toBe(true);
      expect(payload.relayDelivered).toBe(false);
      expect(payload.queuedForRetry).toBe(false);
      expect(payload.deliveryWarning).toEqual(
        expect.stringContaining("could not be queued for retry")
      );
      expect(payload.deliveryWarning).toEqual(
        expect.stringContaining("only in Shopstr's database")
      );
    }
  );
});
