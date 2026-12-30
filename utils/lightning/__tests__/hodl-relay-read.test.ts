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

  it("resolveHodlSellerAddress queries getDefaultRelays without blastr or relay.nostr.band and returns address when all relays complete", async () => {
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
      respondedRelays: 4,
      totalRelays: 4,
    });

    const address = await resolveHodlSellerAddress(pubkey);

    expect(address).toBe("seller@example.com");
    expect(mockNostrManager).toHaveBeenCalledWith(getDefaultRelays());
    const queriedRelays = mockNostrManager.mock.calls[0]?.[0] as string[];
    expect(queriedRelays.some((r) => r.includes("sendit.nosflare.com"))).toBe(
      false
    );
    expect(queriedRelays.some((r) => r.includes("relay.nostr.band"))).toBe(
      false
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
      totalRelays: 4,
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
      totalRelays: 4,
    });

    await expect(resolveHodlSellerAddress("ab".repeat(32))).rejects.toThrow(
      "Profile lookup incomplete"
    );
    expect(mockClose).toHaveBeenCalledTimes(1);
  });

  it("createServerNostrManager uses getDefaultRelays without blastr or relay.nostr.band", () => {
    createServerNostrManager();

    expect(mockNostrManager).toHaveBeenCalledWith(
      getDefaultRelays(),
      expect.objectContaining({
        connectionTimeout: 10_000,
      })
    );
    const configuredRelays = mockNostrManager.mock.calls[0]?.[0] as string[];
    expect(
      configuredRelays.some((r) => r.includes("sendit.nosflare.com"))
    ).toBe(false);
    expect(configuredRelays.some((r) => r.includes("relay.nostr.band"))).toBe(
      false
    );
  });
});
