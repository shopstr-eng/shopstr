import type { ReactNode } from "react";
import { render, screen } from "@testing-library/react";
import type { Router } from "next/router";
import App from "@/pages/_app";

jest.mock("next/router", () => ({
  useRouter: () => ({
    pathname: "/marketplace",
    push: jest.fn(),
    events: { on: jest.fn(), off: jest.fn() },
  }),
}));

jest.mock("@heroui/react", () => ({
  HeroUIProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
  ToastProvider: () => null,
}));

jest.mock("next-themes", () => ({
  ThemeProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

jest.mock("@/components/utility-components/nostr-context-provider", () => {
  const React = require("react");
  return {
    NostrContext: React.createContext({ nostr: null }),
    SignerContext: React.createContext({ signer: null, isLoggedIn: false }),
    NostrContextProvider: ({ children }: { children: ReactNode }) => (
      <>{children}</>
    ),
    NWCContextProvider: ({ children }: { children: ReactNode }) => (
      <>{children}</>
    ),
    SignerContextProvider: ({ children }: { children: ReactNode }) => (
      <>{children}</>
    ),
  };
});

jest.mock("@/components/utility-components/mint-recovery-boot", () => ({
  MintRecoveryBoot: () => null,
}));

jest.mock("@/components/dynamic-meta-head", () => () => null);
jest.mock("@/components/structured-data", () => () => null);
jest.mock("@/components/page-loading-bar", () => () => null);

jest.mock("@/components/nav-top", () => () => (
  <div data-testid="top-nav">
    <button type="button">Marketplace</button>
  </div>
));

jest.mock("@/utils/nostr/fetch-all-posts-abortable", () => ({
  fetchAllPostsAbortable: jest.fn().mockResolvedValue({
    productEvents: [],
    profileSetFromProducts: new Set(),
  }),
}));

jest.mock("@/utils/nostr/fetch-service", () => ({
  fetchReviews: jest.fn().mockResolvedValue({}),
  fetchShopProfile: jest.fn().mockResolvedValue({}),
  fetchProfile: jest.fn().mockResolvedValue({}),
  fetchAllFollows: jest.fn().mockResolvedValue({}),
  fetchAllRelays: jest.fn().mockResolvedValue({}),
  fetchAllBlossomServers: jest.fn().mockResolvedValue({}),
  fetchCashuWallet: jest.fn().mockResolvedValue({}),
  fetchEscrowRecords: jest.fn().mockResolvedValue({}),
  fetchAllCommunities: jest.fn().mockResolvedValue({}),
  fetchGiftWrappedChatsAndMessages: jest.fn().mockResolvedValue({}),
  fetchReports: jest.fn().mockResolvedValue({ reportEvents: [] }),
  getUniqueProofs: jest.fn((proofs: unknown[]) => proofs),
}));

jest.mock("@/utils/nostr/nostr-helper-functions", () => ({
  getLocalStorageData: jest.fn(() => ({
    relays: [],
    readRelays: [],
    writeRelays: [],
    wot: 3,
    tokens: [],
    mints: [],
  })),
  getDefaultRelays: jest.fn(() => []),
  LogOut: jest.fn(),
  followUser: jest.fn(),
  unfollowUser: jest.fn(),
}));

describe("App skip-to-content accessibility", () => {
  it("renders a skip-to-main-content link before TopNav targeting #main-content", () => {
    const DummyPage = () => <div>Page Content</div>;

    render(
      <App
        Component={DummyPage}
        pageProps={{}}
        router={{} as unknown as Router}
      />
    );

    const skipLink = screen.getByRole("link", {
      name: "Skip to main content",
    });
    const topNav = screen.getByTestId("top-nav");
    const main = screen.getByRole("main");

    expect(skipLink).toHaveAttribute("href", "#main-content");
    expect(skipLink).toHaveClass("sr-only");
    expect(main).toHaveAttribute("id", "main-content");
    expect(main).toHaveAttribute("tabindex", "-1");
    expect(
      skipLink.compareDocumentPosition(topNav) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });
});
