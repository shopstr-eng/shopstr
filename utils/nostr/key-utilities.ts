import { generateSecretKey, getPublicKey, nip19 } from "nostr-tools";

export interface BunkerTokenParams {
  remotePubkey: string;
  relays: string[];
  secret?: string;
}

export async function generateKeys(): Promise<{ nsec: string; npub: string }> {
  const sk = generateSecretKey();
  const nsec = nip19.nsecEncode(sk);

  const pk = getPublicKey(sk);
  const npub = nip19.npubEncode(pk);

  return { nsec, npub };
}

// Decoding checks the bech32 checksum, so a key with a typo is rejected here
// instead of passing the form and failing later when it is decoded.
function isBech32Of(value: string, type: "npub" | "nsec"): boolean {
  // the signers only decode values that start with a lower case prefix
  if (!value.startsWith(`${type}1`)) return false;
  try {
    return nip19.decode(value).type === type;
  } catch {
    return false;
  }
}

export function validateNPubKey(publicKey: string) {
  return isBech32Of(publicKey, "npub");
}

export function validateNSecKey(privateKey: string) {
  return isBech32Of(privateKey, "nsec");
}

export const decryptNpub = (npub: string): string | null => {
  try {
    const decoded = nip19.decode(npub);
    return decoded.type === "npub" && typeof decoded.data === "string"
      ? decoded.data
      : null;
  } catch {
    return null;
  }
};

export function nostrExtensionLoaded() {
  if (typeof window === "undefined" || !window.nostr) {
    return false;
  }
  return true;
}

export function parseBunkerToken(token: string): BunkerTokenParams | null {
  try {
    if (!token.startsWith("bunker://")) {
      return null;
    }

    const url = new URL(token.replace("bunker://", "https://"));

    const remotePubkey = url.hostname;

    const relays = url.searchParams.getAll("relay");

    const secret = url.searchParams.get("secret") || undefined;

    return {
      remotePubkey,
      relays,
      secret,
    };
  } catch (error) {
    console.error("Failed to parse bunker token:", error);
    return null;
  }
}
