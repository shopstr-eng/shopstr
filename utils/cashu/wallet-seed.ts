import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import {
  Mint as CashuMint,
  Wallet as CashuWallet,
  type CounterRange,
  type CounterSource,
} from "@cashu/cashu-ts";
import { normalizeCashuPrivkey } from "@/utils/cashu/wallet-config";
import { withLock } from "@/utils/cashu/with-lock";
import {
  createStorageKey,
  storage,
  STORAGE_KEY_PREFIXES,
} from "@/utils/storage";

const SEED_INFO = "shopstr/cashu/nut-13/v1";

/**
 * Derive the NUT-13 seed from the Cashu wallet key, which is already backed up
 * in the encrypted kind 17375 event. The key can't be computed from the seed.
 * Changing this makes proofs from older seeds impossible to restore.
 */
export function deriveWalletSeed(cashuPrivkey: string): Uint8Array {
  const privkey = normalizeCashuPrivkey(cashuPrivkey);
  if (!privkey) throw new Error("Invalid Cashu wallet key");
  return hkdf(
    sha256,
    hexToBytes(privkey),
    undefined,
    utf8ToBytes(SEED_INFO),
    64
  );
}

/** Short public name for a seed, safe to save next to its counters. */
export function getSeedId(seed: Uint8Array): string {
  return bytesToHex(sha256(seed)).slice(0, 16);
}

/** The browser refused to save a counter, so using it would not be safe. */
export class CounterStorageError extends Error {}

/**
 * NUT-13 counters in localStorage, shared by every tab. A range is saved
 * before it is handed out, so a failed operation leaves a gap instead of a
 * counter that gets used twice.
 */
export class StoredCounterSource implements CounterSource {
  private readonly key;

  constructor(seedId: string) {
    this.key = createStorageKey(STORAGE_KEY_PREFIXES.CASHU_COUNTERS, seedId);
  }

  // cashu-ts reads counter 0 as "pick one for me", so real ones start at 1.
  private next(keysetId: string): number {
    return storage.getJson<Record<string, number>>(this.key, {})[keysetId] ?? 1;
  }

  private save(keysetId: string, next: number): void {
    const counters = storage.getJson<Record<string, number>>(this.key, {});
    storage.setJson(this.key, { ...counters, [keysetId]: next });
    if (this.next(keysetId) !== next) {
      throw new CounterStorageError("Could not save the Cashu wallet counter");
    }
  }

  reserve(keysetId: string, n: number): Promise<CounterRange> {
    return withLock(this.key, () => {
      const start = this.next(keysetId);
      if (n > 0) this.save(keysetId, start + n);
      return { start, count: n };
    });
  }

  advanceToAtLeast(keysetId: string, minNext: number): Promise<void> {
    return withLock(this.key, () => {
      if (this.next(keysetId) < minNext) this.save(keysetId, minNext);
    });
  }
}

/** Without a key the wallet falls back to random secrets, as before. */
export function createCashuWallet(
  mintUrl: string,
  cashuPrivkey?: string
): CashuWallet {
  const mint = new CashuMint(mintUrl);
  if (!cashuPrivkey) return new CashuWallet(mint);
  const seed = deriveWalletSeed(cashuPrivkey);
  return new CashuWallet(mint, {
    bip39seed: seed,
    counterSource: new StoredCounterSource(getSeedId(seed)),
  });
}
