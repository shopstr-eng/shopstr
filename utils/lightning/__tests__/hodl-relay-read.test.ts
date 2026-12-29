/** @jest-environment node */
import { finalizeEvent, generateSecretKey, getPublicKey } from "nostr-tools";
import { getDefaultRelays } from "@/utils/nostr/relay-config";

const mockFetchWithRelayStatus = jest.fn();
const mockClose = jest.fn();
const mockNostrManager = jest.fn().mockImplementation(() => ({
  fetchWithRelayStatus: mockFetchWithRelayStatus,
  close: mockClose,
}));

jest.mock("@/utils/nostr/nostr-manager", () => ({
  NostrManager: function MockNostrManager(...args: unknown[]) {
    return mockNostrManager(...args);
  },
}));

import { resolveHodlSellerAddress } from "../hodl-seller-payout";
import { createServerNostrManager } from "../hodl-api";

describe("HODL server relay reads (#1036)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("resolveHodlSellerAddress queries getDefaultRelays without blastr and returns address when all relays complete", async () => {
    const sk = generateSecretKey();
    const pubkey = getPublicKey(sk);
    const profileEvent = finalizeEvent(
      {
        kind: 0,
        tags: [],
        content: JSON.stringify({ lud16: "seller@example.com" }),
        created_at: Math.floor(Date.now() / 1000),
      },
      sk
    );
    mockFetchWithRelayStatus.mockResolvedValue({
      events: [profileEvent],
      complete: true,
      respondedRelays: 5,
      totalRelays: 5,
    });

    const address = await resolveHodlSellerAddress(pubkey);

    expect(address).toBe("seller@example.com");
    expect(mockNostrManager).toHaveBeenCalledWith(getDefaultRelays());
    expect(mockNostrManager.mock.calls[0]?.[0]).not.toContain(
      "wss://sendit.nosflare.com"
    );
    expect(mockClose).toHaveBeenCalledTimes(1);
  });

  it("resolveHodlSellerAddress refuses an outdated lud16 on a partial quorum read", async () => {
    const sk = generateSecretKey();
    const pubkey = getPublicKey(sk);
    const outdatedProfileEvent = finalizeEvent(
      {
        kind: 0,
        tags: [],
        content: JSON.stringify({ lud16: "old-seller@example.com" }),
        created_at: Math.floor(Date.now() / 1000) - 3600,
      },
      sk
    );
    mockFetchWithRelayStatus.mockResolvedValue({
      events: [outdatedProfileEvent],
      complete: false,
      respondedRelays: 3,
      totalRelays: 5,
    });

    await expect(resolveHodlSellerAddress(pubkey)).rejects.toThrow(
      "Profile lookup incomplete"
    );
    expect(mockClose).toHaveBeenCalledTimes(1);
  });

  it("resolveHodlSellerAddress throws Profile lookup incomplete when below majority quorum", async () => {
    mockFetchWithRelayStatus.mockResolvedValue({
      events: [],
      complete: false,
      respondedRelays: 2,
      totalRelays: 5,
    });

    await expect(resolveHodlSellerAddress("ab".repeat(32))).rejects.toThrow(
      "Profile lookup incomplete"
    );
    expect(mockClose).toHaveBeenCalledTimes(1);
  });

  it("createServerNostrManager uses getDefaultRelays without blastr", () => {
    createServerNostrManager();

    expect(mockNostrManager).toHaveBeenCalledWith(
      getDefaultRelays(),
      expect.objectContaining({
        connectionTimeout: 10_000,
      })
    );
    expect(mockNostrManager.mock.calls[0]?.[0]).not.toContain(
      "wss://sendit.nosflare.com"
    );
  });
});
