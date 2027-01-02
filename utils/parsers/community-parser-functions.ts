import { NostrEvent } from "nostr-tools";
import { Community, CommunityRelays } from "../types/types";

function getTagStringValue(
  tags: unknown[][],
  tagName: string
): string | undefined {
  const value = tags.find((tag) => tag[0] === tagName)?.[1];
  return typeof value === "string" ? value : undefined;
}

// Helper: push into categorized relays
function addRelayToMap(map: CommunityRelays, url: string, type?: string) {
  if (!url) return;
  if (!map.all.includes(url)) map.all.push(url);
  if (!type) {
    // no type -> treat as request relay by default (backwards compat)
    if (!map.requests.includes(url)) map.requests.push(url);
    return;
  }
  const key = type.toLowerCase();
  if (key === "approvals" || key === "requests" || key === "metadata") {
    if (!map[key].includes(url)) map[key].push(url);
  }
}

export const parseCommunityEvent = (event: NostrEvent): Community | null => {
  if (!event || event.kind !== 34550 || !Array.isArray(event.tags)) return null;

  const validTags = event.tags.filter((tag): tag is string[] =>
    Array.isArray(tag)
  );

  const dTag = getTagStringValue(validTags, "d");
  if (!dTag) return null; // d tag is required by NIP-72

  const nameTag = getTagStringValue(validTags, "name");
  const descriptionTag = getTagStringValue(validTags, "description");
  const imageTag = getTagStringValue(validTags, "image");

  // moderators: p tags marked "moderator" in the 4th element, or legacy p tags without a role marker
  const moderators = validTags
    .filter((tag) => {
      if (tag[0] !== "p" || tag.length < 2) return false;
      const role = tag[3];
      if (role === undefined || role === "") return true;
      return (
        typeof role === "string" && role.trim().toLowerCase() === "moderator"
      );
    })
    .map((tag) => tag[1])
    .filter(
      (pubkey): pubkey is string => typeof pubkey === "string" && !!pubkey
    );

  // parse relay tags: ["relay", "<url>", "<type>"] where type may be "approvals", "requests", "metadata"
  const relays: CommunityRelays = {
    approvals: [],
    requests: [],
    metadata: [],
    all: [],
  };
  const relayTags = validTags.filter((tag) => tag[0] === "relay");
  for (const r of relayTags) {
    const url = typeof r[1] === "string" ? r[1] : "";
    if (url) {
      const type = typeof r[2] === "string" ? r[2] : undefined;
      addRelayToMap(relays, url, type);
    }
  }

  return {
    id: event.id,
    kind: event.kind,
    pubkey: event.pubkey,
    createdAt: event.created_at,
    d: dTag,
    name: nameTag || dTag,
    description: descriptionTag || "",
    image: imageTag || `https://robohash.org/${event.id}`,
    moderators: Array.from(new Set([event.pubkey, ...moderators])),
    relays,
    relaysList: relays.all.length ? relays.all : undefined,
    tags: validTags,
  };
};
