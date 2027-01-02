import { useContext, useEffect, useRef, useState } from "react";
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

const getNavLinkClass = (isActive: boolean) =>
  `dark:hover:text-accent-dark-text bg-transparent hover:text-purple-700 ${
    isActive
      ? "text-shopstr-purple dark:text-shopstr-yellow font-bold"
      : "text-light-text dark:text-dark-text"
  }`;

interface MobileMenuProps {
  isHomeActive: boolean;
  isCommunitiesActive: boolean;
  isMessagesActive: boolean;
  isWalletActive: boolean;
  isMyListingsActive: boolean;
  isCartActive: boolean;
  unreadMsgCount: number;
  cartQuantity: number;
  onHomeClick: () => void;
  onCommunitiesClick: () => void;
  onRouteClick: (path: string) => void;
}

const MobileMenu = ({
  isHomeActive,
  isCommunitiesActive,
  isMessagesActive,
  isWalletActive,
  isMyListingsActive,
  isCartActive,
  unreadMsgCount,
  cartQuantity,
  onHomeClick,
  onCommunitiesClick,
  onRouteClick,
}: MobileMenuProps) => (
  <nav
    id="mobile-nav-menu"
    aria-label="Mobile navigation"
    className="bg-light-fg dark:bg-dark-fg absolute top-full left-0 w-full shadow-lg md:hidden"
  >
    <Button
      className={`w-full ${getNavLinkClass(isHomeActive)}`}
      onClick={onHomeClick}
    >
      Marketplace
    </Button>
    <Button
      className={`w-full ${getNavLinkClass(isCommunitiesActive)}`}
      onClick={onCommunitiesClick}
    >
      Communities
    </Button>
    <Button
      className={`w-full ${getNavLinkClass(isMessagesActive)}`}
      onClick={() => onRouteClick("/orders")}
    >
      Orders
      {unreadMsgCount > 0 && (
        <span className="bg-shopstr-purple dark:bg-shopstr-yellow dark:text-dark-bg ml-1 inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-xs font-bold text-white">
          {unreadMsgCount}
        </span>
      )}
    </Button>
    <Button
      className={`w-full ${getNavLinkClass(isWalletActive)}`}
      onClick={() => onRouteClick("/wallet")}
    >
      Wallet
    </Button>
    <Button
      className={`w-full ${getNavLinkClass(isMyListingsActive)}`}
      onClick={() => onRouteClick("/my-listings")}
    >
      My Listings
    </Button>
    <Button
      className={`w-full ${getNavLinkClass(isCartActive)}`}
      onClick={() => onRouteClick("/cart")}
    >
      Cart
      {cartQuantity > 0 && (
        <span className="bg-shopstr-purple dark:bg-shopstr-yellow dark:text-dark-bg ml-1 inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-xs font-bold text-white">
          {cartQuantity}
        </span>
      )}
    </Button>
  </nav>
);

const TopNav = ({
  setFocusedPubkey,
  setSelectedSection,
}: {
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
  const navRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setIsMobileMenuOpen(false);
  }, [router.asPath]);

  useEffect(() => {
    if (!isMobileMenuOpen) return;

    const handleMouseDown = (event: MouseEvent) => {
      if (navRef.current && !navRef.current.contains(event.target as Node)) {
        setIsMobileMenuOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setIsMobileMenuOpen(false);
      }
    };

    document.addEventListener("mousedown", handleMouseDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleMouseDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isMobileMenuOpen]);

  useEffect(() => {
    const getUnreadMessages = async () => {
      const unreadMsgCount = await countNumberOfUnreadMessagesFromChatsContext(
        chatsContext.chatsMap
      );
      setUnreadMsgCount(unreadMsgCount);
    };
    getUnreadMessages();
  }, [chatsContext]);

  useEffect(() => {
    const npub = router.pathname
      .split("/")
      .find((segment) => segment.includes("npub1"));
    if (
      npub &&
      shopMapContext.shopData.has(npub) &&
      typeof shopMapContext.shopData.get(npub) != "undefined"
    ) {
      const shopProfile: ShopProfile | undefined =
        shopMapContext.shopData.get(npub);
      if (shopProfile) {
        setShopLogoURL(shopProfile.content.ui.picture);
        setShopName(shopProfile.content.name);
      }
    } else if (
      router.pathname.includes("my-listings") &&
      userPubkey &&
      shopMapContext.shopData.has(userPubkey) &&
      typeof shopMapContext.shopData.get(userPubkey) != "undefined"
    ) {
      const shopProfile: ShopProfile | undefined =
        shopMapContext.shopData.get(userPubkey);
      if (shopProfile) {
        setShopLogoURL(shopProfile.content.ui.picture);
        setShopName(shopProfile.content.name);
      }
    } else {
      setShopLogoURL("");
      setShopName("");
    }
  }, [router.pathname, shopMapContext, userPubkey]);

  const handleRoute = (path: string) => {
    setIsMobileMenuOpen(false);
    if (signedIn) {
      router.push(path);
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

  const handleCommunitiesClick = () => {
    router.push("/communities");
    setIsMobileMenuOpen(false);
  };

  return (
    <div
      ref={navRef}
      data-main-nav
      className="bg-light-fg dark:bg-dark-fg fixed top-0 z-50 w-full border-b border-zinc-200 shadow-lg dark:border-zinc-800"
    >
      <div className="flex items-center py-2 pr-4">
        <div className="flex flex-shrink-0 items-center">
          <Button
            onClick={handleHomeClick}
            className={`text-light-text dark:text-dark-text dark:hover:text-accent-dark-text flex items-center bg-transparent duration-200 hover:text-purple-700`}
          >
            <Image
              alt="Shopstr logo"
              height={40}
              radius="sm"
              src={shopLogoURL != "" ? shopLogoURL : "/shopstr-2000x2000.png"}
              width={40}
            />
            <span
              className={`ml-2 text-xl md:hidden lg:flex ${
                isHomeActive ? "font-bold" : ""
              }`}
            >
              {shopName != "" ? shopName : "Shopstr"}
            </span>
          </Button>
        </div>
        <div className="ml-auto flex flex-row items-center md:hidden">
          <Button
            className="bg-transparent"
            aria-label="Toggle navigation menu"
            aria-expanded={isMobileMenuOpen}
            aria-controls="mobile-nav-menu"
            onClick={() => setIsMobileMenuOpen((prev) => !prev)}
          >
            <Bars4Icon
              aria-hidden="true"
              className="text-light-text dark:text-dark-text h-6 w-6"
            />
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
      {isMobileMenuOpen && (
        <MobileMenu
          isHomeActive={isHomeActive}
          isCommunitiesActive={isCommunitiesActive}
          isMessagesActive={isMessagesActive}
          isWalletActive={isWalletActive}
          isMyListingsActive={isMyListingsActive}
          isCartActive={isCartActive}
          unreadMsgCount={unreadMsgCount}
          cartQuantity={cartQuantity}
          onHomeClick={handleHomeClick}
          onCommunitiesClick={handleCommunitiesClick}
          onRouteClick={handleRoute}
        />
      )}
      <SignInModal isOpen={isOpen} onClose={onClose} />
    </div>
  );
};

export default TopNav;
