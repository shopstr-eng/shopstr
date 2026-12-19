import { storage, STORAGE_KEYS } from "./storage";
import {
  isStorefrontSellerPubkey,
  STOREFRONT_SELLER_PARAM,
} from "./storefront-links";

/**
 * Shoppers sent here from a custom storefront domain carry the shop's pubkey
 * in the URL. Store it the same way a /shop/<slug> visit does so the cart and
 * listing pages stay scoped to that shop. Returns the adopted pubkey, if any.
 */
export const adoptStorefrontSellerFromUrl = (search: string): string | null => {
  const sellerPubkey = new URLSearchParams(search).get(STOREFRONT_SELLER_PARAM);
  if (!isStorefrontSellerPubkey(sellerPubkey)) return null;

  const previous =
    storage.getSessionItem(STORAGE_KEYS.SF_SELLER_PUBKEY) ||
    storage.getItem(STORAGE_KEYS.SF_SELLER_PUBKEY);
  if (previous !== sellerPubkey) {
    // The stored slug belonged to another shop; the theme wrapper sets the
    // new one once this shop's profile loads.
    storage.removeSessionItem(STORAGE_KEYS.SF_SHOP_SLUG);
    storage.removeItem(STORAGE_KEYS.SF_SHOP_SLUG);
  }
  storage.setSessionItem(STORAGE_KEYS.SF_SELLER_PUBKEY, sellerPubkey);
  storage.setItem(STORAGE_KEYS.SF_SELLER_PUBKEY, sellerPubkey);
  return sellerPubkey;
};

type StorefrontCartItem = {
  pubkey?: string;
};

export const getStorefrontCartQuantity = (sellerPubkey = "") => {
  const cartItems = storage.getJson<StorefrontCartItem[]>(
    STORAGE_KEYS.CART,
    [],
    {
      removeOnError: true,
      validate: Array.isArray,
    }
  );

  if (!sellerPubkey) {
    return cartItems.length;
  }

  return cartItems.filter((item) => item?.pubkey === sellerPubkey).length;
};
