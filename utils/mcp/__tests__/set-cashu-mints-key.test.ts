/** @jest-environment node */
import { generateSecretKey } from "nostr-tools";
import { bytesToHex } from "@noble/hashes/utils.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ApiKeyRecord } from "@/utils/mcp/auth";
import { getAgentSigner } from "@/utils/mcp/auth";
import {
  McpNostrSigner,
  signAndPublishEventWithDelivery,
} from "@/utils/mcp/nostr-signing";
import { fetchCachedEvents } from "@/utils/db/db-service";
import {
  deriveCashuPubkey,
  parseWalletConfigContent,
} from "@/utils/cashu/wallet-config";
import { registerWriteTools } from "@/mcp/tools/write-tools";

// Runs the real tool with real NIP-44 encryption; only storage and relays are
// replaced.
const mockFetchWithStatus = jest.fn();
const mockClose = jest.fn();

jest.mock("@/utils/nostr/nostr-manager", () => ({
  NostrManager: jest.fn(() => ({
    fetchWithStatus: mockFetchWithStatus,
    close: mockClose,
  })),
}));
jest.mock("@/utils/mcp/auth", () => ({ getAgentSigner: jest.fn() }));
jest.mock("@/utils/mcp/nostr-signing", () => ({
  ...jest.requireActual("@/utils/mcp/nostr-signing"),
  signAndPublishEventWithDelivery: jest.fn(),
}));
jest.mock("@/utils/db/db-service", () => ({
  ...jest.requireActual("@/utils/db/db-service"),
  fetchCachedEvents: jest.fn(),
}));

const OLD_MINT = "https://old-mint.example";
const NEW_MINT = "https://new-mint.example";
const privkey = bytesToHex(generateSecretKey());
const signer = new McpNostrSigner(bytesToHex(generateSecretKey()));
const pubkey = signer.getPubKey();

const walletEvent = (content: unknown, created_at = 100) =>
  signer.sign({
    kind: 17375,
    created_at,
    tags: [],
    content: signer.encrypt(pubkey, JSON.stringify(content)),
  });

const relaysReturn = (events: unknown[], { answered = true } = {}) =>
  mockFetchWithStatus.mockImplementation(async (_filters, params) => {
    if (answered) params.onanswer("wss://relay.example");
    return { events, complete: false };
  });

async function setMints(mints: string[]) {
  const tools = new Map<string, (args: unknown) => Promise<any>>();
  registerWriteTools(
    {
      registerTool: (name: string, _options: unknown, callback: any) =>
        tools.set(name, callback),
    } as unknown as McpServer,
    { pubkey, permissions: "full_access" } as ApiKeyRecord
  );
  return tools.get("set_cashu_mints")!({ mints });
}

function publishedConfig() {
  const template = jest.mocked(signAndPublishEventWithDelivery).mock
    .calls[0]![1];
  return parseWalletConfigContent(
    JSON.parse(signer.decrypt(pubkey, template.content))
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(getAgentSigner).mockResolvedValue({ signer } as any);
  jest.mocked(fetchCachedEvents).mockResolvedValue([]);
  relaysReturn([]);
  jest.mocked(signAndPublishEventWithDelivery).mockResolvedValue({
    event: { id: "saved" } as any,
    delivery: { relayDelivered: true, queuedForRetry: false },
  });
});

describe("set_cashu_mints and the wallet key", () => {
  it("keeps the wallet key that is saved in the database", async () => {
    jest.mocked(fetchCachedEvents).mockResolvedValue([
      walletEvent([
        ["privkey", privkey],
        ["mint", OLD_MINT],
      ]),
    ]);

    await setMints([NEW_MINT]);

    expect(publishedConfig()).toEqual({
      mints: [NEW_MINT],
      cashuPrivkey: privkey,
      cashuPubkey: deriveCashuPubkey(privkey),
    });
  });

  it("keeps a wallet key that is only on the relays", async () => {
    relaysReturn([walletEvent([["privkey", privkey]])]);

    await setMints([NEW_MINT]);

    expect(publishedConfig().cashuPrivkey).toBe(privkey);
    expect(mockClose).toHaveBeenCalled();
  });

  it("uses the newest key when the database and the relays differ", async () => {
    const olderKey = bytesToHex(generateSecretKey());
    jest
      .mocked(fetchCachedEvents)
      .mockResolvedValue([walletEvent([["privkey", olderKey]], 100)]);
    relaysReturn([walletEvent([["privkey", privkey]], 200)]);

    await setMints([NEW_MINT]);

    expect(publishedConfig().cashuPrivkey).toBe(privkey);
  });

  it("still saves the mints when no wallet key exists and only some relays answer", async () => {
    const result = await setMints([NEW_MINT]);

    expect(result.isError).toBeUndefined();
    expect(publishedConfig()).toEqual({ mints: [NEW_MINT] });
  });

  it.each([
    ["no relay answers", () => relaysReturn([], { answered: false })],
    [
      "the relay lookup fails",
      () => mockFetchWithStatus.mockRejectedValue(new Error("Timeout")),
    ],
  ])(
    "publishes nothing when the database has no config and %s",
    async (_name, setup) => {
      setup();

      const result = await setMints([NEW_MINT]);

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("No relay answered");
      expect(signAndPublishEventWithDelivery).not.toHaveBeenCalled();
    }
  );

  it("keeps the key from the database when no relay answers", async () => {
    jest
      .mocked(fetchCachedEvents)
      .mockResolvedValue([walletEvent([["privkey", privkey]])]);
    relaysReturn([], { answered: false });

    await setMints([NEW_MINT]);

    expect(publishedConfig().cashuPrivkey).toBe(privkey);
  });

  it("publishes nothing when the saved wallet config can't be decrypted", async () => {
    jest
      .mocked(fetchCachedEvents)
      .mockResolvedValue([{ ...walletEvent([]), content: "unreadable" }]);

    const result = await setMints([NEW_MINT]);

    expect(JSON.parse(result.content[0].text)).toMatchObject({
      error: "Failed to set Cashu mints",
    });
    expect(signAndPublishEventWithDelivery).not.toHaveBeenCalled();
  });

  it("publishes nothing when only an older config can be decrypted", async () => {
    jest
      .mocked(fetchCachedEvents)
      .mockResolvedValue([walletEvent([["privkey", privkey]], 100)]);
    relaysReturn([{ ...walletEvent([], 200), content: "unreadable" }]);

    const result = await setMints([NEW_MINT]);

    expect(JSON.parse(result.content[0].text)).toMatchObject({
      error: "Failed to set Cashu mints",
    });
    expect(signAndPublishEventWithDelivery).not.toHaveBeenCalled();
  });

  it("publishes nothing when the database can't be read", async () => {
    jest
      .mocked(fetchCachedEvents)
      .mockRejectedValue(new Error("database down"));

    const result = await setMints([NEW_MINT]);

    expect(JSON.parse(result.content[0].text)).toMatchObject({
      error: "Failed to set Cashu mints",
    });
    expect(signAndPublishEventWithDelivery).not.toHaveBeenCalled();
  });
});
