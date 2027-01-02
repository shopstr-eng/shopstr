import type { ReactNode } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import type { Router } from "next/router";
import App from "@/pages/_app";
import { fetchAllRelays, fetchCashuWallet } from "@/utils/nostr/fetch-service";
import {
  getDefaultRelays,
  getLocalStorageData,
} from "@/utils/nostr/nostr-helper-functions";
import { storage, STORAGE_KEYS } from "@/utils/storage";

const mockSession: { nostr: unknown; signer: unknown; isLoggedIn: boolean } = {
  nostr: null,
  signer: null,
  isLoggedIn: false,
};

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
  const NostrContext = React.createContext({ nostr: null });
  const SignerContext = React.createContext({
    signer: null,
    isLoggedIn: false,
  });
  return {
    NostrContext,
    SignerContext,
    NostrContextProvider: ({ children }: { children: ReactNode }) => (
      <NostrContext.Provider value={mockSession}>
        {children}
      </NostrContext.Provider>
    ),
    NWCContextProvider: ({ children }: { children: ReactNode }) => (
      <>{children}</>
    ),
    SignerContextProvider: ({ children }: { children: ReactNode }) => (
      <SignerContext.Provider value={mockSession}>
        {children}
      </SignerContext.Provider>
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

describe("App wallet sync", () => {
  afterEach(() => {
    Object.assign(mockSession, {
      nostr: null,
      signer: null,
      isLoggedIn: false,
    });
    localStorage.clear();
  });

  it("drops proofs the mint reported as spent from the saved wallet", async () => {
    const spentProof = { id: "keyset", secret: "s-spent", amount: 1024 };
    const keptProof = { id: "keyset", secret: "s-kept", amount: 512 };
    const uncheckedProof = { id: "other", secret: "s-unchecked", amount: 8 };
    Object.assign(mockSession, {
      nostr: {},
      signer: {
        getPubKey: jest.fn().mockResolvedValue("a".repeat(64)),
        sign: jest.fn(),
      },
      isLoggedIn: true,
    });
    (getLocalStorageData as jest.Mock).mockReturnValue({
      relays: ["wss://relay.example"],
      readRelays: [],
      writeRelays: [],
      wot: 3,
      tokens: [spentProof, keptProof, uncheckedProof],
      mints: [],
    });
    (fetchAllRelays as jest.Mock).mockResolvedValue({
      relayList: [],
      readRelayList: [],
      writeRelayList: [],
    });
    (fetchCashuWallet as jest.Mock).mockResolvedValue({
      proofEvents: [],
      cashuMints: ["https://mint.example"],
      cashuProofs: [keptProof, uncheckedProof],
      spentProofSecrets: new Set([spentProof.secret]),
    });

    render(
      <App
        Component={() => <div>Page Content</div>}
        pageProps={{}}
        router={{} as unknown as Router}
      />
    );

    await waitFor(() =>
      expect(storage.getJson(STORAGE_KEYS.MINTS, [])).toEqual([
        "https://mint.example",
      ])
    );
    const saved = storage.getJson<{ secret: string }[]>(
      STORAGE_KEYS.TOKENS,
      []
    );
    expect([...new Set(saved.map(({ secret }) => secret))]).toEqual([
      "s-kept",
      "s-unchecked",
    ]);
  });

  it("does not re-insert quarantined swap proofs into TOKENS when reloading from kind-7375 events", async () => {
    const quarantinedProof = {
      id: "keyset",
      secret: "s-quarantined",
      C: "C-quarantined",
      amount: 100,
    };
    const healthyProof = {
      id: "keyset",
      secret: "s-healthy",
      C: "C-healthy",
      amount: 500,
    };
    const ownerPubkey = "a".repeat(64);
    localStorage.setItem(
      STORAGE_KEYS.PENDING_WALLET_SWAPS,
      JSON.stringify([
        {
          swapId: "swap-reload-guard",
          mintUrl: "https://mint.example",
          amount: 100,
          ownerPubkey,
          quarantinedProofs: [quarantinedProof],
          errorMessage: "timeout",
          status: "quarantined",
          createdAt: 1,
          updatedAt: 1,
        },
      ])
    );

    Object.assign(mockSession, {
      nostr: {},
      signer: {
        getPubKey: jest.fn().mockResolvedValue(ownerPubkey),
        sign: jest.fn(),
      },
      isLoggedIn: true,
    });
    (getLocalStorageData as jest.Mock).mockReturnValue({
      relays: ["wss://relay.example"],
      readRelays: [],
      writeRelays: [],
      wot: 3,
      tokens: [healthyProof],
      mints: [],
    });
    (fetchAllRelays as jest.Mock).mockResolvedValue({
      relayList: [],
      readRelayList: [],
      writeRelayList: [],
    });
    (fetchCashuWallet as jest.Mock).mockResolvedValue({
      proofEvents: [],
      cashuMints: ["https://mint.example"],
      cashuProofs: [quarantinedProof, healthyProof],
      spentProofSecrets: new Set<string>(),
    });

    render(
      <App
        Component={() => <div>Page Content</div>}
        pageProps={{}}
        router={{} as unknown as Router}
      />
    );

    await waitFor(() =>
      expect(storage.getJson(STORAGE_KEYS.MINTS, [])).toEqual([
        "https://mint.example",
      ])
    );
    const saved = storage.getJson<{ secret: string }[]>(
      STORAGE_KEYS.TOKENS,
      []
    );
    expect([...new Set(saved.map(({ secret }) => secret))]).toEqual([
      "s-healthy",
    ]);
    expect(saved.some((p) => p.secret === "s-quarantined")).toBe(false);
  });
});

describe("App relay sync", () => {
  afterEach(() => {
    Object.assign(mockSession, {
      nostr: null,
      signer: null,
      isLoggedIn: false,
    });
    (getDefaultRelays as jest.Mock).mockReturnValue([]);
    localStorage.clear();
  });

  it.each([
    ["read and write", ["wss://inbox.example"], ["wss://outbox.example"]],
    ["only read", ["wss://inbox.example"], []],
    ["only write", [], ["wss://outbox.example"]],
  ])(
    "saves a relay list with %s relays",
    async (_name, readRelayList, writeRelayList) => {
      Object.assign(mockSession, {
        nostr: {},
        signer: { getPubKey: jest.fn().mockResolvedValue("a".repeat(64)) },
        isLoggedIn: true,
      });
      (getDefaultRelays as jest.Mock).mockReturnValue([
        "wss://default.example",
      ]);
      (getLocalStorageData as jest.Mock).mockReturnValue({
        relays: ["wss://removed.example"],
        readRelays: [],
        writeRelays: [],
        wot: 3,
        tokens: [],
        mints: [],
      });
      (fetchAllRelays as jest.Mock).mockResolvedValue({
        relayList: [],
        readRelayList,
        writeRelayList,
      });
      (fetchCashuWallet as jest.Mock).mockResolvedValue({});

      render(
        <App
          Component={() => <div>Page Content</div>}
          pageProps={{}}
          router={{} as unknown as Router}
        />
      );

      await waitFor(() =>
        expect(storage.getJson(STORAGE_KEYS.RELAYS, [])).toEqual([
          "wss://default.example",
        ])
      );
      expect(storage.getJson(STORAGE_KEYS.READ_RELAYS, [])).toEqual(
        readRelayList
      );
      expect(storage.getJson(STORAGE_KEYS.WRITE_RELAYS, [])).toEqual(
        writeRelayList
      );
      await waitFor(() =>
        expect(fetchCashuWallet).toHaveBeenCalledWith(
          expect.anything(),
          expect.anything(),
          ["wss://default.example", ...readRelayList],
          expect.anything()
        )
      );
    }
  );
});
