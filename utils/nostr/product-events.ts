import type { NostrEvent } from "@/utils/types/types";
import { selectPreferredReplaceableEvent } from "./replaceable-events";

export function getProductEventKey(event: NostrEvent): string {
  if (event.kind === 30402) {
    const dTag = event.tags?.find((tag: string[]) => tag[0] === "d")?.[1];
    if (dTag) return `${event.kind}:${event.pubkey}:${dTag}`;
  }

  return `${event.kind}:${event.id}`;
}

export function dedupeProductEvents(events: NostrEvent[]): NostrEvent[] {
  const eventsByKey = new Map<string, NostrEvent>();
  for (const event of events) {
    if (!event?.id) continue;
    const key = getProductEventKey(event);
    const existing = eventsByKey.get(key);
    eventsByKey.set(
      key,
      existing ? selectPreferredReplaceableEvent(event, existing) : event
    );
  }
  return Array.from(eventsByKey.values());
}
