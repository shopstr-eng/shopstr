import { parseJsonWithFallback } from "./safe-json";
import type { StorageParseOptions } from "./safe-json";
import { storageEmitter } from "./storage-emitter";

/**
 * Storage Schema definition for consistent key management and type safety.
 * This acts as a single source of truth for all localStorage keys used in Shopstr.
 */
export const STORAGE_KEYS = {
  // Auth & Signer keys inherited from existing constants
  SIGNER: "signer",
  SIGN_IN_METHOD: "signInMethod",
  ENCRYPTED_PRIVATE_KEY: "encryptedPrivateKey",
  CLIENT_PUBKEY: "clientPubkey",
  CLIENT_PRIVKEY: "clientPrivkey",

  // Nostr & Relays
  RELAYS: "relays",
  READ_RELAYS: "readRelays",
  WRITE_RELAYS: "writeRelays",
  BLOSSOM_SERVERS: "blossomServers",

  // Wallet & Cashu
  MINTS: "mints",
  TOKENS: "tokens",
  HISTORY: "history",
  WOT: "wot",
  PENDING_MINT_QUOTES: "shopstr.pendingMintQuotes",
  PENDING_WALLET_MELTS: "shopstr.pendingWalletMelts",
  P2PK_ESCROW_RECORDS: "shopstr.p2pkEscrowRecords",
  P2PK_ESCROW_RECORDS_ENCRYPTED: "shopstr.p2pkEscrowRecords.encrypted",

  // NWC
  ENCRYPTED_NWC_STRING: "encryptedNWCString",
  NWC_STRING: "nwcString",
  NWC_INFO: "nwcInfo",

  // Bunker & Remote Signer
  BUNKER_REMOTE_PUBKEY: "bunkerRemotePubkey",
  BUNKER_RELAYS: "bunkerRelays",
  BUNKER_SECRET: "bunkerSecret",

  // Storefront & Cart (These were mostly unmanaged string literals)
  CART: "cart",
  CART_DISCOUNTS: "cartDiscounts",
  SAVED_ADDRESSES: "savedAddresses",
  SF_SELLER_PUBKEY: "sf_seller_pubkey",
  SF_SHOP_SLUG: "sf_shop_slug",
  SHIPPING_INFO: "shopstr_shipping_info",
  ORDER_SUMMARY: "orderSummary",

  // System
  MIGRATION_COMPLETE: "migrationComplete",
  THEME: "theme",
  USER_NPUB: "userNPub",
  USER_PUBKEY: "userPubkey",
  LEGACY_NPUB: "npub",
  LEGACY_SIGN_IN: "signIn",
  LEGACY_CHATS: "chats",
  LEGACY_CASHU_WALLET_RELAYS: "cashuWalletRelays",
  LAST_FILTERS_REF: "last-filters-ref",
  MY_LISTINGS_LAST_FILTERS_REF: "my-listings-last-filters-ref",
  MARKETPLACE_PAGE_GENERAL: "marketplace-page-general",
  MARKETPLACE_SORT_GENERAL: "marketplace-sort-general",
} as const;

export const STORAGE_KEY_PREFIXES = {
  QUARANTINED_CART_PAYMENT: "shopstr.quarantinedCartPayment.",
  USER_PROFILE: "shopstr:user-profile:",
  PAYMENT_REQUEST_SENT_AT: "shopstr.escrow.paymentRequestSentAt.",
  SELLER_WALLET_MATCH: "shopstr.sellerWalletMatch.",
  SELLER_CASHU_CLAIM: "shopstr.sellerCashuClaim.",
  MARKETPLACE_PAGE: "marketplace-page-",
  CASHU_COUNTERS: "shopstr.cashuCounters.",
  MARKETPLACE_SORT: "marketplace-sort-",
} as const;

export type StorageKey = (typeof STORAGE_KEYS)[keyof typeof STORAGE_KEYS];
export type StorageKeyPrefix =
  (typeof STORAGE_KEY_PREFIXES)[keyof typeof STORAGE_KEY_PREFIXES];
declare const dynamicStorageKeyBrand: unique symbol;
export type DynamicStorageKey = string & {
  readonly [dynamicStorageKeyBrand]: true;
};
export type StorageIdentifier = StorageKey | DynamicStorageKey;

export function createStorageKey(
  prefix: StorageKeyPrefix,
  identifier: string
): DynamicStorageKey {
  return `${prefix}${identifier}` as DynamicStorageKey;
}

class StorageManager {
  /**
   * Safe check for browser environment to prevent Next.js SSR hydration crashes
   */
  private get isBrowser(): boolean {
    return typeof window !== "undefined";
  }

  /**
   * Get a string item from localStorage
   */
  getItem(key: StorageIdentifier): string | null {
    if (!this.isBrowser) return null;
    return localStorage.getItem(key);
  }

  /**
   * Set a string item in localStorage
   */
  setItem(key: StorageIdentifier, value: string): void {
    if (!this.isBrowser) return;
    localStorage.setItem(key, value);
    storageEmitter.emit(key);
  }

  /**
   * Remove an item from localStorage
   */
  removeItem(key: StorageIdentifier): void {
    if (!this.isBrowser) return;
    localStorage.removeItem(key);
    storageEmitter.emit(key);
  }

  /**
   * Get and parse JSON data with a fallback and type-safety
   */
  getJson<T>(
    key: StorageIdentifier,
    fallback: T,
    options?: StorageParseOptions<T>
  ): T {
    if (!this.isBrowser) return fallback;
    const raw = localStorage.getItem(key);
    return parseJsonWithFallback(raw, fallback, {
      ...options,
      onError: (context) => {
        const contextWithKey = { ...context, key };
        options?.onError?.(contextWithKey);

        if (context.reason === "parse_error" && options?.removeOnError) {
          localStorage.removeItem(key);
        }

        if (
          context.reason === "validation_mismatch" &&
          options?.removeOnValidationError
        ) {
          localStorage.removeItem(key);
        }

        console.warn(`Storage parse error for key "${key}":`, context);
      },
    });
  }

  /**
   * Stringify and set JSON data in localStorage safely
   */
  setJson<T>(key: StorageIdentifier, value: T): void {
    if (!this.isBrowser) return;
    try {
      const serialized = JSON.stringify(value);
      localStorage.setItem(key, serialized);
      storageEmitter.emit(key);
    } catch (err) {
      console.error(`Failed to serialize data for storage key "${key}":`, err);
    }
  }

  /**
   * Clear multiple specific keys. Useful for logout routines.
   */
  clearKeys(keys: StorageIdentifier[]): void {
    if (!this.isBrowser) return;
    keys.forEach((key) => {
      localStorage.removeItem(key);
      storageEmitter.emit(key);
    });
  }

  /**
   * Clear ALL Shopstr-related storage.
   */
  clearAll(): void {
    if (!this.isBrowser) return;
    localStorage.clear();
    sessionStorage.clear();
    storageEmitter.emitAll();
  }

  // Session Storage Helpers (for non-persistent session data)

  setSessionItem(key: StorageIdentifier, value: string): void {
    if (!this.isBrowser) return;
    sessionStorage.setItem(key, value);
  }

  getSessionItem(key: StorageIdentifier): string | null {
    if (!this.isBrowser) return null;
    return sessionStorage.getItem(key);
  }

  /**
   * Get and parse JSON data from sessionStorage
   */
  getSessionJson<T>(
    key: StorageIdentifier,
    fallback: T,
    options?: StorageParseOptions<T>
  ): T {
    if (!this.isBrowser) return fallback;
    const raw = sessionStorage.getItem(key);
    return parseJsonWithFallback(raw, fallback, {
      ...options,
      onError: (context) => {
        const contextWithKey = { ...context, key };
        options?.onError?.(contextWithKey);

        if (context.reason === "parse_error" && options?.removeOnError) {
          sessionStorage.removeItem(key);
        }

        if (
          context.reason === "validation_mismatch" &&
          options?.removeOnValidationError
        ) {
          sessionStorage.removeItem(key);
        }

        console.warn(`SessionStorage parse error for key "${key}":`, context);
      },
    });
  }

  /**
   * Stringify and set JSON data in sessionStorage
   */
  setSessionJson<T>(key: StorageIdentifier, value: T): void {
    if (!this.isBrowser) return;
    try {
      const serialized = JSON.stringify(value);
      sessionStorage.setItem(key, serialized);
    } catch (err) {
      console.error(`Failed to serialize session data for key "${key}":`, err);
    }
  }

  /**
   * Remove an item from sessionStorage
   */
  removeSessionItem(key: StorageIdentifier): void {
    if (!this.isBrowser) return;
    sessionStorage.removeItem(key);
  }
}

export const storage = new StorageManager();
