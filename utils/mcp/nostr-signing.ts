import {
  EventTemplate,
  finalizeEvent,
  getPublicKey,
  nip19,
  nip44,
} from "nostr-tools";
import { hexToBytes } from "@noble/hashes/utils.js";
import { SimplePool } from "nostr-tools";
import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  createHash,
} from "crypto";
import { NostrEvent } from "@/utils/types/types";
import { cacheEvent, cacheEventStrict } from "@/utils/db/db-service";
import { getDefaultRelays, withBlastr } from "@/utils/nostr/relay-config";
import { countAcceptingRelays } from "@/utils/nostr/relay-results";

const ALGORITHM = "aes-256-gcm";
const AUTH_TAG_BYTES = 16;

export const MCP_RELAY_ALLOWLIST = new Set([
  "wss://relay.damus.io",
  "wss://nos.lol",
  "wss://purplepag.es",
  "wss://relay.primal.net",
  "wss://relay.nostr.band",
  "wss://sendit.nosflare.com",
]);

function filterAllowedRelays(urls: string[]): string[] {
  const allowed: string[] = [];
  for (const url of urls) {
    if (MCP_RELAY_ALLOWLIST.has(url)) {
      allowed.push(url);
    } else {
      console.warn(`MCP relay blocked (not in allowlist): ${url}`);
    }
  }
  return allowed;
}

function getEncryptionKey(): Uint8Array {
  const envKey = process.env.MCP_ENCRYPTION_KEY;
  if (!envKey) {
    throw new Error(
      "MCP_ENCRYPTION_KEY environment variable is required for agent key storage"
    );
  }
  return Uint8Array.from(createHash("sha256").update(envKey).digest());
}

export function encryptNsec(nsec: string): string {
  const key = getEncryptionKey();
  const iv = Uint8Array.from(randomBytes(16));
  const cipher = createCipheriv(ALGORITHM, key, iv);
  let encrypted = cipher.update(nsec, "utf8", "hex");
  encrypted += cipher.final("hex");
  const authTag = cipher.getAuthTag().toString("hex");
  return `${Buffer.from(iv).toString("hex")}:${authTag}:${encrypted}`;
}

export function decryptNsec(encryptedData: string): string {
  const key = getEncryptionKey();
  const [ivHex, authTagHex, encrypted] = encryptedData.split(":");
  if (!ivHex || !authTagHex || !encrypted) {
    throw new Error("Invalid encrypted nsec format");
  }
  // Without the expected length, a shortened tag would be accepted.
  const decipher = createDecipheriv(
    ALGORITHM,
    key,
    Uint8Array.from(Buffer.from(ivHex, "hex")),
    { authTagLength: AUTH_TAG_BYTES }
  );
  decipher.setAuthTag(Uint8Array.from(Buffer.from(authTagHex, "hex")));
  let decrypted = decipher.update(encrypted, "hex", "utf8");
  decrypted += decipher.final("utf8");
  return decrypted;
}

export function nsecToPrivateKeyBytes(nsec: string): Uint8Array {
  if (nsec.startsWith("nsec")) {
    const decoded = nip19.decode(nsec);
    if (decoded.type !== "nsec") throw new Error("Invalid nsec");
    return decoded.data as Uint8Array;
  }
  return hexToBytes(nsec);
}

export class McpNostrSigner {
  private privKeyBytes: Uint8Array;
  private pubkey: string;

  constructor(nsecOrHex: string) {
    this.privKeyBytes = nsecToPrivateKeyBytes(nsecOrHex);
    this.pubkey = getPublicKey(this.privKeyBytes);
  }

  getPubKey(): string {
    return this.pubkey;
  }

  sign(event: EventTemplate): NostrEvent {
    return finalizeEvent(event, this.privKeyBytes) as unknown as NostrEvent;
  }

  encrypt(recipientPubkey: string, plainText: string): string {
    const conversationKey = nip44.getConversationKey(
      this.privKeyBytes,
      recipientPubkey
    );
    return nip44.encrypt(plainText, conversationKey);
  }

  decrypt(senderPubkey: string, cipherText: string): string {
    const conversationKey = nip44.getConversationKey(
      this.privKeyBytes,
      senderPubkey
    );
    return nip44.decrypt(cipherText, conversationKey);
  }

  getPrivKeyBytes(): Uint8Array {
    return this.privKeyBytes;
  }
}

export class McpRelayManager {
  private pool: SimplePool;
  private relayUrls: string[];

  constructor(relayUrls?: string[]) {
    this.pool = new SimplePool();
    const raw = relayUrls || withBlastr(getDefaultRelays());
    this.relayUrls = filterAllowedRelays(raw);
    if (this.relayUrls.length === 0) {
      throw new Error("MCP relay allowlist produced no valid relays");
    }
  }

  getRelayUrls(): string[] {
    return [...this.relayUrls];
  }

  /**
   * Resolves with the number of relays that accepted the event. It does not
   * reject when every relay fails, so callers have to check the count.
   */
  async publish(event: NostrEvent): Promise<number> {
    const results = await Promise.allSettled(
      this.pool.publish(this.relayUrls, event as any)
    );
    return countAcceptingRelays(results);
  }

  close(): void {
    this.pool.close(this.relayUrls);
  }
}

/** What happened to an event on the relay side. */
export type RelayDelivery = {
  relayDelivered: boolean;
  queuedForRetry: boolean;
};

/**
 * Adds an event to its owner's retry queue, which the web app republishes from.
 * Returns whether it was queued. Never throws: the event is already saved in
 * the database.
 */
export async function queueFailedRelayPublish(
  event: NostrEvent,
  ownerPubkey: string,
  relays: string[]
): Promise<boolean> {
  try {
    const { trackFailedRelayPublishRecord } =
      await import("@/utils/db/db-service");
    return await trackFailedRelayPublishRecord({
      eventId: event.id,
      ownerPubkey,
      event,
      relays,
    });
  } catch (error) {
    console.error("Failed to track failed relay publish:", error);
    return false;
  }
}

/**
 * Signs and caches an event, then publishes it. Besides the event it returns
 * what happened on the relay side, so a caller can tell an agent whether the
 * event reached a relay or is only waiting in the retry queue.
 */
export async function signAndPublishEventWithDelivery(
  signer: McpNostrSigner,
  eventTemplate: EventTemplate,
  relayManager?: McpRelayManager,
  options: {
    waitForRelayPublish?: boolean;
    requireDurableCache?: boolean;
  } = {}
): Promise<{ event: NostrEvent; delivery: RelayDelivery }> {
  const signedEvent = signer.sign(eventTemplate);

  if (options.requireDurableCache) {
    await cacheEventStrict(signedEvent);
  } else {
    await cacheEvent(signedEvent);
  }

  const manager = relayManager || new McpRelayManager();
  const delivery: RelayDelivery = {
    relayDelivered: false,
    queuedForRetry: false,
  };
  const publish = async () => {
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    try {
      const publishPromise = manager.publish(signedEvent);
      const timeoutPromise = new Promise<never>((_, reject) => {
        timeoutId = setTimeout(
          () => reject(new Error("Relay publish timeout")),
          21000
        );
      });
      const accepted = await Promise.race([publishPromise, timeoutPromise]);
      if (accepted === 0) {
        throw new Error("No relay accepted the event");
      }
      delivery.relayDelivered = true;
    } catch (error) {
      console.warn(
        "MCP relay publish timed out or failed, but event is saved to database:",
        error
      );
      delivery.queuedForRetry = await queueFailedRelayPublish(
        signedEvent,
        signedEvent.pubkey,
        manager.getRelayUrls()
      );
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
      if (!relayManager) {
        manager.close();
      }
    }
  };

  if (options.waitForRelayPublish === false) {
    void publish();
    return { event: signedEvent, delivery };
  }

  try {
    await publish();
  } catch {
    // publish() handles all relay failures.
  }

  return { event: signedEvent, delivery: { ...delivery } };
}

export async function signAndPublishEvent(
  signer: McpNostrSigner,
  eventTemplate: EventTemplate,
  relayManager?: McpRelayManager,
  options: {
    waitForRelayPublish?: boolean;
    requireDurableCache?: boolean;
  } = {}
): Promise<NostrEvent> {
  const { event } = await signAndPublishEventWithDelivery(
    signer,
    eventTemplate,
    relayManager,
    options
  );
  return event;
}
