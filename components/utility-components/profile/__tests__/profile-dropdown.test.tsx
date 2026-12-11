import {
  render,
  screen,
  fireEvent,
  act,
  waitFor,
} from "@testing-library/react";
import "@testing-library/jest-dom";
import { ProfileWithDropdown } from "../profile-dropdown";
import {
  FollowsContext,
  ProfileMapContext,
  RelaysContext,
  ShopMapContext,
} from "@/utils/context/context";
import {
  NostrContext,
  SignerContext,
} from "@/components/utility-components/nostr-context-provider";
import { LogOut } from "@/utils/nostr/nostr-helper-functions";
import { nip19 } from "nostr-tools";
import React from "react";
import type { NostrManager } from "@/utils/nostr/nostr-manager";

const mockFetch = jest.fn();
global.fetch = mockFetch as unknown as typeof fetch;
const mockFetchProfile = jest.fn();
const mockHydrateProfileBadges = jest.fn();

jest.mock("@/utils/nostr/fetch-service", () => ({
  NIP58_BADGE_HYDRATION_RETRY_MS: 5_000,
  fetchProfile: (...args: unknown[]) => mockFetchProfile(...args),
  hydrateNip58ProfileBadges: (...args: unknown[]) =>
    mockHydrateProfileBadges(...args),
  clearNip58ProfileBadgeHydrationCache: jest.fn(),
}));

const mockRouterPush = jest.fn();
jest.mock("next/router", () => ({
  useRouter: () => ({
    push: mockRouterPush,
  }),
}));

jest.mock("@/utils/nostr/nostr-helper-functions", () => ({
  ...jest.requireActual("@/utils/nostr/nostr-helper-functions"),
  LogOut: jest.fn(),
}));

const mockOpenReportFlow = jest.fn();
jest.mock("../../use-report-event-flow", () => ({
  __esModule: true,
  default: () => ({
    openReportFlow: mockOpenReportFlow,
    reportFlowUi: null,
  }),
}));

const mockOnOpen = jest.fn();
jest.mock("@heroui/react", () => {
  const originalModule = jest.requireActual("@heroui/react");
  const React = jest.requireActual("react");
  const DropdownContext = React.createContext({
    isOpen: false,
    onOpenChange: (_isOpen: boolean) => {},
  });

  return {
    ...originalModule,
    useDisclosure: () => ({
      isOpen: false,
      onOpen: mockOnOpen,
      onClose: jest.fn(),
    }),
    addToast: jest.fn(),
    Spinner: () => <span data-testid="spinner" />,
    Dropdown: ({
      children,
      isOpen,
      onOpenChange,
    }: {
      children: React.ReactNode;
      isOpen?: boolean;
      onOpenChange?: (isOpen: boolean) => void;
    }) => (
      <DropdownContext.Provider
        value={{
          isOpen: Boolean(isOpen),
          onOpenChange: onOpenChange || (() => {}),
        }}
      >
        <div>{children}</div>
      </DropdownContext.Provider>
    ),
    DropdownTrigger: ({ children }: { children: React.ReactNode }) => {
      const { isOpen, onOpenChange } = React.useContext(DropdownContext);

      return (
        <button
          type="button"
          data-testid="dropdown-trigger"
          aria-expanded={isOpen}
          onClick={() => onOpenChange(!isOpen)}
        >
          {children}
        </button>
      );
    },
    DropdownMenu: ({
      items,
      children,
    }: {
      items: unknown[];
      children: (item: unknown) => React.ReactNode;
    }) => {
      const { isOpen } = React.useContext(DropdownContext);

      if (!isOpen) {
        return null;
      }

      return <div role="menu">{items.map((item) => children(item))}</div>;
    },
    DropdownItem: ({
      children,
      onPress,
      startContent,
    }: {
      children: React.ReactNode;
      onPress?: () => void;
      startContent?: React.ReactNode;
    }) => (
      <button role="menuitem" onClick={() => onPress?.()}>
        {startContent}
        {children}
      </button>
    ),
    User: jest.fn(({ name }) => <span>{name}</span>),
  };
});

jest.mock("@heroicons/react/24/outline", () => ({
  BuildingStorefrontIcon: () => <div data-testid="icon-store" />,
  ChatBubbleBottomCenterIcon: () => <div data-testid="icon-chat" />,
  UserIcon: () => <div data-testid="icon-user" />,
  Cog6ToothIcon: () => <div data-testid="icon-settings" />,
  GlobeAltIcon: () => <div data-testid="icon-globe" />,
  ArrowRightStartOnRectangleIcon: () => <div data-testid="icon-logout" />,
  ClipboardIcon: () => <div data-testid="icon-clipboard" />,
  CheckIcon: () => <div data-testid="icon-check" />,
  ExclamationTriangleIcon: () => <div data-testid="icon-report" />,
  UserMinusIcon: () => <div data-testid="icon-user-minus" />,
  UserPlusIcon: () => <div data-testid="icon-user-plus" />,
  CheckCircleIcon: () => <div data-testid="icon-success" />,
}));

Object.defineProperty(navigator, "clipboard", {
  value: {
    writeText: jest.fn(),
  },
  writable: true,
});

const renderWithProviders = (
  ui: React.ReactElement,
  options: {
    profileData?: Map<string, unknown>;
    isLoggedIn?: boolean;
    directFollowList?: string[];
    addFollow?: jest.Mock;
    removeFollow?: jest.Mock;
    nostr?: Partial<Pick<NostrManager, "fetch">>;
    relayList?: string[];
    isProfileLoading?: boolean;
  } = {}
) => {
  const {
    profileData = new Map(),
    isLoggedIn = false,
    directFollowList = [],
    addFollow = jest.fn().mockResolvedValue({
      ok: true,
      event: {},
      alreadyApplied: false,
    }),
    removeFollow = jest.fn().mockResolvedValue({
      ok: true,
      event: {},
      alreadyApplied: false,
    }),
    nostr = {},
    relayList = [],
    isProfileLoading = false,
  } = options;
  const Providers = ({ children }: { children: React.ReactNode }) => {
    const [profileDataState, setProfileDataState] = React.useState(profileData);

    return (
      <NostrContext.Provider value={{ nostr: nostr as NostrManager }}>
        <RelaysContext.Provider
          value={{
            relayList,
            readRelayList: [],
            writeRelayList: [],
            isLoading: false,
          }}
        >
          <ProfileMapContext.Provider
            value={{
              profileData: profileDataState,
              isLoading: isProfileLoading,
              updateProfileData: (incomingProfile) => {
                setProfileDataState((currentProfileData) => {
                  const nextProfileData = new Map(currentProfileData);
                  nextProfileData.set(incomingProfile.pubkey, incomingProfile);
                  return nextProfileData;
                });
              },
            }}
          >
            <SignerContext.Provider value={{ isLoggedIn }}>
              <FollowsContext.Provider
                value={{
                  directFollowList,
                  followList: directFollowList,
                  firstDegreeFollowsLength: directFollowList.length,
                  isLoading: false,
                  addFollow,
                  removeFollow,
                }}
              >
                {children}
              </FollowsContext.Provider>
            </SignerContext.Provider>
          </ProfileMapContext.Provider>
        </RelaysContext.Provider>
      </NostrContext.Provider>
    );
  };

  return render(ui, { wrapper: Providers });
};

const openDropdownMenu = () => {
  fireEvent.click(screen.getByTestId("dropdown-trigger"));
};

describe("ProfileWithDropdown", () => {
  const pubkey =
    "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2";
  const npub = nip19.npubEncode(pubkey);
  let consoleWarnSpy: jest.SpyInstance;

  beforeAll(() => {
    consoleWarnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterAll(() => {
    consoleWarnSpy.mockRestore();
  });

  beforeEach(() => {
    mockRouterPush.mockClear();
    mockOnOpen.mockClear();
    mockOpenReportFlow.mockClear();
    mockFetchProfile.mockReset().mockResolvedValue({ profileMap: new Map() });
    mockHydrateProfileBadges.mockReset().mockResolvedValue({ retryAt: null });
    (LogOut as jest.Mock).mockClear();
    (navigator.clipboard.writeText as jest.Mock).mockClear();
    mockFetch.mockResolvedValue({
      ok: true,
      text: jest
        .fn()
        .mockResolvedValue(JSON.stringify({ profile: { content: null } })),
      json: jest.fn().mockResolvedValue({ profile: { content: null } }),
    });
  });

  afterEach(() => {
    try {
      jest.runOnlyPendingTimers();
    } catch {}
    jest.useRealTimers();
  });

  it("renders with fallback data and correct dropdown items", () => {
    renderWithProviders(
      <ProfileWithDropdown pubkey={pubkey} dropDownKeys={["shop", "logout"]} />,
      {}
    );

    expect(screen.getByText(npub.slice(0, 15) + "...")).toBeInTheDocument();

    openDropdownMenu();

    expect(screen.getByText("Visit Seller")).toBeInTheDocument();
    expect(screen.getByText("Log Out")).toBeInTheDocument();
    expect(screen.queryByText("Send Inquiry")).not.toBeInTheDocument();
  });

  it("renders with profile data from context", () => {
    const profile = {
      content: { name: "testuser", picture: "http://pic.com/img.png" },
    };
    const profileMap = new Map();
    profileMap.set(pubkey, profile);

    renderWithProviders(
      <ProfileWithDropdown pubkey={pubkey} dropDownKeys={[]} />,
      { profileData: profileMap }
    );

    expect(screen.getByText("testuser")).toBeInTheDocument();
  });

  it("renders NIP-58 profile badge thumbnails from context", () => {
    const profile = {
      content: { name: "testuser", picture: "http://pic.com/img.png" },
      badges: [
        {
          definitionAddress:
            "30009:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb:bravery",
          awardEventId:
            "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
          issuerPubkey:
            "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          badgeDefinitionDTag: "bravery",
          name: "Medal of Bravery",
          description: "Awarded for demonstrating bravery",
          image: "https://nostr.academy/awards/bravery.png",
          thumbnail: "https://nostr.academy/awards/bravery_32.png",
        },
      ],
    };
    const profileMap = new Map();
    profileMap.set(pubkey, profile);

    renderWithProviders(
      <ProfileWithDropdown pubkey={pubkey} dropDownKeys={[]} />,
      { profileData: profileMap }
    );

    expect(screen.getByText("testuser")).toBeInTheDocument();
    expect(screen.getByAltText("Medal of Bravery badge")).toHaveAttribute(
      "src",
      "https://nostr.academy/awards/bravery_32.png"
    );
    expect(
      screen.getByTitle("Medal of Bravery: Awarded for demonstrating bravery")
    ).toBeInTheDocument();
  });

  it("does not render unsafe NIP-58 profile badge image URLs", () => {
    const profile = {
      content: { name: "testuser", picture: "http://pic.com/img.png" },
      badges: [
        {
          definitionAddress:
            "30009:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb:unsafe",
          awardEventId:
            "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
          issuerPubkey:
            "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          badgeDefinitionDTag: "unsafe",
          name: "Unsafe Badge",
          image: "javascript:alert(1)",
        },
      ],
    };
    const profileMap = new Map();
    profileMap.set(pubkey, profile);

    renderWithProviders(
      <ProfileWithDropdown pubkey={pubkey} dropDownKeys={[]} />,
      { profileData: profileMap }
    );

    expect(screen.getByText("testuser")).toBeInTheDocument();
    expect(screen.queryByAltText("Unsafe Badge badge")).not.toBeInTheDocument();
  });

  it("hydrates missing profile data from relays so marketplace rows can show badges", async () => {
    const sellerPubkey =
      "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const sellerProfile = {
      pubkey: sellerPubkey,
      created_at: 100,
      content: { name: "seller", picture: "http://pic.com/seller.png" },
      nip05Verified: false,
      badges: [
        {
          definitionAddress:
            "30009:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc:bravery",
          awardEventId:
            "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
          issuerPubkey:
            "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
          badgeDefinitionDTag: "bravery",
          name: "Medal of Bravery",
          thumbnail: "https://nostr.academy/awards/bravery_32.png",
        },
      ],
    };
    const nostr = { fetch: jest.fn() };
    const profileMap = new Map<string, unknown>();

    mockFetchProfile.mockImplementation(
      async (_nostr, _relays, _pubkeys, editProfileContext) => {
        const fetchedProfileMap = new Map([[sellerPubkey, sellerProfile]]);
        editProfileContext(fetchedProfileMap, false);
        return { profileMap: fetchedProfileMap };
      }
    );

    renderWithProviders(
      <ProfileWithDropdown
        pubkey={sellerPubkey}
        dropDownKeys={[]}
        hydrateMissingProfileFromRelays
      />,
      {
        profileData: profileMap,
        nostr,
        relayList: ["wss://relay.example"],
      }
    );

    await waitFor(() => {
      expect(mockFetchProfile).toHaveBeenCalledWith(
        nostr,
        ["wss://relay.example"],
        [sellerPubkey],
        expect.any(Function),
        profileMap
      );
    });
    await waitFor(() => {
      expect(screen.getByAltText("Medal of Bravery badge")).toHaveAttribute(
        "src",
        "https://nostr.academy/awards/bravery_32.png"
      );
    });
  });

  it("hydrates opted-in profile rows while global profile loading is still running", async () => {
    const sellerPubkey =
      "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd";
    const sellerProfile = {
      pubkey: sellerPubkey,
      created_at: 100,
      content: { name: "seller", picture: "http://pic.com/seller.png" },
      nip05Verified: false,
      badges: [],
    };
    const nostr = { fetch: jest.fn() };
    const profileMap = new Map<string, unknown>();

    mockFetchProfile.mockImplementation(
      async (_nostr, _relays, _pubkeys, editProfileContext) => {
        const fetchedProfileMap = new Map([[sellerPubkey, sellerProfile]]);
        editProfileContext(fetchedProfileMap, false);
        return { profileMap: fetchedProfileMap };
      }
    );

    renderWithProviders(
      <ProfileWithDropdown
        pubkey={sellerPubkey}
        dropDownKeys={[]}
        hydrateMissingProfileFromRelays
      />,
      {
        profileData: profileMap,
        isProfileLoading: true,
        nostr,
        relayList: ["wss://relay.example"],
      }
    );

    await waitFor(() => {
      expect(mockFetchProfile).toHaveBeenCalledWith(
        nostr,
        ["wss://relay.example"],
        [sellerPubkey],
        expect.any(Function),
        profileMap
      );
    });
  });

  it("hydrates missing badges directly when profile metadata already exists", async () => {
    const sellerPubkey =
      "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
    const nostr = { fetch: jest.fn() };
    const profileMap = new Map([
      [
        sellerPubkey,
        {
          pubkey: sellerPubkey,
          created_at: 100,
          content: { name: "seller" },
        },
      ],
    ]);
    localStorage.setItem("relays", JSON.stringify(["wss://stored.relay"]));
    localStorage.setItem(
      "readRelays",
      JSON.stringify(["wss://stored-read.relay"])
    );

    renderWithProviders(
      <ProfileWithDropdown pubkey={sellerPubkey} dropDownKeys={[]} />,
      {
        profileData: profileMap,
        nostr,
      }
    );

    await waitFor(() => {
      expect(mockHydrateProfileBadges).toHaveBeenCalledWith(
        nostr,
        ["wss://stored.relay", "wss://stored-read.relay"],
        [sellerPubkey],
        expect.any(Function),
        profileMap
      );
    });
    expect(mockFetchProfile).not.toHaveBeenCalled();
    localStorage.removeItem("relays");
    localStorage.removeItem("readRelays");
  });

  it("retries badge hydration immediately when the relay set changes", async () => {
    const sellerPubkey =
      "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff";
    const nostr = { fetch: jest.fn() };
    const profileMap = new Map([
      [
        sellerPubkey,
        {
          pubkey: sellerPubkey,
          created_at: 100,
          content: { name: "seller" },
        },
      ],
    ]);
    mockHydrateProfileBadges
      .mockRejectedValueOnce(new Error("relay unavailable"))
      .mockResolvedValueOnce(undefined);
    const consoleErrorSpy = jest
      .spyOn(console, "error")
      .mockImplementation(() => {});

    const firstRender = renderWithProviders(
      <ProfileWithDropdown pubkey={sellerPubkey} dropDownKeys={[]} />,
      {
        profileData: profileMap,
        nostr,
        relayList: ["wss://first.relay"],
      }
    );
    await waitFor(() => {
      expect(mockHydrateProfileBadges).toHaveBeenCalledTimes(1);
    });
    firstRender.unmount();

    renderWithProviders(
      <ProfileWithDropdown pubkey={sellerPubkey} dropDownKeys={[]} />,
      {
        profileData: profileMap,
        nostr,
        relayList: ["wss://second.relay"],
      }
    );

    await waitFor(() => {
      expect(mockHydrateProfileBadges).toHaveBeenCalledTimes(2);
    });
    consoleErrorSpy.mockRestore();
  });

  it("retries incomplete badge hydration after the bounded backoff", async () => {
    jest.useFakeTimers();
    mockHydrateProfileBadges.mockResolvedValue({
      retryAt: Date.now() + 5_000,
    });
    const sellerPubkey =
      "abababababababababababababababababababababababababababababababab";
    const nostr = { fetch: jest.fn() };
    const profileMap = new Map([
      [
        sellerPubkey,
        {
          pubkey: sellerPubkey,
          created_at: 100,
          content: { name: "seller" },
        },
      ],
    ]);

    const rendered = renderWithProviders(
      <ProfileWithDropdown pubkey={sellerPubkey} dropDownKeys={[]} />,
      {
        profileData: profileMap,
        nostr,
        relayList: ["wss://relay.example"],
      }
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(mockHydrateProfileBadges).toHaveBeenCalledTimes(1);

    await act(async () => {
      jest.advanceTimersByTime(5_000);
      await Promise.resolve();
    });
    expect(mockHydrateProfileBadges).toHaveBeenCalledTimes(2);
    rendered.unmount();
  });

  it("does not retry when badge hydration is conclusive or absent", async () => {
    jest.useFakeTimers();
    const sellerPubkey =
      "acacacacacacacacacacacacacacacacacacacacacacacacacacacacacacacac";
    const nostr = { fetch: jest.fn() };
    const profileMap = new Map([
      [
        sellerPubkey,
        {
          pubkey: sellerPubkey,
          created_at: 100,
          content: { name: "seller without badges" },
        },
      ],
    ]);

    const rendered = renderWithProviders(
      <ProfileWithDropdown pubkey={sellerPubkey} dropDownKeys={[]} />,
      {
        profileData: profileMap,
        nostr,
        relayList: ["wss://relay.example"],
      }
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(mockHydrateProfileBadges).toHaveBeenCalledTimes(1);

    await act(async () => {
      jest.advanceTimersByTime(20_000);
      await Promise.resolve();
    });
    expect(mockHydrateProfileBadges).toHaveBeenCalledTimes(1);
    rendered.unmount();
  });

  it("merges hydrated badges without reverting newer profile metadata", async () => {
    const sellerPubkey =
      "cdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd";
    const nostr = { fetch: jest.fn() };
    const initialProfile = {
      pubkey: sellerPubkey,
      created_at: 100,
      content: { name: "Old seller" },
    };
    const profileMap = new Map([[sellerPubkey, initialProfile]]);
    let applyStaleHydration = () => {};
    mockHydrateProfileBadges.mockImplementation(
      async (_nostr, _relays, _pubkeys, editProfileContext) => {
        applyStaleHydration = () => {
          editProfileContext(
            new Map([
              [
                sellerPubkey,
                {
                  ...initialProfile,
                  badges: [
                    {
                      name: "Race-safe badge",
                      thumbnail: "https://example.com/badge.png",
                    },
                  ],
                },
              ],
            ]),
            false
          );
        };
      }
    );
    const AdvanceProfile = () => {
      const context = React.useContext(ProfileMapContext);
      return (
        <button
          type="button"
          onClick={() =>
            context.updateProfileData({
              ...initialProfile,
              created_at: 200,
              content: { name: "New seller" },
            })
          }
        >
          advance profile
        </button>
      );
    };

    renderWithProviders(
      <>
        <ProfileWithDropdown pubkey={sellerPubkey} dropDownKeys={[]} />
        <AdvanceProfile />
      </>,
      {
        profileData: profileMap,
        nostr,
        relayList: ["wss://relay.example"],
      }
    );
    await waitFor(() => {
      expect(mockHydrateProfileBadges).toHaveBeenCalledTimes(1);
    });
    fireEvent.click(screen.getByText("advance profile"));
    expect(screen.getByText("New seller")).toBeInTheDocument();

    act(() => applyStaleHydration());

    expect(screen.getByText("New seller")).toBeInTheDocument();
    expect(screen.getByAltText("Race-safe badge badge")).toBeInTheDocument();
  });

  it("does not hydrate missing profile data from relays by default", async () => {
    const sellerPubkey =
      "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const nostr = { fetch: jest.fn() };

    renderWithProviders(
      <ProfileWithDropdown pubkey={sellerPubkey} dropDownKeys={[]} />,
      {
        profileData: new Map(),
        nostr,
        relayList: ["wss://relay.example"],
      }
    );

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(mockFetchProfile).not.toHaveBeenCalled();
  });

  it('handles "Visit Seller" click', () => {
    jest.useFakeTimers();
    renderWithProviders(
      <ProfileWithDropdown pubkey={pubkey} dropDownKeys={["shop"]} />,
      {}
    );

    openDropdownMenu();

    fireEvent.click(screen.getByText("Visit Seller"));
    act(() => {
      jest.runOnlyPendingTimers();
    });
    expect(mockRouterPush).toHaveBeenCalledWith(`/marketplace/${npub}`);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it.each([
    {
      name: "the seller's storefront when they have a shop slug",
      shopData: new Map([
        [pubkey, { content: { storefront: { shopSlug: "coffee-house" } } }],
      ]),
      expectedRoute: "/shop/coffee-house",
    },
    {
      name: "the seller's marketplace page when they have no shop slug",
      shopData: new Map(),
      expectedRoute: `/marketplace/${npub}`,
    },
  ])('"Visit Storefront" opens $name', ({ shopData, expectedRoute }) => {
    jest.useFakeTimers();
    renderWithProviders(
      <ShopMapContext.Provider
        value={{
          shopData: shopData as Map<string, any>,
          isLoading: false,
          updateShopData: jest.fn(),
        }}
      >
        <ProfileWithDropdown pubkey={pubkey} dropDownKeys={["storefront"]} />
      </ShopMapContext.Provider>,
      {}
    );

    openDropdownMenu();

    fireEvent.click(screen.getByText("Visit Storefront"));
    act(() => {
      jest.runOnlyPendingTimers();
    });
    expect(mockRouterPush).toHaveBeenCalledWith(expectedRoute);
  });

  it('handles "Shop Profile" click', () => {
    jest.useFakeTimers();
    renderWithProviders(
      <ProfileWithDropdown pubkey={pubkey} dropDownKeys={["shop_profile"]} />,
      {}
    );

    openDropdownMenu();

    fireEvent.click(screen.getByText("Shop Profile"));
    act(() => {
      jest.runOnlyPendingTimers();
    });
    expect(mockRouterPush).toHaveBeenCalledWith("/settings/shop-profile");
  });

  it('handles "Send Inquiry" click when logged in', () => {
    jest.useFakeTimers();
    renderWithProviders(
      <ProfileWithDropdown pubkey={pubkey} dropDownKeys={["inquiry"]} />,
      { isLoggedIn: true }
    );

    openDropdownMenu();

    fireEvent.click(screen.getByText("Send Inquiry"));
    act(() => {
      jest.runOnlyPendingTimers();
    });
    expect(mockRouterPush).toHaveBeenCalledWith({
      pathname: "/orders",
      query: { pk: npub, isInquiry: true },
    });
    expect(mockOnOpen).not.toHaveBeenCalled();
  });

  it('handles "Send Inquiry" click when logged out', () => {
    jest.useFakeTimers();
    renderWithProviders(
      <ProfileWithDropdown pubkey={pubkey} dropDownKeys={["inquiry"]} />,
      { isLoggedIn: false }
    );

    openDropdownMenu();

    fireEvent.click(screen.getByText("Send Inquiry"));
    act(() => {
      jest.runOnlyPendingTimers();
    });
    expect(mockOnOpen).toHaveBeenCalled();
    expect(mockRouterPush).not.toHaveBeenCalled();
  });

  it('handles "Profile" click', () => {
    jest.useFakeTimers();
    renderWithProviders(
      <ProfileWithDropdown pubkey={pubkey} dropDownKeys={["user_profile"]} />,
      {}
    );

    openDropdownMenu();

    fireEvent.click(screen.getByText("Profile"));
    act(() => {
      jest.runOnlyPendingTimers();
    });
    expect(mockRouterPush).toHaveBeenCalledWith("/settings/user-profile");
  });

  it('handles "Settings" click', () => {
    jest.useFakeTimers();
    renderWithProviders(
      <ProfileWithDropdown pubkey={pubkey} dropDownKeys={["settings"]} />,
      {}
    );

    openDropdownMenu();

    fireEvent.click(screen.getByText("Settings"));
    act(() => {
      jest.runOnlyPendingTimers();
    });
    expect(mockRouterPush).toHaveBeenCalledWith("/settings");
  });

  it('handles "Log Out" click', () => {
    jest.useFakeTimers();
    renderWithProviders(
      <ProfileWithDropdown pubkey={pubkey} dropDownKeys={["logout"]} />,
      {}
    );

    openDropdownMenu();

    fireEvent.click(screen.getByText("Log Out"));
    act(() => {
      jest.runOnlyPendingTimers();
    });
    expect(LogOut).toHaveBeenCalled();
    expect(mockRouterPush).toHaveBeenCalledWith("/marketplace");
  });

  it('handles "Copy npub" click and icon change with timeout', async () => {
    jest.useFakeTimers();

    renderWithProviders(
      <ProfileWithDropdown pubkey={pubkey} dropDownKeys={["copy_npub"]} />,
      {}
    );

    openDropdownMenu();

    expect(screen.getByTestId("icon-clipboard")).toBeInTheDocument();
    expect(screen.queryByTestId("icon-check")).not.toBeInTheDocument();

    fireEvent.click(screen.getByText("Copy npub"));
    act(() => {
      jest.advanceTimersByTime(0);
    });

    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(npub);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    openDropdownMenu();

    await waitFor(() => {
      expect(screen.queryByTestId("icon-clipboard")).not.toBeInTheDocument();
      expect(screen.getByTestId("icon-check")).toBeInTheDocument();
    });

    act(() => {
      jest.advanceTimersByTime(2100);
    });

    expect(screen.getByTestId("icon-clipboard")).toBeInTheDocument();
    expect(screen.queryByTestId("icon-check")).not.toBeInTheDocument();

    jest.useRealTimers();
  });

  it('renders "Report Profile" when requested', () => {
    renderWithProviders(
      <ProfileWithDropdown pubkey={pubkey} dropDownKeys={["report_profile"]} />,
      { isLoggedIn: true }
    );

    openDropdownMenu();

    expect(screen.getByText("Report Profile")).toBeInTheDocument();
    expect(screen.getByTestId("icon-report")).toBeInTheDocument();
  });

  it("shows a Following badge when the profile is directly followed", () => {
    renderWithProviders(
      <ProfileWithDropdown pubkey={pubkey} dropDownKeys={["follow"]} />,
      { directFollowList: [pubkey], isLoggedIn: true }
    );

    expect(screen.getByText("Following")).toBeInTheDocument();

    openDropdownMenu();

    expect(screen.getByText("Unfollow")).toBeInTheDocument();
    expect(screen.getByTestId("icon-user-minus")).toBeInTheDocument();
  });

  it("opens sign-in instead of mutating follows when logged out", async () => {
    const addFollow = jest.fn();
    renderWithProviders(
      <ProfileWithDropdown pubkey={pubkey} dropDownKeys={["follow"]} />,
      { addFollow, isLoggedIn: false }
    );

    openDropdownMenu();
    fireEvent.click(screen.getByText("+ Follow"));

    await waitFor(() => {
      expect(mockOnOpen).toHaveBeenCalled();
    });
    expect(addFollow).not.toHaveBeenCalled();
  });

  it("calls addFollow from the follow menu item when logged in", async () => {
    const addFollow = jest.fn().mockResolvedValue({
      ok: true,
      event: {},
      alreadyApplied: false,
    });
    renderWithProviders(
      <ProfileWithDropdown pubkey={pubkey} dropDownKeys={["follow"]} />,
      { addFollow, isLoggedIn: true }
    );

    openDropdownMenu();
    fireEvent.click(screen.getByText("+ Follow"));

    await waitFor(() => {
      expect(addFollow).toHaveBeenCalledWith(pubkey);
    });
  });
});
