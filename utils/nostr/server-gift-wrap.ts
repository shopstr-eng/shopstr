import {
  finalizeEvent,
  generateSecretKey,
  getEventHash,
  getPublicKey,
  nip19,
  nip44,
  type UnsignedEvent,
} from "nostr-tools";
import { hexToBytes } from "@noble/hashes/utils.js";
import { NostrEvent } from "@/utils/types/types";
import { cacheEventStrict } from "@/utils/db/db-service";
import {
  McpRelayManager,
  queueFailedRelayPublish,
} from "@/utils/mcp/nostr-signing";

function toPrivkeyBytes(nsecOrHex: string): Uint8Array {
  if (nsecOrHex.startsWith("nsec")) {
    const decoded = nip19.decode(nsecOrHex);
    if (decoded.type !== "nsec") throw new Error("Invalid nsec");
    return decoded.data as Uint8Array;
  }
  return hexToBytes(nsecOrHex);
}

// NIP-59 recommends randomizing rumor/seal timestamps (up to ~2 days in the
// past) to reduce timing-correlation metadata leakage on relays.
function randomPastTimestamp(): number {
  const now = Math.floor(Date.now() / 1000);
  return now - Math.floor(Math.random() * 172800);
}

// Server-safe NIP-59 gift-wrap sender for use from API routes. The browser
// gift-wrap helpers in nostr-helper-functions.ts can't be reused here: they
// depend on getLocalStorageData() for relay lists and on
// cacheEventToDatabase's relative-URL fetch("/api/db/cache-event"), both of
// which are browser-only. This mirrors the server-safe pattern already
// established in utils/mcp/nostr-signing.ts (direct-DB cacheEvent,
// allowlisted McpRelayManager) instead.
export async function sendServerGiftWrappedDm(params: {
  senderPrivkeyHexOrNsec: string;
  recipientPubkey: string;
  payload?: unknown;
  // Plain-text body and extra rumor tags, for messages the web app parses by
  // subject and tags (such as order payments). Without `content` the payload
  // is sent as JSON.
  content?: string;
  tags?: string[][];
  relayManager?: McpRelayManager;
  waitForRelayPublish?: boolean;
  // Whose retry queue gets the DM when no relay accepts it. The wrap is signed
  // by a one-off key, so this is the web app user who should republish it.
  retryOwnerPubkey?: string;
}): Promise<void> {
  const {
    senderPrivkeyHexOrNsec,
    recipientPubkey,
    payload,
    content,
    tags = [],
    relayManager,
    waitForRelayPublish = true,
    retryOwnerPubkey,
  } = params;

  const senderPrivkeyBytes = toPrivkeyBytes(senderPrivkeyHexOrNsec);
  const senderPubkey = getPublicKey(senderPrivkeyBytes);

  // kind-14 rumor (unsigned)
  const rumorBare = {
    pubkey: senderPubkey,
    created_at: randomPastTimestamp(),
    kind: 14,
    tags: [["p", recipientPubkey], ...tags],
    content: content ?? JSON.stringify(payload),
  };
  const rumor = {
    ...rumorBare,
    id: getEventHash(rumorBare as UnsignedEvent),
  };

  // kind-13 seal, signed with the sender's real Nostr identity key so the
  // recipient can verify the DM genuinely came from that identity.
  const sealConversationKey = nip44.getConversationKey(
    senderPrivkeyBytes,
    recipientPubkey
  );
  const sealContent = nip44.encrypt(JSON.stringify(rumor), sealConversationKey);
  const seal = finalizeEvent(
    {
      created_at: randomPastTimestamp(),
      kind: 13,
      tags: [],
      content: sealContent,
    },
    senderPrivkeyBytes
  );

  // kind-1059 gift wrap, fresh ephemeral keypair per NIP-59.
  const wrapPrivkeyBytes = generateSecretKey();
  const wrapConversationKey = nip44.getConversationKey(
    wrapPrivkeyBytes,
    recipientPubkey
  );
  const wrapContent = nip44.encrypt(JSON.stringify(seal), wrapConversationKey);
  const giftWrap = finalizeEvent(
    {
      created_at: randomPastTimestamp(),
      kind: 1059,
      tags: [["p", recipientPubkey]],
      content: wrapContent,
    },
    wrapPrivkeyBytes
  ) as unknown as NostrEvent;

  await cacheEventStrict(giftWrap);

  const manager = relayManager || new McpRelayManager();
  const publish = async () => {
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    try {
      const accepted = await Promise.race([
        manager.publish(giftWrap),
        new Promise<never>((_, reject) => {
          timeoutId = setTimeout(
            () => reject(new Error("Relay publish timeout")),
            21000
          );
        }),
      ]);
      if (accepted === 0) {
        throw new Error("No relay accepted the event");
      }
    } catch (error) {
      // The event is already durably cached above, so a relay fanout failure
      // is a soft degradation, not data loss.
      console.warn(
        "Gift-wrapped DM relay publish timed out or failed, but event is saved to database:",
        error
      );
      if (retryOwnerPubkey) {
        await queueFailedRelayPublish(
          giftWrap,
          retryOwnerPubkey,
          manager.getRelayUrls()
        );
      }
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
      if (!relayManager) {
        manager.close();
      }
    }
  };

  if (!waitForRelayPublish) {
    void publish();
    return;
  }

  try {
    await publish();
  } catch {
    // publish() handles all relay failures.
  }
}
