import {
  countUnreadConversations,
  filterConversations,
} from "../chat-filter-helpers";
import { ChatObject, NostrMessageEvent } from "../../types/types";

jest.mock("nostr-tools", () => ({
  nip19: {
    npubEncode: jest.fn((pubkey: string) => `npub1${pubkey}`),
  },
}));

const makeMessage = (content: string, created_at = 100): NostrMessageEvent => ({
  id: `msg-${created_at}`,
  pubkey: "sender",
  created_at,
  kind: 14,
  tags: [],
  content,
  sig: "",
  read: false,
});

describe("chat-filter-helpers", () => {
  const aliceChat: ChatObject = {
    unreadCount: 2,
    decryptedChat: [makeMessage("Order #42 shipped today")],
  };
  const bobChat: ChatObject = {
    unreadCount: 0,
    decryptedChat: [makeMessage("Thanks for the fast delivery")],
  };

  const entries: [string, ChatObject][] = [
    ["alicepubkey", aliceChat],
    ["bobpubkey", bobChat],
  ];

  const profileData = new Map([
    [
      "alicepubkey",
      { content: { name: "alice", display_name: "Alice Crafts" } },
    ],
    ["bobpubkey", { content: { name: "bob", nip05: "bob@shopstr.market" } }],
  ]);

  it("counts conversations with unreadCount > 0", () => {
    expect(countUnreadConversations(entries)).toBe(1);
  });

  it("filters by participant name, npub, and decrypted message text", () => {
    expect(
      filterConversations(entries, {
        query: "crafts",
        unreadOnly: false,
        profileData,
      }).map(([pk]) => pk)
    ).toEqual(["alicepubkey"]);

    expect(
      filterConversations(entries, {
        query: "npub1bob",
        unreadOnly: false,
        profileData,
      }).map(([pk]) => pk)
    ).toEqual(["bobpubkey"]);

    expect(
      filterConversations(entries, {
        query: "fast delivery",
        unreadOnly: false,
        profileData,
      }).map(([pk]) => pk)
    ).toEqual(["bobpubkey"]);
  });

  it("filters unread-only conversations and combines with query", () => {
    expect(
      filterConversations(entries, {
        query: "",
        unreadOnly: true,
        profileData,
      }).map(([pk]) => pk)
    ).toEqual(["alicepubkey"]);

    expect(
      filterConversations(entries, {
        query: "bob",
        unreadOnly: true,
        profileData,
      })
    ).toEqual([]);
  });
});
