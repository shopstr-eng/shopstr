"use client";
import { useContext, useEffect, useState } from "react";

import { nip19 } from "nostr-tools";

import {
  CheckIcon,
  ClipboardIcon,
  ShareIcon,
} from "@heroicons/react/24/outline";
import useNavigation from "@/components/hooks/use-navigation";
import { useFollowToggle } from "@/components/hooks/use-follow-toggle";
import { useStorefrontShare } from "@/components/hooks/use-storefront-share";

import { ShopMapContext } from "@/utils/context/context";
import { Button, useDisclosure } from "@heroui/react";
import { SHOPSTRBUTTONCLASSNAMES } from "@/utils/STATIC-VARIABLES";
import { useRouter } from "next/router";
import SignInModal from "../sign-in/SignInModal";
import { SignerContext } from "@/components/utility-components/nostr-context-provider";

const SideShopNav = ({
  focusedPubkey,
  categories,
  setSelectedCategories,
  isEditingShop,
}: {
  focusedPubkey: string;
  categories?: string[];
  setSelectedCategories: (value: Set<string>) => void;
  isEditingShop?: boolean;
}) => {
  const { isMessagesActive } = useNavigation();
  const router = useRouter();

  const { isOpen, onOpen, onClose } = useDisclosure();

  const shopMapContext = useContext(ShopMapContext);

  const shopAbout =
    shopMapContext.shopData.get(focusedPubkey)?.content.about ?? "";

  const [talliedCategories, setTalliedCategories] = useState<
    Record<string, number>
  >({});

  const { pubkey: userPubkey, isLoggedIn } = useContext(SignerContext);
  const {
    isFollowing: isFollowingFocusedPubkey,
    isLoading: isFollowActionLoading,
    toggle: handleFollowToggle,
  } = useFollowToggle(focusedPubkey, { onRequireSignIn: onOpen });
  const {
    sellerNpub,
    copiedShareUrl,
    copiedNpub,
    handleShareStorefront,
    handleCopyNpub,
  } = useStorefrontShare(focusedPubkey);

  useEffect(() => {
    if (categories) {
      setTalliedCategories(tallyCategories(categories));
    }
  }, [categories]);

  const handleSendMessage = (pubkeyToOpenChatWith: string) => {
    if (isLoggedIn) {
      router.push({
        pathname: "/orders",
        query: { pk: nip19.npubEncode(pubkeyToOpenChatWith), isInquiry: true },
      });
    } else {
      onOpen();
    }
  };

  const tallyCategories = (categories: string[]): Record<string, number> => {
    const excludedCategories = ["shopstr"];
    return categories
      .filter((category) => !excludedCategories.includes(category))
      .reduce(
        (acc, category) => {
          acc[category] = (acc[category] || 0) + 1;
          return acc;
        },
        {} as Record<string, number>
      );
  };

  const handleCreateNewListing = () => {
    if (userPubkey) {
      router.push("?addNewListing");
    } else {
      onOpen();
    }
  };

  return (
    <>
      <div className="bg-light-bg dark:bg-dark-bg hidden w-[120px] flex-col items-center px-6 py-8 sm:flex md:w-[250px] md:items-start">
        {!isEditingShop ? (
          <>
            <Button
              onClick={() => setSelectedCategories(new Set<string>([]))}
              className="text-light-text dark:text-dark-text dark:hover:text-accent-dark-text flex w-full flex-row justify-start bg-transparent py-8 duration-200 hover:text-purple-700"
            >
              <span className="hidden pt-2 text-2xl md:flex">All listings</span>
            </Button>
            {Object.keys(talliedCategories).length > 0 && (
              <>
                {Object.entries(talliedCategories).map(([category, count]) => (
                  <Button
                    key={category}
                    onClick={() =>
                      setSelectedCategories(new Set<string>([category]))
                    }
                    className="text-light-text dark:text-dark-text dark:hover:text-accent-dark-text flex w-full flex-row justify-start bg-transparent py-2 duration-200 hover:text-purple-700"
                  >
                    <span className="text-xl">{`- ${category} (${count})`}</span>
                  </Button>
                ))}
              </>
            )}
            <Button
              onClick={() => handleSendMessage(focusedPubkey)}
              className={`${SHOPSTRBUTTONCLASSNAMES} flex flex-row items-center py-7 ${
                isMessagesActive
                  ? "text-shopstr-purple-light dark:text-shopstr-yellow-light"
                  : ""
              }`}
            >
              <span
                className={`hidden text-2xl md:flex ${
                  isMessagesActive ? "font-bold" : ""
                }`}
              >
                Message seller
              </span>
            </Button>
            {focusedPubkey !== userPubkey && (
              <Button
                onPress={handleFollowToggle}
                isLoading={isFollowActionLoading}
                isDisabled={isFollowActionLoading}
                className={`${SHOPSTRBUTTONCLASSNAMES} flex flex-row items-center py-7`}
              >
                <span className="hidden text-2xl md:flex">
                  {isFollowActionLoading
                    ? "Please sign..."
                    : isFollowingFocusedPubkey
                      ? "Unfollow"
                      : "+ Follow"}
                </span>
              </Button>
            )}
          </>
        ) : (
          <>
            {categories && categories?.length > 0 && (
              <>
                <Button
                  onClick={() => setSelectedCategories(new Set<string>([]))}
                  className="text-light-text dark:text-dark-text dark:hover:text-accent-dark-text flex w-full flex-row justify-start bg-transparent py-8 duration-200 hover:text-purple-700"
                >
                  <span className="hidden pt-2 text-2xl md:flex">
                    All listings
                  </span>
                </Button>
                {Object.keys(talliedCategories).length > 0 && (
                  <>
                    {Object.entries(talliedCategories).map(
                      ([category, count]) => (
                        <Button
                          key={category}
                          onClick={() =>
                            setSelectedCategories(new Set<string>([category]))
                          }
                          className="text-light-text dark:text-dark-text dark:hover:text-accent-dark-text flex w-full flex-row justify-start bg-transparent py-2 duration-200 hover:text-purple-700"
                        >
                          <span className="text-xl">{`- ${category} (${count})`}</span>
                        </Button>
                      )
                    )}
                  </>
                )}
              </>
            )}
            <Button
              className={`${SHOPSTRBUTTONCLASSNAMES} w-full`}
              onClick={() => handleCreateNewListing()}
            >
              Add Listing
            </Button>
            <Button
              className={`${SHOPSTRBUTTONCLASSNAMES} mt-2 w-full`}
              onClick={() => router.push("/settings/shop-profile")}
            >
              Edit Shop
            </Button>
          </>
        )}
        <div className="mt-2 flex w-full flex-col gap-2">
          <Button
            aria-label="Share storefront"
            variant="flat"
            className="text-light-text dark:text-dark-text flex w-full flex-row items-center justify-center gap-2"
            startContent={
              copiedShareUrl ? (
                <CheckIcon className="h-5 w-5 shrink-0 text-green-500" />
              ) : (
                <ShareIcon className="h-5 w-5 shrink-0" />
              )
            }
            onPress={handleShareStorefront}
          >
            <span className="hidden md:inline">
              {copiedShareUrl ? "Copied!" : "Share"}
            </span>
          </Button>
          {sellerNpub && (
            <Button
              aria-label="Copy seller npub"
              variant="flat"
              className="text-light-text dark:text-dark-text flex w-full flex-row items-center justify-center gap-2"
              startContent={
                copiedNpub ? (
                  <CheckIcon className="h-5 w-5 shrink-0 text-green-500" />
                ) : (
                  <ClipboardIcon className="h-5 w-5 shrink-0" />
                )
              }
              onPress={handleCopyNpub}
            >
              <span className="hidden md:inline">
                {copiedNpub ? "Copied npub!" : "Copy npub"}
              </span>
            </Button>
          )}
        </div>
        {shopAbout && (
          <div className="text-light-text dark:text-dark-text flex w-full flex-col justify-start bg-transparent py-8">
            <h2 className="pb-2 text-2xl font-bold">About</h2>
            <p className="text-base">{shopAbout}</p>
          </div>
        )}
      </div>
      <SignInModal isOpen={isOpen} onClose={onClose} />
    </>
  );
};

export default SideShopNav;
