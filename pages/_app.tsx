import type { AppProps } from "next/app";
import "../styles/globals.css";
import { useState, useEffect, useCallback, useContext, useRef } from "react";
import { useRouter } from "next/router";
import {
  ProfileMapContext,
  ProfileContextInterface,
  ShopMapContext,
  ShopContextInterface,
  ProductContext,
  ProductContextInterface,
  ChatsContextInterface,
  ChatsContext,
  ChatsMap,
  ReviewsContextInterface,
  ReviewsContext,
  ReportsContextInterface,
  ReportsContext,
  FollowsContextInterface,
  FollowsContext,
  RelaysContextInterface,
  RelaysContext,
  BlossomContextInterface,
  BlossomContext,
  CashuWalletContext,
  CashuWalletContextInterface,
  CommunityContext,
  CommunityContextInterface,
} from "../utils/context/context";
import {
  getLocalStorageData,
  getDefaultRelays,
  LogOut,
  followUser,
  unfollowUser,
} from "@/utils/nostr/nostr-helper-functions";
import type { FollowMutationResult } from "@/utils/nostr/nostr-helper-functions";
import { createNip98AuthorizationHeader } from "@/utils/nostr/nip98-auth";
import { HeroUIProvider, ToastProvider } from "@heroui/react";
import { ThemeProvider as NextThemesProvider } from "next-themes";
import {
  fetchReviews,
  fetchShopProfile,
  fetchProfile,
  fetchAllFollows,
  fetchAllRelays,
  fetchAllBlossomServers,
  fetchCashuWallet,
  fetchEscrowRecords,
  fetchAllCommunities,
  fetchGiftWrappedChatsAndMessages,
  fetchReports,
  getUniqueProofs,
} from "@/utils/nostr/fetch-service";
import { watchSavedProofs } from "@/utils/cashu/saved-proof-watcher";
import { addLatestCommunity } from "@/utils/nostr/community";
import { fetchAllPostsAbortable } from "@/utils/nostr/fetch-all-posts-abortable";
import { dedupeProductEvents } from "@/utils/nostr/product-events";
import type { ProfileCacheRead } from "@/utils/nostr/profile-cache";
import {
  NostrEvent,
  Community,
  ProfileData,
  NostrMessageEvent,
  ShopProfile,
} from "../utils/types/types";
import { Proof } from "@cashu/cashu-ts";
import TopNav from "@/components/nav-top";
import PageLoadingBar from "@/components/page-loading-bar";
import DynamicHead from "../components/dynamic-meta-head";
import StructuredData from "../components/structured-data";
import {
  NostrContextProvider,
  NWCContextProvider,
  SignerContextProvider,
  NostrContext,
  SignerContext,
} from "@/components/utility-components/nostr-context-provider";
import { retryFailedRelayPublishes } from "@/utils/nostr/retry-service";
import { mergeProductReviewsData } from "@/utils/parsers/product-reviews";
import { MintRecoveryBoot } from "@/components/utility-components/mint-recovery-boot";
import AgeGateHost from "@/components/age-restriction/age-gate-host";
import { NostrManager } from "@/utils/nostr/nostr-manager";
import {
  applyAuthoritativeFollowsRefresh,
  applyOptimisticFollow,
  applyOptimisticUnfollow,
} from "@/utils/nostr/follow-state";
import { storage, STORAGE_KEYS } from "@/utils/storage";

const mergeReportEvents = (
  existingReports: NostrEvent[],
  nextReports: NostrEvent[]
) => {
  const mergedReports = new Map(
    existingReports.map((event) => [event.id, event])
  );

  nextReports.forEach((reportEvent) => {
    const existingReport = mergedReports.get(reportEvent.id);
    if (
      !existingReport ||
      reportEvent.created_at >= existingReport.created_at
    ) {
      mergedReports.set(reportEvent.id, reportEvent);
    }
  });

  return Array.from(mergedReports.values()).sort(
    (a, b) => b.created_at - a.created_at
  );
};

function Shopstr({ props }: { props: AppProps }) {
  const { Component, pageProps } = props;
  const { nostr } = useContext(NostrContext);
  const { signer, isLoggedIn } = useContext(SignerContext);

  const [productContext, setProductContext] = useState<ProductContextInterface>(
    {
      productEvents: [],
      isLoading: true,
      addNewlyCreatedProductEvent: (productEvent: NostrEvent) => {
        setProductContext((productContext) => {
          return {
            productEvents: dedupeProductEvents([
              ...productContext.productEvents,
              productEvent,
            ]),
            isLoading: false,
            addNewlyCreatedProductEvent:
              productContext.addNewlyCreatedProductEvent,
            removeDeletedProductEvent: productContext.removeDeletedProductEvent,
          };
        });
      },
      removeDeletedProductEvent: (productId: string) => {
        setProductContext((productContext) => {
          const productEvents = [...productContext.productEvents].filter(
            (event) => event.id !== productId
          );
          return {
            productEvents: productEvents,
            isLoading: false,
            addNewlyCreatedProductEvent:
              productContext.addNewlyCreatedProductEvent,
            removeDeletedProductEvent: productContext.removeDeletedProductEvent,
          };
        });
      },
    }
  );

  const [reportsContext, setReportsContext] = useState<ReportsContextInterface>(
    {
      reportEvents: [],
      isLoading: true,
      addReportEvent: (reportEvent: NostrEvent) => {
        setReportsContext((reportsContext) => {
          return {
            reportEvents: mergeReportEvents(reportsContext.reportEvents, [
              reportEvent,
            ]),
            isLoading: false,
            addReportEvent: reportsContext.addReportEvent,
          };
        });
      },
    }
  );

  const [reviewsContext, setReviewsContext] = useState<ReviewsContextInterface>(
    {
      merchantReviewsData: new Map(),
      productReviewsData: new Map(),
      isLoading: true,
      updateMerchantReviewsData: (
        merchantPubkey: string,
        merchantReviewsData: number[]
      ) => {
        setReviewsContext((reviewsContext) => {
          const merchantReviewsDataMap = new Map(
            reviewsContext.merchantReviewsData
          );
          merchantReviewsDataMap.set(merchantPubkey, merchantReviewsData);
          return {
            merchantReviewsData: merchantReviewsDataMap,
            productReviewsData: reviewsContext.productReviewsData,
            isLoading: false,
            updateMerchantReviewsData: reviewsContext.updateMerchantReviewsData,
            updateProductReviewsData: reviewsContext.updateProductReviewsData,
          };
        });
      },
      updateProductReviewsData: (
        merchantPubkey: string,
        productDTag: string,
        productReviewsData: Map<string, string[][]>
      ) => {
        setReviewsContext((reviewsContext) => {
          // Merged into the product's existing reviews, so posting one review
          // does not hide the others until a reload.
          const productReviewsDataMap = mergeProductReviewsData(
            reviewsContext.productReviewsData,
            merchantPubkey,
            productDTag,
            productReviewsData
          );
          return {
            merchantReviewsData: reviewsContext.merchantReviewsData,
            productReviewsData: productReviewsDataMap,
            isLoading: false,
            updateMerchantReviewsData: reviewsContext.updateMerchantReviewsData,
            updateProductReviewsData: reviewsContext.updateProductReviewsData,
          };
        });
      },
    }
  );

  const [shopContext, setShopContext] = useState<ShopContextInterface>({
    shopData: new Map(),
    isLoading: true,
    updateShopData: (shopData: ShopProfile) => {
      setShopContext((shopContext) => {
        const shopDataMap = new Map(shopContext.shopData);
        shopDataMap.set(shopData.pubkey, shopData);
        return {
          shopData: shopDataMap,
          isLoading: false,
          updateShopData: shopContext.updateShopData,
        };
      });
    },
  });

  const [profileContext, setProfileContext] = useState<ProfileContextInterface>(
    {
      profileData: new Map(),
      isLoading: true,
      updateProfileData: (profileData: ProfileData) => {
        setProfileContext((profileContext) => {
          const newProfileData = new Map(profileContext.profileData);
          newProfileData.set(profileData.pubkey, profileData);
          return {
            profileData: newProfileData,
            isLoading: false,
            updateProfileData: profileContext.updateProfileData,
          };
        });
      },
    }
  );

  const [chatsMap, setChatMap] = useState(new Map());
  const [isChatLoading, setIsChatLoading] = useState(true);
  const [newOrderIds, setNewOrderIds] = useState<Set<string>>(new Set());

  const addNewlyCreatedMessageEvent = useCallback(
    async (messageEvent: NostrMessageEvent, sent?: boolean) => {
      const pubkey = await signer?.getPubKey();
      const newChatsMap = new Map(chatsMap);
      const eventWithReadStatus = {
        ...messageEvent,
        read: sent ? true : false,
      };
      let chatArray;
      if (messageEvent.pubkey === pubkey) {
        const recipientPubkey = messageEvent.tags.find(
          (tag) => tag[0] === "p"
        )?.[1];
        if (recipientPubkey) {
          chatArray = newChatsMap.get(recipientPubkey) || [];
          if (sent) {
            chatArray.push(eventWithReadStatus);
          } else {
            chatArray = [eventWithReadStatus, ...chatArray];
          }
          newChatsMap.set(recipientPubkey, chatArray);
        }
      } else {
        chatArray = newChatsMap.get(messageEvent.pubkey) || [];
        if (sent) {
          chatArray.push(eventWithReadStatus);
        } else {
          chatArray = [eventWithReadStatus, ...chatArray];
        }
        newChatsMap.set(messageEvent.pubkey, chatArray);
      }
      setChatMap(newChatsMap);
      setIsChatLoading(false);
    },
    [chatsMap, signer]
  );

  const markAllMessagesAsRead = useCallback(async (): Promise<string[]> => {
    const unreadMessageIds: string[] = [];
    const wrappedEventIds: string[] = [];

    for (const [_, messages] of chatsMap) {
      for (const message of messages as NostrMessageEvent[]) {
        if (!message.read) {
          unreadMessageIds.push(message.id);
          if (message.wrappedEventId) {
            wrappedEventIds.push(message.wrappedEventId);
          }
        }
      }
    }

    if (unreadMessageIds.length > 0) {
      try {
        const idsForDb =
          wrappedEventIds.length > 0 ? wrappedEventIds : unreadMessageIds;
        const body = JSON.stringify({ messageIds: idsForDb });
        const authHeader = await createNip98AuthorizationHeader(
          signer!,
          `${window.location.origin}/api/db/mark-messages-read`,
          "POST",
          body
        );
        await fetch("/api/db/mark-messages-read", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: authHeader,
          },
          body,
        });

        setNewOrderIds(new Set(unreadMessageIds));

        const newChatsMap = new Map(chatsMap);
        for (const [pubkey, messages] of newChatsMap) {
          const updatedMessages = (messages as NostrMessageEvent[]).map(
            (msg) => ({
              ...msg,
              read: true,
            })
          );
          newChatsMap.set(pubkey, updatedMessages);
        }
        setChatMap(newChatsMap);
      } catch (error) {
        console.error("Failed to mark messages as read:", error);
      }
    }

    return unreadMessageIds;
  }, [chatsMap, signer]);

  const [followsContext, setFollowsContext] = useState<FollowsContextInterface>(
    {
      directFollowList: [],
      followList: [],
      firstDegreeFollowsLength: 0,
      isLoading: true,
      addFollow: async () => ({ ok: false, reason: "unknown" }),
      removeFollow: async () => ({ ok: false, reason: "unknown" }),
    }
  );

  const refreshFollowsAfterMutation = useCallback(
    async (mutationVersion: number) => {
      if (!nostr || !signer) return;

      try {
        const userPubkey = await signer.getPubKey();
        const { relays, readRelays } = getLocalStorageData();
        const allRelays = [...new Set([...relays, ...readRelays])];
        const effectiveRelays =
          allRelays.length > 0 ? allRelays : getDefaultRelays();

        await fetchAllFollows(
          nostr,
          effectiveRelays,
          (
            directFollowList,
            followList,
            firstDegreeFollowsLength,
            isLoading
          ) => {
            setFollowsContext((prev) => {
              if (followsMutationVersionRef.current !== mutationVersion) {
                return {
                  ...prev,
                  isLoading,
                };
              }

              return applyAuthoritativeFollowsRefresh(prev, {
                directFollowList,
                followList,
                firstDegreeFollowsLength,
                isLoading,
              });
            });
          },
          userPubkey
        );
      } catch (error) {
        console.error("Failed to refresh follows after mutation:", error);
        setFollowsContext((prev) =>
          followsMutationVersionRef.current === mutationVersion
            ? { ...prev, isLoading: false }
            : prev
        );
      }
    },
    [nostr, signer]
  );

  const addFollow = useCallback(
    async (targetPubkey: string): Promise<FollowMutationResult> => {
      if (!nostr || !signer) return { ok: false, reason: "unknown" };

      const result = await followUser(nostr, signer, targetPubkey);
      if (!result.ok) return result;

      const mutationVersion = followsMutationVersionRef.current + 1;
      followsMutationVersionRef.current = mutationVersion;
      setFollowsContext(
        (prev) => applyOptimisticFollow(prev, targetPubkey).state
      );
      void refreshFollowsAfterMutation(mutationVersion);

      return result;
    },
    [nostr, refreshFollowsAfterMutation, signer]
  );

  const removeFollow = useCallback(
    async (targetPubkey: string): Promise<FollowMutationResult> => {
      if (!nostr || !signer) return { ok: false, reason: "unknown" };

      const result = await unfollowUser(nostr, signer, targetPubkey);
      if (!result.ok) return result;

      const mutationVersion = followsMutationVersionRef.current + 1;
      followsMutationVersionRef.current = mutationVersion;
      setFollowsContext(
        (prev) => applyOptimisticUnfollow(prev, targetPubkey).state
      );
      void refreshFollowsAfterMutation(mutationVersion);

      return result;
    },
    [nostr, refreshFollowsAfterMutation, signer]
  );

  useEffect(() => {
    setFollowsContext((prev) => ({
      ...prev,
      addFollow,
      removeFollow,
    }));
  }, [addFollow, removeFollow]);

  const [communityContext, setCommunityContext] =
    useState<CommunityContextInterface>({
      communities: new Map(),
      posts: new Map(),
      isLoading: true,
      addCommunity: (community: Community) => {
        setCommunityContext((prev) => {
          const newCommunities = new Map(prev.communities);
          addLatestCommunity(newCommunities, community);
          return {
            ...prev,
            communities: newCommunities,
          };
        });
      },
      removeCommunity: (communityId: string) => {
        setCommunityContext((prev) => {
          const newCommunities = new Map(prev.communities);
          newCommunities.delete(communityId);
          return {
            ...prev,
            communities: newCommunities,
          };
        });
      },
    });

  const [relaysContext, setRelaysContext] = useState<RelaysContextInterface>({
    relayList: [],
    readRelayList: [],
    writeRelayList: [],
    isLoading: true,
  });

  const [blossomContext, setBlossomContext] = useState<BlossomContextInterface>(
    {
      blossomServers: [],
      isLoading: true,
    }
  );

  const [cashuWalletContext, setCashuWalletContext] =
    useState<CashuWalletContextInterface>({
      proofEvents: [],
      cashuMints: [],
      cashuProofs: [],
      isLoading: true,
    });
  const hydratedMarketplaceProductIdsRef = useRef<Set<string>>(new Set());
  const pendingMarketplaceProductIdsRef = useRef<Set<string>>(new Set());
  const didCompleteInitialMarketplaceHydrationRef = useRef(false);
  const followsMutationVersionRef = useRef(0);

  const mergeReportsContext = (nextReports: NostrEvent[]) => {
    if (nextReports.length === 0) return;

    setReportsContext((reportsContext) => {
      return {
        reportEvents: mergeReportEvents(
          reportsContext.reportEvents,
          nextReports
        ),
        isLoading: false,
        addReportEvent: reportsContext.addReportEvent,
      };
    });
  };

  const getReviewerPubkeysFromReviewMap = (
    productReviewsMap: Map<string, Map<string, Map<string, string[][]>>>
  ) => {
    const reviewerPubkeys = new Set<string>();

    productReviewsMap.forEach((merchantProducts) => {
      merchantProducts.forEach((productReviews) => {
        productReviews.forEach((_, reviewerPubkey) => {
          if (reviewerPubkey) {
            reviewerPubkeys.add(reviewerPubkey);
          }
        });
      });
    });

    return Array.from(reviewerPubkeys);
  };

  const editProductContext = (
    productEvents: NostrEvent[] | null,
    isLoading: boolean
  ) => {
    setProductContext((productContext) => {
      return {
        productEvents: productEvents
          ? dedupeProductEvents(productEvents)
          : productContext.productEvents,
        isLoading: isLoading,
        addNewlyCreatedProductEvent: productContext.addNewlyCreatedProductEvent,
        removeDeletedProductEvent: productContext.removeDeletedProductEvent,
      };
    });
  };

  const editReviewsContext = (
    merchantReviewsData: Map<string, number[]>,
    productReviewsData: Map<string, Map<string, Map<string, string[][]>>>,
    isLoading: boolean
  ) => {
    setReviewsContext((reviewsContext) => {
      return {
        merchantReviewsData,
        productReviewsData,
        isLoading,
        updateMerchantReviewsData: reviewsContext.updateMerchantReviewsData,
        updateProductReviewsData: reviewsContext.updateProductReviewsData,
      };
    });
  };

  const editReportsContext = (
    reportEvents: NostrEvent[],
    isLoading: boolean
  ) => {
    setReportsContext((reportsContext) => {
      return {
        reportEvents,
        isLoading,
        addReportEvent: reportsContext.addReportEvent,
      };
    });
  };

  const editShopContext = (
    shopData: Map<string, ShopProfile>,
    isLoading: boolean
  ) => {
    setShopContext((shopContext) => {
      return {
        shopData,
        isLoading,
        updateShopData: shopContext.updateShopData,
      };
    });
  };

  const editProfileContext = (
    profileData: Map<string, ProfileData | null>,
    isLoading: boolean
  ) => {
    setProfileContext((profileContext) => {
      const mergedProfileData = new Map(profileContext.profileData);

      profileData.forEach((incomingProfile, pubkey) => {
        if (!incomingProfile) return;
        const existingProfile = mergedProfileData.get(pubkey);
        if (existingProfile && Array.isArray(incomingProfile?.badges)) {
          mergedProfileData.set(pubkey, {
            ...existingProfile,
            badges: incomingProfile.badges,
          });
          return;
        }
        if (
          !existingProfile ||
          (incomingProfile?.created_at ?? 0) >
            (existingProfile?.created_at ?? 0)
        ) {
          mergedProfileData.set(pubkey, incomingProfile);
          return;
        }

        if (
          (incomingProfile?.created_at ?? 0) ===
          (existingProfile?.created_at ?? 0)
        ) {
          mergedProfileData.set(pubkey, {
            ...existingProfile,
            ...incomingProfile,
          });
        }
      });

      return {
        profileData: mergedProfileData,
        isLoading,
        updateProfileData: profileContext.updateProfileData,
      };
    });
  };

  const editChatContext = (chatsMap: ChatsMap, isLoading: boolean) => {
    setChatMap(chatsMap);
    setIsChatLoading(isLoading);
  };

  const editCommunityContext = (
    communities: Map<string, Community>,
    isLoading: boolean
  ) => {
    setCommunityContext((prev) => ({
      ...prev,
      communities,
      isLoading,
    }));
  };

  const editRelaysContext = (
    relayList: string[],
    readRelayList: string[],
    writeRelayList: string[],
    isLoading: boolean
  ) => {
    setRelaysContext({
      relayList,
      readRelayList,
      writeRelayList,
      isLoading,
    });
  };

  const editBlossomContext = (blossomServers: string[], isLoading: boolean) => {
    setBlossomContext({
      blossomServers,
      isLoading,
    });
  };

  const editCashuWalletContext = (
    proofEvents: any[],
    cashuMints: string[],
    cashuProofs: Proof[],
    isLoading: boolean,
    keys?: {
      cashuPubkey?: string;
      cashuPrivkey?: string;
      walletIdentityUnavailable?: boolean;
    }
  ) => {
    setCashuWalletContext({
      proofEvents,
      cashuMints,
      cashuProofs,
      isLoading,
      cashuPubkey: keys?.cashuPubkey,
      cashuPrivkey: keys?.cashuPrivkey,
      walletIdentityUnavailable: keys?.walletIdentityUnavailable,
    });
  };

  const [focusedPubkey, setFocusedPubkey] = useState("");
  const [selectedSection, setSelectedSection] = useState("");

  const router = useRouter();
  const initializationRunRef = useRef(0);

  /** FETCH initial FOLLOWS, RELAYS, PRODUCTS, and PROFILES **/
  useEffect(() => {
    const abortController = new AbortController();
    const savedProofWatcher = watchSavedProofs();

    async function fetchData() {
      const runId = ++initializationRunRef.current;
      const isCurrentRun = () => runId === initializationRunRef.current;
      const capturedFollowsMutationVersion = followsMutationVersionRef.current;
      type EditorFn = (...args: any[]) => void;

      const guard = <TFn extends EditorFn>(fn: TFn) => {
        return ((...args: Parameters<TFn>) => {
          if (!isCurrentRun()) return;
          fn(...args);
        }) as TFn;
      };
      const createGuardedEditors = <T extends Record<string, EditorFn>>(
        editors: T
      ): T => {
        const guardedEditors = {} as T;

        (Object.keys(editors) as Array<keyof T>).forEach((key) => {
          guardedEditors[key] = guard(editors[key]);
        });

        return guardedEditors;
      };

      const {
        guardedEditProductContext,
        guardedEditReviewsContext,
        guardedEditReportsContext,
        guardedEditShopContext,
        guardedEditProfileContext,
        guardedEditChatContext,
        guardedEditFollowsContext,
        guardedEditRelaysContext,
        guardedEditBlossomContext,
        guardedEditCashuWalletContext,
        guardedEditCommunityContext,
      } = createGuardedEditors({
        guardedEditProductContext: editProductContext,
        guardedEditReviewsContext: editReviewsContext,
        guardedEditReportsContext: editReportsContext,
        guardedEditShopContext: editShopContext,
        guardedEditProfileContext: editProfileContext,
        guardedEditChatContext: editChatContext,
        guardedEditFollowsContext: (
          directFollowList: string[],
          followList: string[],
          firstDegreeFollowsLength: number,
          isLoading: boolean
        ) => {
          setFollowsContext((prev) => {
            const userMutatedSinceFetchStarted =
              followsMutationVersionRef.current >
              capturedFollowsMutationVersion;

            if (userMutatedSinceFetchStarted) {
              return {
                ...prev,
                isLoading,
              };
            }

            return {
              ...prev,
              directFollowList,
              followList,
              firstDegreeFollowsLength,
              isLoading,
            };
          });
        },
        guardedEditRelaysContext: editRelaysContext,
        guardedEditBlossomContext: editBlossomContext,
        guardedEditCashuWalletContext: editCashuWalletContext,
        guardedEditCommunityContext: editCommunityContext,
      });

      const runTask = async <T,>(
        taskName: string,
        task: () => Promise<T>,
        onError?: () => void
      ): Promise<T | undefined> => {
        try {
          return await task();
        } catch (error) {
          console.error(`Error ${taskName}:`, error);
          if (isCurrentRun()) {
            onError?.();
          }
          return undefined;
        }
      };

      try {
        // Check login status
        if (getLocalStorageData().signInMethod === "amber") {
          LogOut();
          return;
        }

        if (
          getLocalStorageData().signInMethod === "extension" ||
          getLocalStorageData().signer?.type === "nip07"
        ) {
          if (!window.nostr?.nip44) {
            LogOut();
            return;
          }
        }

        // Initialize relays
        const relays = getLocalStorageData().relays || [];
        const readRelays = getLocalStorageData().readRelays || [];
        let allRelays = [...relays, ...readRelays];

        if (allRelays.length === 0) {
          allRelays = getDefaultRelays();
          storage.setJson(STORAGE_KEYS.RELAYS, allRelays);
        }

        // Fire them first and in parellel since independent of each other and other depend on it
        const [relayResult, userPubkey] = await Promise.all([
          runTask(
            "fetching relays",
            () =>
              fetchAllRelays(
                nostr!,
                signer!,
                allRelays,
                guardedEditRelaysContext
              ),
            () => guardedEditRelaysContext([], [], [], false)
          ),
          runTask(
            "resolving signer pubkey",
            async () => (await signer?.getPubKey()) || undefined
          ),
        ]);

        if (!isCurrentRun()) return;

        if (
          relayResult &&
          (relayResult.relayList.length !== 0 ||
            relayResult.readRelayList.length !== 0 ||
            relayResult.writeRelayList.length !== 0)
        ) {
          // A list can hold only read and write relays. Keep the defaults for
          // general use then.
          const generalRelays =
            relayResult.relayList.length !== 0
              ? relayResult.relayList
              : getDefaultRelays();
          storage.setJson(STORAGE_KEYS.RELAYS, generalRelays);
          storage.setJson(STORAGE_KEYS.READ_RELAYS, relayResult.readRelayList);
          storage.setJson(
            STORAGE_KEYS.WRITE_RELAYS,
            relayResult.writeRelayList
          );
          allRelays = [...generalRelays, ...relayResult.readRelayList];
        }

        const initialUserProfileFetch =
          isLoggedIn && userPubkey
            ? fetchProfile(
                nostr!,
                allRelays,
                [userPubkey],
                guardedEditProfileContext,
                profileContext.profileData
              ).catch((error) => {
                console.error("Error fetching current user profile:", error);
              })
            : Promise.resolve();

        // We just fire them and not await them so that they just update their context and not block others
        const blossomPromise = runTask(
          "fetching blossom servers",
          () =>
            fetchAllBlossomServers(
              nostr!,
              signer!,
              allRelays,
              guardedEditBlossomContext
            ),
          () => guardedEditBlossomContext([], false)
        );

        const walletPromise = isLoggedIn
          ? runTask(
              "fetching wallet",
              () =>
                fetchCashuWallet(
                  nostr!,
                  signer!,
                  allRelays,
                  guardedEditCashuWalletContext
                ),
              () => guardedEditCashuWalletContext([], [], [], false)
            )
          : Promise.resolve(undefined);

        const escrowPromise = isLoggedIn
          ? runTask("fetching escrow records", () =>
              fetchEscrowRecords(nostr!, signer!, allRelays)
            )
          : Promise.resolve(undefined);

        const followsPromise = runTask(
          "fetching follows",
          () =>
            fetchAllFollows(
              nostr!,
              allRelays,
              guardedEditFollowsContext,
              userPubkey
            ),
          () => guardedEditFollowsContext([], [], 0, false)
        );

        const communitiesPromise = runTask(
          "fetching communities",
          () =>
            fetchAllCommunities(nostr!, allRelays, guardedEditCommunityContext),
          () => guardedEditCommunityContext(new Map(), false)
        );

        const productsPromise = runTask(
          "fetching products",
          () =>
            fetchAllPostsAbortable(
              nostr!,
              allRelays,
              guardedEditProductContext,
              abortController.signal
            ),
          () => guardedEditProductContext(null, false)
        );

        const chatsPromise = isLoggedIn
          ? runTask(
              "fetching chats",
              () =>
                fetchGiftWrappedChatsAndMessages(
                  nostr!,
                  signer!,
                  allRelays,
                  guardedEditChatContext,
                  userPubkey
                ),
              () => guardedEditChatContext(new Map(), false)
            )
          : Promise.resolve(undefined);

        // Run them in parellel first since required for profile/shops/reviews
        const [productsResult, chatsResult] = await Promise.all([
          productsPromise,
          chatsPromise,
        ]);

        if (!isCurrentRun()) return;

        // Derive the pubkey list
        const productEvents = productsResult?.productEvents ?? [];
        const profileSetFromProducts =
          productsResult?.profileSetFromProducts ?? new Set<string>();
        const profileSetFromChats =
          chatsResult?.profileSetFromChats ?? new Set<string>();

        const pubkeySet = new Set<string>([
          ...profileSetFromProducts,
          ...profileSetFromChats,
        ]);

        if (userPubkey) {
          pubkeySet.add(userPubkey);
        }

        const pubkeysToFetchProfilesFor = Array.from(pubkeySet);
        const profileCacheRead: ProfileCacheRead = isLoggedIn
          ? { mode: "unfiltered" }
          : {
              mode: "public-listing-authors",
              pubkeys: Array.from(profileSetFromProducts),
            };

        await initialUserProfileFetch;

        // These start immediately — no waiting for wallet, blossom, follows, or communities.
        const [, , reviewsResult] = await Promise.all([
          runTask(
            "fetching profiles",
            () =>
              fetchProfile(
                nostr!,
                allRelays,
                pubkeysToFetchProfilesFor,
                guardedEditProfileContext,
                profileContext.profileData,
                profileCacheRead
              ),
            () =>
              guardedEditProfileContext(
                new Map(profileContext.profileData),
                false
              )
          ),
          runTask(
            "fetching shop profiles",
            () =>
              fetchShopProfile(
                nostr!,
                allRelays,
                pubkeysToFetchProfilesFor,
                guardedEditShopContext,
                profileCacheRead
              ),
            () => guardedEditShopContext(new Map(), false)
          ),
          runTask(
            "fetching reviews",
            () =>
              fetchReviews(
                nostr!,
                allRelays,
                productEvents,
                guardedEditReviewsContext
              ),
            () => guardedEditReviewsContext(new Map(), new Map(), false)
          ),
        ]);

        if (!isCurrentRun()) return;

        const reviewerPubkeysFromReviews = reviewsResult?.productReviewsMap
          ? getReviewerPubkeysFromReviewMap(reviewsResult.productReviewsMap)
          : [];

        await runTask(
          "fetching reports",
          () =>
            fetchReports(
              nostr!,
              allRelays,
              productEvents,
              guardedEditReportsContext,
              reviewerPubkeysFromReviews
            ),
          () => guardedEditReportsContext([], false)
        );

        if (!isCurrentRun()) return;

        hydratedMarketplaceProductIdsRef.current = new Set(
          productEvents.map((event) => event.id).filter(Boolean)
        );
        didCompleteInitialMarketplaceHydrationRef.current = true;

        // By now these are likely already done; we await to catch errors and read results.
        const [blossomResult, walletResult] = await Promise.all([
          blossomPromise,
          walletPromise,
          followsPromise,
          communitiesPromise,
          escrowPromise,
        ]);

        if (!isCurrentRun()) return;

        if (blossomResult?.blossomServers?.length) {
          storage.setJson(
            STORAGE_KEYS.BLOSSOM_SERVERS,
            blossomResult.blossomServers
          );
        }

        if (walletResult?.cashuMints?.length && walletResult.cashuProofs) {
          const { tokens: currentTokens } = getLocalStorageData();
          // Proofs seen here before are either still in currentTokens, or a
          // payment took them out after the wallet was fetched.
          const mergedProofs = getUniqueProofs([
            ...(currentTokens as Proof[]),
            ...walletResult.cashuProofs.filter(
              (proof) => !savedProofWatcher.hasSeen(proof)
            ),
          ]).filter(
            (proof) => !walletResult.spentProofSecrets?.has(proof.secret)
          );

          storage.setJson(STORAGE_KEYS.MINTS, walletResult.cashuMints);
          storage.setJson(STORAGE_KEYS.TOKENS, mergedProofs);
        }

        await runTask("retrying relay publishes", async () => {
          if (!signer) {
            return;
          }

          const { relays, writeRelays } = getLocalStorageData();
          const retryNostr = new NostrManager([...relays, ...writeRelays]);
          try {
            await retryFailedRelayPublishes(retryNostr, signer);
          } finally {
            retryNostr.close();
          }
        });
      } catch (error) {
        console.error("Critical error during app initialization:", error);
        if (!isCurrentRun()) return;
        guardedEditProductContext([], false);
        guardedEditReviewsContext(new Map(), new Map(), false);
        guardedEditReportsContext([], false);
        guardedEditShopContext(new Map(), false);
        guardedEditProfileContext(new Map(), false);
        guardedEditChatContext(new Map(), false);
        guardedEditFollowsContext([], [], 0, false);
        guardedEditRelaysContext([], [], [], false);
        guardedEditBlossomContext([], false);
        guardedEditCashuWalletContext([], [], [], false);
        guardedEditCommunityContext(new Map(), false);
        didCompleteInitialMarketplaceHydrationRef.current = true;
      }
    }

    fetchData().finally(savedProofWatcher.stop);

    return () => {
      abortController.abort();
      savedProofWatcher.stop();
    };
  }, [nostr, signer, isLoggedIn]);

  useEffect(() => {
    if (
      !nostr ||
      !didCompleteInitialMarketplaceHydrationRef.current ||
      productContext.isLoading ||
      !Array.isArray(productContext.productEvents)
    ) {
      return;
    }

    const allRelays = [
      ...new Set([...relaysContext.relayList, ...relaysContext.readRelayList]),
    ];
    const effectiveRelays =
      allRelays.length > 0 ? allRelays : getDefaultRelays();

    const nextProducts = (productContext.productEvents as NostrEvent[]).filter(
      (event) =>
        event.id &&
        !hydratedMarketplaceProductIdsRef.current.has(event.id) &&
        !pendingMarketplaceProductIdsRef.current.has(event.id)
    );

    if (nextProducts.length === 0) return;

    nextProducts.forEach((event) => {
      pendingMarketplaceProductIdsRef.current.add(event.id);
    });

    let isActive = true;

    const hydrateReportDelta = async () => {
      try {
        const { reportEvents } = await fetchReports(
          nostr,
          effectiveRelays,
          nextProducts,
          () => {}
        );

        if (!isActive) return;

        mergeReportsContext(reportEvents);

        nextProducts.forEach((event) => {
          hydratedMarketplaceProductIdsRef.current.add(event.id);
        });
      } catch (error) {
        console.error("Failed to hydrate report data for new listings:", error);
      } finally {
        nextProducts.forEach((event) => {
          pendingMarketplaceProductIdsRef.current.delete(event.id);
        });
      }
    };

    hydrateReportDelta();

    return () => {
      isActive = false;
    };
  }, [
    nostr,
    productContext.isLoading,
    productContext.productEvents,
    relaysContext.readRelayList,
    relaysContext.relayList,
  ]);

  useEffect(() => {
    if ("serviceWorker" in navigator) {
      window.addEventListener("load", () => {
        navigator.serviceWorker
          .register("/service-worker.js")
          .catch((registrationError) => {
            console.error(
              "Service Worker registration failed: ",
              registrationError
            );
          });
      });
    }
  }, []);

  return (
    <>
      <DynamicHead
        productEvents={productContext.productEvents}
        shopEvents={shopContext.shopData}
        profileData={profileContext.profileData}
        ssrOgMeta={pageProps.ogMeta ?? null}
      />
      <StructuredData />
      <PageLoadingBar />
      <CommunityContext.Provider value={communityContext}>
        <RelaysContext.Provider value={relaysContext}>
          <BlossomContext.Provider value={blossomContext}>
            <CashuWalletContext.Provider value={cashuWalletContext}>
              <MintRecoveryBoot />
              <FollowsContext.Provider value={followsContext}>
                <ProductContext.Provider value={productContext}>
                  <AgeGateHost focusedPubkey={focusedPubkey}>
                    <ReviewsContext.Provider value={reviewsContext}>
                      <ReportsContext.Provider value={reportsContext}>
                        <ProfileMapContext.Provider value={profileContext}>
                          <ShopMapContext.Provider value={shopContext}>
                            <ChatsContext.Provider
                              value={
                                {
                                  chatsMap: chatsMap,
                                  isLoading: isChatLoading,
                                  addNewlyCreatedMessageEvent:
                                    addNewlyCreatedMessageEvent,
                                  markAllMessagesAsRead: markAllMessagesAsRead,
                                  newOrderIds: newOrderIds,
                                } as ChatsContextInterface
                              }
                            >
                              <a
                                href="#main-content"
                                className="focus:bg-light-fg focus:text-light-text focus:ring-shopstr-purple dark:focus:bg-dark-fg dark:focus:text-dark-text dark:focus:ring-shopstr-yellow sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-[60] focus:rounded-md focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:shadow-lg focus:ring-2 focus:outline-none"
                              >
                                Skip to main content
                              </a>
                              {![
                                "/",
                                "/about",
                                "/contact",
                                "/faq",
                                "/terms",
                                "/privacy",
                              ].includes(router.pathname) && (
                                <TopNav
                                  setFocusedPubkey={setFocusedPubkey}
                                  setSelectedSection={setSelectedSection}
                                />
                              )}
                              <div className="flex">
                                <main
                                  id="main-content"
                                  tabIndex={-1}
                                  className="flex-1 focus:outline-none"
                                >
                                  <Component
                                    {...pageProps}
                                    focusedPubkey={focusedPubkey}
                                    setFocusedPubkey={setFocusedPubkey}
                                    selectedSection={selectedSection}
                                    setSelectedSection={setSelectedSection}
                                  />
                                </main>
                              </div>
                            </ChatsContext.Provider>
                          </ShopMapContext.Provider>
                        </ProfileMapContext.Provider>
                      </ReportsContext.Provider>
                    </ReviewsContext.Provider>
                  </AgeGateHost>
                </ProductContext.Provider>
              </FollowsContext.Provider>
            </CashuWalletContext.Provider>
          </BlossomContext.Provider>
        </RelaysContext.Provider>
      </CommunityContext.Provider>
    </>
  );
}

function App(props: AppProps) {
  return (
    <>
      <HeroUIProvider>
        <ToastProvider />
        <NextThemesProvider attribute="class">
          <NostrContextProvider>
            <NWCContextProvider>
              <SignerContextProvider>
                <Shopstr props={props} />
              </SignerContextProvider>
            </NWCContextProvider>
          </NostrContextProvider>
        </NextThemesProvider>
      </HeroUIProvider>
    </>
  );
}

export default App;
