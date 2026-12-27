function containsRelay(relays: string[], relay: string): boolean {
  return relays.some((r) => r.includes(relay));
}

export function getDefaultRelays(): string[] {
  return [
    "wss://relay.damus.io",
    "wss://nos.lol",
    "wss://purplepag.es",
    "wss://relay.primal.net",
    "wss://relay.nostr.band",
  ];
}

export function withBlastr(relays: string[]): string[] {
  const out = [...relays];

  const blastrRelay = "wss://sendit.nosflare.com";
  if (!containsRelay(out, blastrRelay)) {
    out.push(blastrRelay);
  }
  return out;
}

export function hasRelayQuorum(result: {
  complete: boolean;
  respondedRelays?: number;
  totalRelays?: number;
}): boolean {
  if (result.complete) return true;
  if (
    typeof result.respondedRelays !== "number" ||
    typeof result.totalRelays !== "number" ||
    result.totalRelays <= 0
  ) {
    return false;
  }
  const required = Math.floor(result.totalRelays / 2) + 1;
  return result.respondedRelays >= required;
}
