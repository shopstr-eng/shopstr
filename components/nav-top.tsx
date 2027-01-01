import { useContext, useEffect, useState } from "react";
import useNavigation from "@/components/hooks/use-navigation";
import { Button, Image, useDisclosure } from "@heroui/react";
import { Bars4Icon } from "@heroicons/react/24/outline";
import { countNumberOfUnreadMessagesFromChatsContext } from "@/utils/messages/utils";
import { ChatsContext, ShopMapContext } from "@/utils/context/context";
import { SignerContext } from "@/components/utility-components/nostr-context-provider";
import { useRouter } from "next/router";
import SignInModal from "./sign-in/SignInModal";
import { ProfileWithDropdown } from "./utility-components/profile/profile-dropdown";
import { ShopProfile } from "../utils/types/types";
import { storage, STORAGE_KEYS } from "@/utils/storage";
import { useLocalStorageSubscription } from "@/utils/hooks/useLocalStorageSubscription";
import { nip19 } from "nostr-tools";

const TopNav = ({
  focusedPubkey = "",
  setFocusedPubkey,
  setSelectedSection,
}: {
  focusedPubkey?: string;
  setFocusedPubkey: (value: string) => void;
  setSelectedSection: (value: string) => void;
}) => {
  const {
    isHomeActive,
    isProfileActive,
    isCommunitiesActive,
    isMessagesActive,
    isWalletActive,
    isMyListingsActive,
    isCartActive,
  } = useNavigation();
  const router = useRouter();

  const chatsContext = useContext(ChatsContext);
  const shopMapContext = useContext(ShopMapContext);

  const [unreadMsgCount, setUnreadMsgCount] = useState(0);
  const cartQuantity = useLocalStorageSubscription(
    STORAGE_KEYS.CART,
    () => storage.getJson<unknown[]>(STORAGE_KEYS.CART, []).length,
    0
  );
  const { isOpen, onOpen, onClose } = useDisclosure();
  const { isLoggedIn: signedIn, pubkey: userPubkey } =
    useContext(SignerContext);

  const [shopLogoURL, setShopLogoURL] = useState("");
  const [shopName, setShopName] = useState("");

  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);

  useEffect(() => {
    const getUnreadMessages = async () => {
      const unreadMsgCount = await countNumberOfUnreadMessagesFromChatsContext(
        chatsContext.chatsMap
      );
      setUnreadMsgCount(unreadMsgCount);
    };
    getUnreadMessages();
  }, [chatsContext]);

  const resolveMarketplacePubkeyFromPath = (asPath: string): string => {
    const cleanPath = asPath.split("?")[0]?.split("#")[0] || "";
    const npubSegment = cleanPath
      .split("/")
      .find((segment) => segment.startsWith("npub1"));
    if (!npubSegment) return "";
    try {
      const decoded = nip19.decode(npubSegment);
      return decoded.type === "npub" && typeof decoded.data === "string"
        ? decoded.data
        : "";
    } catch {
      return "";
    }
  };

  useEffect(() => {
    const isMarketplaceRoute = router.pathname.startsWith("/marketplace");
    const shopPubkey = isMarketplaceRoute
      ? focusedPubkey || resolveMarketplacePubkeyFromPath(router.asPath ?? "")
      : router.pathname.includes("my-listings")
        ? userPubkey || ""
        : "";

    const shopProfile: ShopProfile | undefined = shopPubkey
      ? shopMapContext.shopData.get(shopPubkey)
      : undefined;

    if (shopProfile) {
      const rawPicture = shopProfile.content?.ui?.picture;
      const rawName = shopProfile.content?.name;
      setShopLogoURL(typeof rawPicture === "string" ? rawPicture : "");
      setShopName(typeof rawName === "string" ? rawName : "");
    } else {
      setShopLogoURL("");
      setShopName("");
    }
  }, [
    router.pathname,
    router.asPath,
    focusedPubkey,
    shopMapContext.shopData,
    userPubkey,
  ]);

  const handleRoute = (path: string) => {
    if (signedIn) {
      router.push(path);
      setIsMobileMenuOpen(false);
    } else {
      onOpen();
    }
  };

  const handleHomeClick = () => {
    setFocusedPubkey("");
    setSelectedSection("");
    router.push("/marketplace");
    setIsMobileMenuOpen(false);
  };

  const MobileMenu = () => (
    <div className="bg-light-fg dark:bg-dark-fg absolute top-full left-0 w-full shadow-lg">
      <Button
        className="text-light-text dark:text-dark-text dark:hover:text-accent-dark-text w-full bg-transparent hover:text-purple-700"
        onClick={handleHomeClick}
      >
        Marketplace
      </Button>
      <Button
        className="text-light-text dark:text-dark-text dark:hover:text-accent-dark-text w-full bg-transparent hover:text-purple-700"
        onClick={() => {
          router.push("/communities");
          setIsMobileMenuOpen(false);
        }}
      >
        Communities
      </Button>
      <Button
        className="text-light-text dark:text-dark-text dark:hover:text-accent-dark-text w-full bg-transparent hover:text-purple-700"
        onClick={() => handleRoute("/orders")}
      >
        Orders
        {unreadMsgCount > 0 && (
          <span className="bg-shopstr-purple dark:bg-shopstr-yellow dark:text-dark-bg ml-1 inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-xs font-bold text-white">
            {unreadMsgCount}
          </span>
        )}
      </Button>
      <Button
        className="text-light-text dark:text-dark-text dark:hover:text-accent-dark-text w-full bg-transparent hover:text-purple-700"
        onClick={() => handleRoute("/wallet")}
      >
        Wallet
      </Button>
      <Button
        className="text-light-text dark:text-dark-text dark:hover:text-accent-dark-text w-full bg-transparent hover:text-purple-700"
        onClick={() => handleRoute("/my-listings")}
      >
        My Listings
      </Button>
      <Button
        className="text-light-text dark:text-dark-text dark:hover:text-accent-dark-text w-full bg-transparent hover:text-purple-700"
        onClick={() => handleRoute("/cart")}
      >
        Cart
        {cartQuantity > 0 && (
          <span className="bg-shopstr-purple dark:bg-shopstr-yellow dark:text-dark-bg ml-1 inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-xs font-bold text-white">
            {cartQuantity}
          </span>
        )}
      </Button>
    </div>
  );

  return (
    <div
      data-main-nav
      className="bg-light-fg dark:bg-dark-fg fixed top-0 z-50 w-full border-b border-zinc-200 shadow-lg dark:border-zinc-800"
    >
      <div className="flex items-center py-2 pr-4">
        <div className="flex min-w-0 items-center">
          <Button
            onClick={handleHomeClick}
            className={`text-light-text dark:text-dark-text dark:hover:text-accent-dark-text flex max-w-full min-w-0 items-center justify-start bg-transparent duration-200 hover:text-purple-700`}
          >
            <Image
              alt={shopName !== "" ? `${shopName} logo` : "Shopstr logo"}
              className="shrink-0"
              height={40}
              radius="sm"
              src={shopLogoURL != "" ? shopLogoURL : "/shopstr-2000x2000.png"}
              width={40}
            />
            <span
              className={`ml-2 min-w-0 truncate text-xl md:hidden lg:block ${
                isHomeActive ? "font-bold" : ""
              }`}
            >
              {shopName != "" ? shopName : "Shopstr"}
            </span>
          </Button>
        </div>
        <div className="ml-auto flex shrink-0 flex-row items-center md:hidden">
          <Button
            className="bg-transparent"
            onClick={() => setIsMobileMenuOpen(!isMobileMenuOpen)}
          >
            <Bars4Icon className="text-light-text dark:text-dark-text h-6 w-6" />
          </Button>
          {signedIn ? (
            <ProfileWithDropdown
              pubkey={userPubkey!}
              baseClassname="flex-shrink-0 dark:hover:shopstr-yellow-light rounded-3xl hover:scale-105 hover:bg-light-bg hover:shadow-lg dark:hover:bg-dark-bg"
              dropDownKeys={[
                "shop_profile",
                "user_profile",
                "settings",
                "logout",
              ]}
              nameClassname="hidden"
            />
          ) : (
            <Button
              onClick={onOpen}
              className="text-light-text dark:text-dark-text dark:hover:text-accent-dark-text bg-transparent hover:text-purple-700"
            >
              Sign In
            </Button>
          )}
        </div>
        <div className="text-light-text dark:text-dark-text hidden flex-1 items-center justify-evenly md:flex">
          <Button
            className={`dark:hover:text-accent-dark-text bg-transparent hover:text-purple-700 ${
              isHomeActive
                ? "text-shopstr-purple dark:text-shopstr-yellow font-bold"
                : "text-light-text dark:text-dark-text"
            }`}
            onClick={handleHomeClick}
          >
            Marketplace
          </Button>
          <Button
            className={`dark:hover:text-accent-dark-text bg-transparent hover:text-purple-700 ${
              isCommunitiesActive
                ? "text-shopstr-purple dark:text-shopstr-yellow font-bold"
                : "text-light-text dark:text-dark-text"
            }`}
            onClick={() => router.push("/communities")}
          >
            Communities
          </Button>
          <Button
            className={`dark:hover:text-accent-dark-text bg-transparent hover:text-purple-700 ${
              isMessagesActive
                ? "text-shopstr-purple dark:text-shopstr-yellow font-bold"
                : "text-light-text dark:text-dark-text"
            }`}
            onClick={() => handleRoute("/orders")}
          >
            Orders
            {unreadMsgCount > 0 && (
              <span className="bg-shopstr-purple dark:bg-shopstr-yellow dark:text-dark-bg ml-1 inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-xs font-bold text-white">
                {unreadMsgCount}
              </span>
            )}
          </Button>
          <Button
            className={`dark:hover:text-accent-dark-text bg-transparent hover:text-purple-700 ${
              isWalletActive
                ? "text-shopstr-purple dark:text-shopstr-yellow font-bold"
                : "text-light-text dark:text-dark-text"
            }`}
            onClick={() => handleRoute("/wallet")}
          >
            Wallet
          </Button>
          <Button
            className={`dark:hover:text-accent-dark-text bg-transparent hover:text-purple-700 ${
              isMyListingsActive
                ? "text-shopstr-purple dark:text-shopstr-yellow font-bold"
                : "text-light-text dark:text-dark-text"
            }`}
            onClick={() => handleRoute("/my-listings")}
          >
            My Listings
          </Button>
          <Button
            className={`dark:hover:text-accent-dark-text bg-transparent hover:text-purple-700 ${
              isCartActive
                ? "text-shopstr-purple dark:text-shopstr-yellow font-bold"
                : "text-light-text dark:text-dark-text"
            }`}
            onClick={() => handleRoute("/cart")}
          >
            Cart
            {cartQuantity > 0 && (
              <span className="bg-shopstr-purple dark:bg-shopstr-yellow dark:text-dark-bg ml-1 inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-xs font-bold text-white">
                {cartQuantity}
              </span>
            )}
          </Button>
        </div>
        <div className="hidden flex-shrink-0 items-center md:flex">
          {signedIn ? (
            <ProfileWithDropdown
              pubkey={userPubkey!}
              baseClassname="justify-start dark:hover:shopstr-yellow-light pl-2 rounded-3xl py-2 hover:scale-105 hover:bg-light-bg hover:shadow-lg dark:hover:bg-dark-bg"
              dropDownKeys={[
                "shop_profile",
                "user_profile",
                "settings",
                "logout",
              ]}
              nameClassname="lg:block"
            />
          ) : (
            <Button
              onClick={onOpen}
              className={`dark:hover:text-accent-dark-text bg-transparent duration-200 hover:text-purple-700 ${
                isProfileActive
                  ? "text-shopstr-purple dark:text-shopstr-yellow font-bold"
                  : "text-light-text dark:text-dark-text"
              }`}
            >
              Sign In
            </Button>
          )}
        </div>
      </div>
      {isMobileMenuOpen && <MobileMenu />}
      <SignInModal isOpen={isOpen} onClose={onClose} />
    </div>
  );
};

export default TopNav;
