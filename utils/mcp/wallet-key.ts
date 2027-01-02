import type { McpNostrSigner } from "@/utils/mcp/nostr-signing";
import { fetchCachedEvents } from "@/utils/db/db-service";
import {
  parseWalletConfigContent,
  resolveWalletKeypair,
  updateLatestWalletKeypair,
  type LatestWalletKeypair,
} from "@/utils/cashu/wallet-config";
import { NostrManager } from "@/utils/nostr/nostr-manager";
import { getDefaultRelays } from "@/utils/nostr/relay-config";

const WALLET_CONFIG_KIND = 17375;
const RELAY_LOOKUP_TIMEOUT_MS = 5_000;

async function fetchRelayWalletConfigs(pubkey: string) {
  const nostr = new NostrManager(getDefaultRelays());
  let answered = false;
  try {
    const { events } = await nostr.fetchWithStatus(
      [{ kinds: [WALLET_CONFIG_KIND], authors: [pubkey] }],
      {
        onanswer: () => {
          answered = true;
        },
      },
      undefined,
      RELAY_LOOKUP_TIMEOUT_MS
    );
    return { events, answered };
  } catch (error) {
    console.warn("Could not look up the wallet config on relays:", error);
    return { events: [], answered: false };
  } finally {
    nostr.close();
  }
}

/**
 * The Cashu private key in the user's current wallet config, if there is one.
 * Whoever publishes a new config has to carry it over. Throws when the key
 * can't be determined, because replacing the config could lose it.
 */
export async function getStoredCashuPrivkey(
  signer: McpNostrSigner
): Promise<string | undefined> {
  const pubkey = signer.getPubKey();
  const [cachedEvents, relayLookup] = await Promise.all([
    fetchCachedEvents(WALLET_CONFIG_KIND, { pubkey }, { rethrow: true }),
    fetchRelayWalletConfigs(pubkey),
  ]);

  let latestKeypair: LatestWalletKeypair | null = null;
  let newestUnreadableAt = -1;
  for (const event of [...cachedEvents, ...relayLookup.events]) {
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

  const { keypair, unavailable } = resolveWalletKeypair(
    latestKeypair,
    newestUnreadableAt,
    relayLookup.answered
  );
  if (unavailable) {
    throw new Error(
      newestUnreadableAt >= 0
        ? "Your existing wallet config could not be read."
        : "No relay answered, so an existing wallet key could not be ruled out. Please try again."
    );
  }
  return keypair?.cashuPrivkey;
}
