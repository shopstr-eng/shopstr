import {
  applyWalletConfigContent,
  type WalletConfigState,
} from "@/utils/cashu/wallet-config";
import {
  parseJsonSafely,
  parseLatestBlossomServers,
  parseLatestRelayList,
} from "@/utils/nostr/fetch-service";
import {
  createBlossomServerEvent,
  createNostrRelayEvent,
  getDefaultRelays,
  getStoredBlossomServers,
  getStoredReadRelays,
  getStoredRelays,
  getStoredWriteRelays,
  publishWalletEvent,
} from "@/utils/nostr/nostr-helper-functions";
import { LATEST_VERSION_TIMEOUT_MS } from "@/utils/nostr/nostr-manager";
import type { NostrManager } from "@/utils/nostr/nostr-manager";
import { compareReplaceableEvents } from "@/utils/nostr/replaceable-events";
import type { NostrSigner } from "@/utils/nostr/signers/nostr-signer";
import { storage, STORAGE_KEYS } from "@/utils/storage";
import { newPromiseWithTimeout } from "@/utils/timeout";
import type { NostrEvent } from "@/utils/types/types";

// These events are replaceable, so publishing one deletes the version before
// it. Page load doesn't wait for slow relays and can miss the newest version,
// so read it again before publishing.

export type RelayLists = {
  relayList: string[];
  readRelayList: string[];
  writeRelayList: string[];
};

/**
 * Every saved version, newest first. Waits for slow relays too. `complete` is
 * false if a relay didn't answer.
 */
async function fetchSavedVersions(
  nostr: NostrManager,
  pubkey: string,
  kind: number,
  dbPath: string
): Promise<{ versions: NostrEvent[]; complete: boolean }> {
  const fromDb = newPromiseWithTimeout<NostrEvent[]>(
    async (resolve, _reject, signal) => {
      const response = await fetch(`/api/db/${dbPath}`, { signal });
      if (!response.ok) throw new Error(`${dbPath} failed`);
      resolve(await response.json());
    },
    { timeout: LATEST_VERSION_TIMEOUT_MS }
  );
  const fromRelays = nostr.fetchWithStatus(
    [{ kinds: [kind], authors: [pubkey] }],
    {},
    undefined,
    LATEST_VERSION_TIMEOUT_MS,
    { waitForAllRelays: true }
  );
  const logError = (error: unknown) =>
    console.error("Failed to read the saved settings:", error);
  const [cached, { events, complete }] = await Promise.all([
    fromDb.catch((error): NostrEvent[] => {
      logError(error);
      return [];
    }),
    fromRelays.catch((error) => {
      logError(error);
      return { events: [], complete: false };
    }),
  ]);
  const versions = new Map<string, NostrEvent>();
  for (const event of [...cached, ...events]) {
    if (event.kind === kind) versions.set(event.id, event);
  }
  return {
    versions: [...versions.values()].sort(compareReplaceableEvents),
    complete,
  };
}

/**
 * Applies the user's edit to the newest saved list. An entry that was loaded
 * but isn't saved was removed elsewhere, or is a default that was shown because
 * the saved list was missing. `keepUnsaved` keeps those entries.
 */
export function applyListEdit(
  edited: string[],
  loaded: string[],
  saved: string[],
  { keepUnsaved = false } = {}
): string[] {
  const kept = edited.filter(
    (entry) => keepUnsaved || saved.includes(entry) || !loaded.includes(entry)
  );
  const remaining = saved.filter(
    (entry) => edited.includes(entry) || !loaded.includes(entry)
  );
  // The first entry is the active mint or the primary server. Use the saved
  // order unless the user chose another one.
  const choseFirst =
    edited[0] !== loaded.find((entry) => edited.includes(entry));
  return [
    ...new Set(choseFirst ? [...kept, ...remaining] : [...remaining, ...kept]),
  ];
}

export async function saveRelayLists(
  nostr: NostrManager,
  signer: NostrSigner,
  edited: RelayLists,
  loaded: RelayLists
): Promise<RelayLists> {
  const pubkey = await signer.getPubKey();
  const { versions } = await fetchSavedVersions(
    nostr,
    pubkey,
    10002,
    `fetch-relays?pubkey=${pubkey}`
  );
  let lists = edited;
  if (versions.length > 0) {
    const saved = parseLatestRelayList(versions);
    lists = {
      relayList: applyListEdit(
        edited.relayList,
        loaded.relayList,
        // A saved list with only read and write relays uses the defaults too.
        saved.relayList.length > 0 ? saved.relayList : getDefaultRelays()
      ),
      readRelayList: applyListEdit(
        edited.readRelayList,
        loaded.readRelayList,
        saved.readRelayList
      ),
      writeRelayList: applyListEdit(
        edited.writeRelayList,
        loaded.writeRelayList,
        saved.writeRelayList
      ),
    };
  }
  storage.setJson(STORAGE_KEYS.RELAYS, lists.relayList);
  storage.setJson(STORAGE_KEYS.READ_RELAYS, lists.readRelayList);
  storage.setJson(STORAGE_KEYS.WRITE_RELAYS, lists.writeRelayList);
  await createNostrRelayEvent(nostr, signer);
  // What was published. An empty relay list is replaced by the defaults.
  return {
    relayList: getStoredRelays(),
    readRelayList: getStoredReadRelays(),
    writeRelayList: getStoredWriteRelays(),
  };
}

export async function saveBlossomServers(
  nostr: NostrManager,
  signer: NostrSigner,
  edited: string[],
  loaded: string[]
): Promise<string[]> {
  const pubkey = await signer.getPubKey();
  const { versions } = await fetchSavedVersions(
    nostr,
    pubkey,
    10063,
    `fetch-blossom?pubkey=${pubkey}`
  );
  const servers =
    versions.length > 0
      ? applyListEdit(edited, loaded, parseLatestBlossomServers(versions))
      : edited;
  storage.setJson(STORAGE_KEYS.BLOSSOM_SERVERS, servers);
  await createBlossomServerEvent(nostr, signer);
  // What was published. An empty list is replaced by the default server.
  return getStoredBlossomServers();
}

/**
 * Publishes the mint list with the newest saved wallet key, which may be newer
 * than `keys`. Returns the published mints.
 */
export async function saveWalletMints(
  nostr: NostrManager,
  signer: NostrSigner,
  keys: { cashuPubkey?: string; cashuPrivkey?: string },
  edited: string[],
  loaded: string[]
): Promise<string[]> {
  if (!keys.cashuPrivkey) return edited;
  try {
    const pubkey = await signer.getPubKey();
    const { versions, complete } = await fetchSavedVersions(
      nostr,
      pubkey,
      17375,
      `fetch-wallet?pubkey=${pubkey}`
    );
    // A relay that didn't answer could have a newer key than `keys`.
    if (versions.length === 0 && !complete) return edited;
    let saved: WalletConfigState = {
      latestKeypair: null,
      preferredMintConfig: null,
    };
    for (const event of versions) {
      // Throws if it can't be read. Publishing could delete a newer key then.
      const content = await signer.decrypt(pubkey, event.content);
      saved = applyWalletConfigContent(content, event, new Set(), [], saved);
      if (saved.latestKeypair) break;
    }
    // This browser can hold tokens from a mint that isn't saved.
    const mints = applyListEdit(
      edited,
      loaded,
      saved.preferredMintConfig?.mints ?? [],
      { keepUnsaved: true }
    );
    await publishWalletEvent(nostr, signer, saved.latestKeypair ?? keys, {
      mints,
    });
    return mints;
  } catch (error) {
    console.error("Failed to publish the wallet mints:", error);
    return edited;
  }
}

type Content = Record<string, any>;

/**
 * The newest saved profile (kind 0) or shop (kind 30019), or undefined if it
 * isn't newer than the loaded one.
 */
export async function fetchNewerContent(
  nostr: NostrManager,
  pubkey: string,
  kind: 0 | 30019,
  loadedAt = 0
): Promise<Content | undefined> {
  const { versions } = await fetchSavedVersions(
    nostr,
    pubkey,
    kind,
    `fetch-profiles?kind=${kind}&pubkeys=${pubkey}`
  );
  for (const event of versions) {
    if (event.created_at <= loadedAt) return undefined;
    const content = parseJsonSafely<Content>(event.content);
    if (content) return content;
  }
  return undefined;
}

/**
 * `saved` with the fields that the user changed since `loaded`. Forms turn
 * missing fields into empty ones, so those count as the same.
 */
export function applyFieldEdits(
  edited: Content,
  loaded: Content,
  saved: Content
): Content {
  const comparable = (value: unknown) =>
    Array.isArray(value) && value.length === 0
      ? "null"
      : JSON.stringify(value === 0 ? value : value || null);
  const result = { ...saved };
  for (const key of Object.keys({ ...loaded, ...edited })) {
    if (comparable(edited[key]) !== comparable(loaded[key])) {
      result[key] = edited[key];
    }
  }
  return result;
}
