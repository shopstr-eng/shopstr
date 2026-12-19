import { createContext } from "react";
import type { ShopstrHandoff } from "@/utils/storefront-links";

/**
 * Set by StorefrontLayout on a custom domain, where the buying flow lives on
 * the Shopstr domain. Null everywhere else.
 */
export const ShopstrHandoffContext = createContext<ShopstrHandoff | null>(null);
