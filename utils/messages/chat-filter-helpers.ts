import { nip19 } from "nostr-tools";
import { ChatObject } from "../types/types";

export type ChatReadFilter = "all" | "unread";

export interface ChatFilterProfile {
  content?: {
    name?: unknown;
    display_name?: unknown;
    nip05?: unknown;
  };
}

const encodePubkeyToNpub = (pubkey: string): string => {
  try {
    return typeof nip19?.npubEncode === "function"
      ? nip19.npubEncode(pubkey)
      : "";
  } catch {
    return "";
  }
};

const getParticipantSearchStrings = (
  pubkey: string,
  profileData?: Map<string, ChatFilterProfile>
): string[] => {
  const profile = profileData?.get(pubkey)?.content;
  const candidates = [
    pubkey,
    encodePubkeyToNpub(pubkey),
    profile?.name,
    profile?.display_name,
    profile?.nip05,
  ];
  return candidates.filter(
    (value): value is string => typeof value === "string" && value.length > 0
  );
};

export const countUnreadConversations = (
  entries: readonly [string, ChatObject][]
): number => entries.filter(([, chat]) => (chat?.unreadCount ?? 0) > 0).length;

export const filterConversations = (
  entries: readonly [string, ChatObject][],
  {
    query,
    unreadOnly,
    profileData,
  }: {
    query: string;
    unreadOnly: boolean;
    profileData?: Map<string, ChatFilterProfile>;
  }
): [string, ChatObject][] => {
  const normalizedQuery = query.trim().toLowerCase();

  return entries.filter(([pubkey, chatObject]) => {
    if (unreadOnly && (chatObject?.unreadCount ?? 0) <= 0) {
      return false;
    }

    if (!normalizedQuery) return true;

    const participantMatches = getParticipantSearchStrings(
      pubkey,
      profileData
    ).some((value) => value.toLowerCase().includes(normalizedQuery));
    if (participantMatches) return true;

    return (chatObject?.decryptedChat ?? []).some(
      (message) =>
        typeof message?.content === "string" &&
        message.content.toLowerCase().includes(normalizedQuery)
    );
  });
};
