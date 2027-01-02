import React, { useState } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import CommunityManagementPage from "@/pages/settings/community";
import { CommunityContext } from "@/utils/context/context";
import {
  NostrContext,
  SignerContext,
} from "@/components/utility-components/nostr-context-provider";
import { finalizeAndSendNostrEvent } from "@/utils/nostr/nostr-helper-functions";
import { cacheEventToDatabase } from "@/utils/db/db-client";
import { addLatestCommunity } from "@/utils/nostr/community";
import { parseCommunityEvent } from "@/utils/parsers/community-parser-functions";
import { Community } from "@/utils/types/types";

jest.mock("@heroui/react", () => {
  const React = require("react");
  return {
    Card: ({ children }: any) => React.createElement("div", null, children),
    CardBody: ({ children }: any) => React.createElement("div", null, children),
    CardHeader: ({ children }: any) =>
      React.createElement("div", null, children),
    Divider: () => React.createElement("hr"),
    Spinner: ({ label }: any) => React.createElement("div", null, label),
    Button: ({ children, onClick }: any) =>
      React.createElement("button", { onClick }, children),
  };
});

jest.mock(
  "@/components/utility-components/protected-route",
  () =>
    function MockProtectedRoute({ children }: { children: React.ReactNode }) {
      return <>{children}</>;
    }
);

jest.mock("@/components/settings/settings-bread-crumbs", () => ({
  SettingsBreadCrumbs: () => null,
}));

jest.mock(
  "@/components/communities/CreateCommunityForm",
  () =>
    function MockCreateCommunityForm({
      onSave,
    }: {
      onSave: (data: Record<string, string>) => void;
    }) {
      return (
        <button
          onClick={() =>
            onSave({
              d: "coffee-lovers",
              name: "Coffee Lovers",
              description: "A place for coffee fans",
              image: "https://example.com/coffee.png",
            })
          }
        >
          Submit community
        </button>
      );
    }
);

// The real createOrUpdateCommunity runs; only its signing and caching
// dependencies are mocked.
jest.mock("@/utils/nostr/nostr-helper-functions", () => ({
  deleteEvent: jest.fn(),
  finalizeAndSendNostrEvent: jest.fn(),
}));

jest.mock("@/utils/db/db-client", () => ({
  cacheEventToDatabase: jest.fn(),
}));

const OWNER_PUBKEY = "a".repeat(64);
const signer = { sign: jest.fn() };
const nostr = { fetch: jest.fn() };

// Holds the communities like _app does, so the page sees its own changes.
const CommunityProvider = ({
  initial,
  children,
}: {
  initial: Community[];
  children: React.ReactNode;
}) => {
  const [communities, setCommunities] = useState(
    new Map(initial.map((c) => [c.id, c]))
  );
  const update = (change: (next: Map<string, Community>) => void) =>
    setCommunities((prev) => {
      const next = new Map(prev);
      change(next);
      return next;
    });

  return (
    <CommunityContext.Provider
      value={{
        communities,
        posts: new Map(),
        isLoading: false,
        addCommunity: (c) => update((next) => addLatestCommunity(next, c)),
        removeCommunity: (id) => update((next) => next.delete(id)),
      }}
    >
      {children}
    </CommunityContext.Provider>
  );
};

const renderPage = (communities: Community[] = []) =>
  render(
    <SignerContext.Provider value={{ signer, pubkey: OWNER_PUBKEY } as any}>
      <NostrContext.Provider value={{ nostr } as any}>
        <CommunityProvider initial={communities}>
          <CommunityManagementPage />
        </CommunityProvider>
      </NostrContext.Provider>
    </SignerContext.Provider>
  );

const submitNewCommunity = (communities: Community[] = []) => {
  renderPage(communities);
  fireEvent.click(screen.getByRole("button", { name: "Create New" }));
  fireEvent.click(screen.getByRole("button", { name: "Submit community" }));
};

const makeCommunity = (
  id: string,
  createdAt: number,
  tags: string[][]
): Community =>
  parseCommunityEvent({
    id,
    kind: 34550,
    pubkey: OWNER_PUBKEY,
    created_at: createdAt,
    tags: [["d", "coffee-lovers"], ["name", "Old name"], ...tags],
    content: "",
    sig: "sig",
  })!;

const submitEdit = async (communities: Community[]) => {
  renderPage(communities);
  fireEvent.click(screen.getAllByRole("button", { name: "Edit" })[0]!);
  fireEvent.click(screen.getByRole("button", { name: "Submit community" }));
  await waitFor(() => expect(finalizeAndSendNostrEvent).toHaveBeenCalled());
};

const publishedTags = () =>
  jest.mocked(finalizeAndSendNostrEvent).mock.calls[0]![2].tags;

const FORM_TAGS = [
  ["d", "coffee-lovers"],
  ["name", "Coffee Lovers"],
  ["description", "A place for coffee fans"],
  ["image", "https://example.com/coffee.png"],
  ["t", "shopstr"],
];
const OWNER_TAG = ["p", OWNER_PUBKEY, "", "moderator"];
const MEMBER_AND_RELAY_TAGS = [
  ["p", "b".repeat(64), "wss://hint.example", "moderator"],
  ["p", "c".repeat(64)],
  ["relay", "wss://approvals.example", "approvals"],
  ["relay", "wss://requests.example", "requests"],
  ["relay", "wss://metadata.example", "metadata"],
  ["relay", "wss://author.example", "author"],
  ["relay", "wss://untyped.example"],
];

describe("CommunityManagementPage save", () => {
  let alertSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.mocked(finalizeAndSendNostrEvent).mockReset();
    jest
      .mocked(finalizeAndSendNostrEvent)
      .mockResolvedValue({ id: "signed-event-id" } as any);
    jest.mocked(cacheEventToDatabase).mockReset();
    jest.mocked(cacheEventToDatabase).mockResolvedValue(undefined);
    nostr.fetch.mockReset();
    nostr.fetch.mockResolvedValue([]);
    alertSpy = jest.spyOn(window, "alert").mockImplementation(() => {});
  });

  afterEach(() => {
    alertSpy.mockRestore();
  });

  it("signs and publishes the community once", async () => {
    submitNewCommunity();

    await waitFor(() =>
      expect(alertSpy).toHaveBeenCalledWith(
        expect.stringContaining("Community saved!")
      )
    );
    expect(finalizeAndSendNostrEvent).toHaveBeenCalledTimes(1);
    expect(finalizeAndSendNostrEvent).toHaveBeenCalledWith(
      signer,
      nostr,
      expect.objectContaining({ kind: 34550 })
    );
  });

  it("returns to the community list after saving", async () => {
    submitNewCommunity();

    expect(
      await screen.findByRole("button", { name: "Create New" })
    ).toBeInTheDocument();
  });

  describe("with a signed event", () => {
    beforeEach(() => {
      jest
        .mocked(finalizeAndSendNostrEvent)
        .mockImplementation(async (_signer, _nostr, template) => ({
          ...template,
          id: "saved-version",
          pubkey: OWNER_PUBKEY,
          sig: "sig",
        }));
    });

    it("shows the edited community in the list instead of the old version", async () => {
      await submitEdit([makeCommunity("v1", 100, [OWNER_TAG])]);

      expect(await screen.findByText("Coffee Lovers")).toBeInTheDocument();
      expect(screen.queryByText("Old name")).not.toBeInTheDocument();
    });

    it("doesn't bring back a deleted community when another one is saved", async () => {
      const confirmSpy = jest.spyOn(window, "confirm").mockReturnValue(true);
      renderPage([
        {
          ...makeCommunity("tea", 100, [OWNER_TAG]),
          d: "tea-drinkers",
          name: "Tea Drinkers",
        },
      ]);

      fireEvent.click(screen.getByRole("button", { name: "Delete" }));
      await waitFor(() =>
        expect(screen.queryByText("Tea Drinkers")).not.toBeInTheDocument()
      );
      fireEvent.click(screen.getByRole("button", { name: "Create New" }));
      fireEvent.click(screen.getByRole("button", { name: "Submit community" }));

      expect(await screen.findByText("Coffee Lovers")).toBeInTheDocument();
      expect(screen.queryByText("Tea Drinkers")).not.toBeInTheDocument();
      confirmSpy.mockRestore();
    });
  });

  it("reports failure and keeps the form open when publishing fails", async () => {
    const consoleError = jest
      .spyOn(console, "error")
      .mockImplementation(() => {});
    jest
      .mocked(finalizeAndSendNostrEvent)
      .mockRejectedValue(new Error("relay down"));

    submitNewCommunity();

    await waitFor(() =>
      expect(alertSpy).toHaveBeenCalledWith("Failed to save community.")
    );
    expect(
      screen.getByRole("button", { name: "Submit community" })
    ).toBeInTheDocument();
    consoleError.mockRestore();
  });

  it("publishes only the creator as moderator for a new community", async () => {
    submitNewCommunity([
      {
        ...makeCommunity("other", 100, MEMBER_AND_RELAY_TAGS),
        d: "another-community",
      },
    ]);

    await waitFor(() => expect(finalizeAndSendNostrEvent).toHaveBeenCalled());
    expect(publishedTags()).toEqual([...FORM_TAGS, OWNER_TAG]);
  });

  it("keeps moderator and relay tags unchanged when editing", async () => {
    await submitEdit([
      makeCommunity("v1", 100, [OWNER_TAG, ...MEMBER_AND_RELAY_TAGS]),
    ]);

    expect(publishedTags()).toEqual([
      ...FORM_TAGS,
      OWNER_TAG,
      ...MEMBER_AND_RELAY_TAGS,
    ]);
  });

  it("adds the creator as moderator when the edited event lacks the tag", async () => {
    await submitEdit([makeCommunity("v1", 100, MEMBER_AND_RELAY_TAGS)]);

    expect(publishedTags()).toEqual([
      ...FORM_TAGS,
      OWNER_TAG,
      ...MEMBER_AND_RELAY_TAGS,
    ]);
  });

  it("takes the tags from the newest loaded version", async () => {
    const newModerator = ["p", "d".repeat(64), "", "moderator"];

    // The older version is listed first, so its Edit button is the one used.
    await submitEdit([
      makeCommunity("v1", 100, [OWNER_TAG]),
      makeCommunity("v2", 200, [OWNER_TAG, newModerator]),
    ]);

    expect(publishedTags()).toEqual([...FORM_TAGS, OWNER_TAG, newModerator]);
  });

  it("marks the creator as moderator on an existing tag without a marker", async () => {
    await submitEdit([
      makeCommunity("v1", 100, [["p", OWNER_PUBKEY, "wss://hint.example"]]),
    ]);

    expect(publishedTags()).toEqual([
      ...FORM_TAGS,
      ["p", OWNER_PUBKEY, "wss://hint.example", "moderator"],
    ]);
  });

  it("takes the tags from a newer version found on relays", async () => {
    const addedElsewhere = ["p", "e".repeat(64), "", "moderator"];
    nostr.fetch.mockResolvedValue([
      {
        id: "relay-version",
        created_at: 300,
        tags: [["d", "coffee-lovers"], OWNER_TAG, addedElsewhere],
      },
    ]);

    await submitEdit([makeCommunity("v1", 100, [OWNER_TAG])]);

    expect(nostr.fetch).toHaveBeenCalledWith(
      [{ kinds: [34550], authors: [OWNER_PUBKEY], "#d": ["coffee-lovers"] }],
      {},
      undefined,
      10_000,
      { waitForAllRelays: true }
    );
    expect(publishedTags()).toEqual([...FORM_TAGS, OWNER_TAG, addedElsewhere]);
  });

  it("keeps the loaded version when relays only have an older one", async () => {
    nostr.fetch.mockResolvedValue([
      {
        id: "relay-version",
        created_at: 50,
        tags: [["d", "coffee-lovers"], OWNER_TAG],
      },
    ]);

    await submitEdit([
      makeCommunity("v1", 100, [OWNER_TAG, ...MEMBER_AND_RELAY_TAGS]),
    ]);

    expect(publishedTags()).toEqual([
      ...FORM_TAGS,
      OWNER_TAG,
      ...MEMBER_AND_RELAY_TAGS,
    ]);
  });

  it("publishes nothing when reading the latest version fails", async () => {
    const consoleError = jest
      .spyOn(console, "error")
      .mockImplementation(() => {});
    nostr.fetch.mockRejectedValue(new Error("relay down"));

    renderPage([makeCommunity("v1", 100, [OWNER_TAG])]);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("button", { name: "Submit community" }));

    await waitFor(() =>
      expect(alertSpy).toHaveBeenCalledWith("Failed to save community.")
    );
    expect(finalizeAndSendNostrEvent).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });
});
