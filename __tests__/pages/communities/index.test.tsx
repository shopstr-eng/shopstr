import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import CommunitiesDiscoveryPage from "@/pages/communities/index";
import { CommunityContext } from "@/utils/context/context";
import { SignerContext } from "@/components/utility-components/nostr-context-provider";
import type { Community } from "@/utils/types/types";

const mockPush = jest.fn();
jest.mock("next/router", () => ({
  useRouter: () => ({ push: mockPush }),
}));

jest.mock("@heroui/react", () => {
  const React = require("react");
  return {
    Spinner: ({ label }: any) => React.createElement("div", null, label),
    Divider: () => React.createElement("hr"),
    Button: ({ children, onClick }: any) =>
      React.createElement("button", { onClick }, children),
    Input: ({ value, onValueChange, onClear, placeholder, ...props }: any) =>
      React.createElement(
        "div",
        null,
        React.createElement("input", {
          "aria-label": props["aria-label"],
          placeholder,
          value,
          onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
            onValueChange?.(e.target.value),
        }),
        value
          ? React.createElement(
              "button",
              { type: "button", onClick: onClear },
              "Clear"
            )
          : null
      ),
    Select: ({ selectedKeys, onChange, children, ...props }: any) =>
      React.createElement(
        "select",
        {
          "aria-label": props["aria-label"],
          value: Array.isArray(selectedKeys) ? selectedKeys[0] : "",
          onChange,
        },
        children
      ),
    SelectItem: ({ children, ...props }: any) => {
      const value = props?.["data-key"] ?? "";
      return React.createElement("option", { value }, children);
    },
  };
});

jest.mock("@/components/communities/CommunityCard", () => ({
  __esModule: true,
  default: ({ community }: { community: Community }) => (
    <div data-testid="community-card">{community.name}</div>
  ),
}));

const makeCommunity = (overrides: Partial<Community>): Community => ({
  id: "id-1",
  kind: 34550,
  pubkey: "other-pubkey",
  createdAt: 1000,
  d: "slug-1",
  name: "Other Hub",
  description: "General market",
  image: "https://example.com/a.png",
  moderators: ["m1"],
  relays: { approvals: [], requests: [], metadata: [], all: [] },
  ...overrides,
});

describe("CommunitiesDiscoveryPage", () => {
  beforeEach(() => {
    mockPush.mockReset();
  });

  it("filters both myCommunities and otherCommunities and lets the user clear search", () => {
    const communities = new Map<string, Community>([
      [
        "mine",
        makeCommunity({
          id: "mine",
          pubkey: "me",
          name: "My Nostr Club",
          description: "Private crafts",
          createdAt: 200,
        }),
      ],
      [
        "other",
        makeCommunity({
          id: "other",
          pubkey: "someone-else",
          name: "Bitcoin Goods",
          description: "Hardware wallets",
          createdAt: 100,
        }),
      ],
    ]);

    render(
      <SignerContext.Provider value={{ pubkey: "me" } as any}>
        <CommunityContext.Provider
          value={{ communities, isLoading: false } as any}
        >
          <CommunitiesDiscoveryPage />
        </CommunityContext.Provider>
      </SignerContext.Provider>
    );

    expect(screen.getByText("Showing 2 communities")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Search"), {
      target: { value: "bitcoin" },
    });

    expect(screen.queryByText("My Nostr Club")).not.toBeInTheDocument();
    expect(screen.getByText("Bitcoin Goods")).toBeInTheDocument();
    expect(screen.getByText("Showing 1 community of 2")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Search"), {
      target: { value: "nonexistent-xyz" },
    });
    expect(
      screen.getByText("No communities match your search.")
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(screen.getByText("My Nostr Club")).toBeInTheDocument();
    expect(screen.getByText("Bitcoin Goods")).toBeInTheDocument();
  });

  it("shows empty state and Create Community shortcut when no communities exist", () => {
    render(
      <SignerContext.Provider value={{ pubkey: "me" } as any}>
        <CommunityContext.Provider
          value={{ communities: new Map(), isLoading: false } as any}
        >
          <CommunitiesDiscoveryPage />
        </CommunityContext.Provider>
      </SignerContext.Provider>
    );

    expect(screen.getByText("No communities found yet.")).toBeInTheDocument();
    const createButtons = screen.getAllByRole("button", {
      name: "Create Community",
    });
    fireEvent.click(createButtons[0]!);
    expect(mockPush).toHaveBeenCalledWith("/settings/community");
  });
});
