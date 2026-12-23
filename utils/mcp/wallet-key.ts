import type { McpNostrSigner } from "@/utils/mcp/nostr-signing";
import { fetchCachedEvents } from "@/utils/db/db-service";
import {
  parseWalletConfigContent,
  updateLatestWalletKeypair,
  type LatestWalletKeypair,
} from "@/utils/cashu/wallet-config";
import { NostrManager } from "@/utils/nostr/nostr-manager";
import { getDefaultRelays } from "@/utils/nostr/relay-config";

const WALLET_CONFIG_KIND = 17375;
const RELAY_LOOKUP_TIMEOUT_MS = 5_000;

async function fetchRelayWalletConfigs(pubkey: string) {
  const nostr = new NostrManager(getDefaultRelays());
  try {
    const { events } = await nostr.fetchWithStatus(
      [{ kinds: [WALLET_CONFIG_KIND], authors: [pubkey] }],
      undefined,
      undefined,
      RELAY_LOOKUP_TIMEOUT_MS
    );
    return events;
  } catch (error) {
    console.warn("Could not look up the wallet config on relays:", error);
    return [];
  } finally {
    nostr.close();
  }
}

/**
 * The Cashu private key in the user's current wallet config, if there is one.
 * Kind 17375 is replaceable, so whoever publishes a new config has to carry
 * the key over or ecash locked to it can no longer be spent. Throws when the
 * newest saved config can't be read, because replacing it could lose the key.
 */
export async function getStoredCashuPrivkey(
  signer: McpNostrSigner
): Promise<string | undefined> {
  const pubkey = signer.getPubKey();
  const [cachedEvents, relayEvents] = await Promise.all([
    fetchCachedEvents(WALLET_CONFIG_KIND, { pubkey }, { rethrow: true }),
    fetchRelayWalletConfigs(pubkey),
  ]);

  let latestKeypair: LatestWalletKeypair | null = null;
  let newestUnreadableAt = -1;
  for (const event of [...cachedEvents, ...relayEvents]) {
    try {
      const content = JSON.parse(signer.decrypt(pubkey, event.content));
      latestKeypair = updateLatestWalletKeypair(
        latestKeypair,
        event.created_at,
        parseWalletConfigContent(content)
      );
    } catch {
      newestUnreadableAt = Math.max(newestUnreadableAt, event.created_at);
    }
  }

  if (newestUnreadableAt > (latestKeypair?.createdAt ?? -1)) {
    throw new Error("Your existing wallet config could not be read.");
  }
  return latestKeypair?.cashuPrivkey;
}
