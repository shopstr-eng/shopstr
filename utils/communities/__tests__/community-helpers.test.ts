import type { Community } from "@/utils/types/types";
import {
  filterAndSortCommunities,
  getSafeCommunityImageUrl,
} from "../community-helpers";

const makeCommunity = (overrides: Partial<Community>): Community => ({
  id: "id-1",
  kind: 34550,
  pubkey: "pubkey-1",
  createdAt: 1000,
  d: "slug-1",
  name: "Alpha",
  description: "First community",
  image: "https://example.com/a.png",
  moderators: ["mod-1"],
  relays: { approvals: [], requests: [], metadata: [], all: [] },
  ...overrides,
});

describe("community helpers", () => {
  const sample: Community[] = [
    makeCommunity({
      id: "1",
      name: "Zebra Club",
      description: "Lightning goods",
      createdAt: 100,
      moderators: ["m1", "m2", "m3"],
    }),
    makeCommunity({
      id: "2",
      name: "Alpha Market",
      description: "Nostr crafts",
      createdAt: 300,
      moderators: ["m1"],
    }),
    makeCommunity({
      id: "3",
      name: "Midwest Sats",
      description: "Bitcoin meetups",
      createdAt: 200,
      moderators: ["m1", "m2"],
    }),
  ];

  it("filters by name and description case-insensitively", () => {
    expect(
      filterAndSortCommunities(sample, { query: "  lightning " }).map(
        (c) => c.id
      )
    ).toEqual(["1"]);
    expect(
      filterAndSortCommunities(sample, { query: "ALPHA" }).map((c) => c.id)
    ).toEqual(["2"]);
  });

  it("sorts by newest, name, and moderator count", () => {
    expect(
      filterAndSortCommunities(sample, { sortBy: "newest" }).map((c) => c.id)
    ).toEqual(["2", "3", "1"]);
    expect(
      filterAndSortCommunities(sample, { sortBy: "name" }).map((c) => c.id)
    ).toEqual(["2", "3", "1"]);
    expect(
      filterAndSortCommunities(sample, { sortBy: "moderators" }).map(
        (c) => c.id
      )
    ).toEqual(["1", "3", "2"]);
  });

  it("validates image URLs and returns null for empty or unsafe values", () => {
    expect(getSafeCommunityImageUrl("")).toBeNull();
    expect(getSafeCommunityImageUrl("   ")).toBeNull();
    expect(getSafeCommunityImageUrl("javascript:alert(1)")).toBeNull();
    expect(getSafeCommunityImageUrl("https://example.com/banner.png")).toBe(
      "https://example.com/banner.png"
    );
  });
});
