import { createContext } from "react";
import {
  NostrEvent,
  NostrMessageEvent,
  ProfileData,
  ShopProfile,
  Community,
  CommunityPost,
} from "../types/types";
import { ProductData } from "../parsers/product-parser-functions";
import { Proof } from "@cashu/cashu-ts";
import type { FollowMutationResult } from "@/utils/nostr/nostr-helper-functions";

export interface ProfileContextInterface {
  profileData: Map<string, ProfileData>;
  isLoading: boolean;
  updateProfileData: (profileData: ProfileData) => void;
}

export const ProfileMapContext = createContext({
  profileData: new Map(),
  isLoading: true,
} as ProfileContextInterface);

export interface ShopContextInterface {
  shopData: Map<string, ShopProfile>;
  isLoading: boolean;
  updateShopData: (shopData: ShopProfile) => void;
}

export const ShopMapContext = createContext({
  shopData: new Map(),
  isLoading: true,
} as ShopContextInterface);

export interface ProductContextInterface {
  productEvents: NostrEvent[];
  isLoading: boolean;
  addNewlyCreatedProductEvent: (productEvent: NostrEvent) => void;
  removeDeletedProductEvent: (productId: string) => void;
}

export const ProductContext = createContext({
  productEvents: [],
  isLoading: true,
  addNewlyCreatedProductEvent: (_productEvent: NostrEvent) => {},
  removeDeletedProductEvent: (_productId: string) => {},
} as ProductContextInterface);

export interface ReviewsContextInterface {
  merchantReviewsData: Map<string, number[]>;
  productReviewsData: Map<string, Map<string, Map<string, string[][]>>>;
  isLoading: boolean;
  updateMerchantReviewsData: (
    merchantPubkey: string,
    merchantReviewsData: number[]
  ) => void;
  updateProductReviewsData: (
    merchantPubkey: string,
    productDTag: string,
    productReviewsData: Map<string, string[][]>
  ) => void;
}

export const ReviewsContext = createContext({
  merchantReviewsData: new Map(),
  productReviewsData: new Map(),
  isLoading: true,
  updateMerchantReviewsData: (
    _merchantPubkey: string,
    _merchantReviewsData: number[]
  ) => {},
  updateProductReviewsData: (
    _merchantPubkey: string,
    _productDTag: string,
    _productReviewsData: Map<string, string[][]>
  ) => {},
} as ReviewsContextInterface);

export interface ReportsContextInterface {
  reportEvents: NostrEvent[];
  isLoading: boolean;
  addReportEvent: (reportEvent: NostrEvent) => void;
}

export const ReportsContext = createContext({
  reportEvents: [],
  isLoading: true,
  addReportEvent: (_reportEvent: NostrEvent) => {},
} as ReportsContextInterface);

export interface CartContextInterface {
  cartAddresses: string[][];
  isLoading: boolean;
  addProductToCart: (productData: ProductData) => void;
  removeProductFromCart: (productData: ProductData) => void;
}

export const CartContext = createContext({
  cartAddresses: [],
  isLoading: true,
  addProductToCart: (_productData: ProductData) => {},
  removeProductFromCart: (_productData: ProductData) => {},
} as CartContextInterface);

export type ChatsMap = Map<string, NostrMessageEvent[]>;

export interface ChatsContextInterface {
  chatsMap: ChatsMap;
  isLoading: boolean;
  orderMessagesIncomplete?: boolean;
  addNewlyCreatedMessageEvent: (
    messageEvent: NostrMessageEvent,
    sent?: boolean
  ) => void;
  markAllMessagesAsRead: () => Promise<string[]>;
  newOrderIds: Set<string>;
}

export const ChatsContext = createContext({
  chatsMap: new Map(),
  isLoading: true,
  addNewlyCreatedMessageEvent: (
    _messageEvent: NostrMessageEvent,
    _sent?: boolean
  ) => {},
  markAllMessagesAsRead: async () => [] as string[],
  newOrderIds: new Set<string>(),
} as ChatsContextInterface);

export interface FollowsContextInterface {
  directFollowList: string[];
  followList: string[];
  firstDegreeFollowsLength: number;
  isLoading: boolean;
  addFollow: (pubkey: string) => Promise<FollowMutationResult>;
  removeFollow: (pubkey: string) => Promise<FollowMutationResult>;
}

export const FollowsContext = createContext({
  directFollowList: [],
  followList: [],
  firstDegreeFollowsLength: 0,
  isLoading: true,
  addFollow: async (_pubkey: string) => ({ ok: false, reason: "unknown" }),
  removeFollow: async (_pubkey: string) => ({ ok: false, reason: "unknown" }),
} as FollowsContextInterface);

export interface RelaysContextInterface {
  relayList: string[];
  readRelayList: string[];
  writeRelayList: string[];
  isLoading: boolean;
}

export const RelaysContext = createContext({
  relayList: [],
  readRelayList: [],
  writeRelayList: [],
  isLoading: true,
} as RelaysContextInterface);

export interface BlossomContextInterface {
  blossomServers: string[];
  isLoading: boolean;
}

export const BlossomContext = createContext({
  blossomServers: [],
  isLoading: true,
} as BlossomContextInterface);

export interface CashuWalletContextInterface {
  proofEvents: any[];
  cashuMints: string[];
  cashuProofs: Proof[];
  isLoading: boolean;
  cashuPubkey?: string;
  cashuPrivkey?: string;
  walletIdentityUnavailable?: boolean;
}

export const CashuWalletContext = createContext({
  proofEvents: [],
  cashuMints: [],
  cashuProofs: [],
  isLoading: true,
  cashuPubkey: undefined,
  cashuPrivkey: undefined,
  walletIdentityUnavailable: undefined,
} as CashuWalletContextInterface);

export interface CommunityContextInterface {
  communities: Map<string, Community>; // key is event id
  posts: Map<string, CommunityPost[]>; // key is community address (a-tag)
  isLoading: boolean;
  addCommunity: (community: Community) => void;
  removeCommunity: (communityId: string) => void;
}

export const CommunityContext = createContext({
  communities: new Map(),
  posts: new Map(),
  isLoading: true,
  addCommunity: (_community: Community) => {},
  removeCommunity: (_communityId: string) => {},
} as CommunityContextInterface);
