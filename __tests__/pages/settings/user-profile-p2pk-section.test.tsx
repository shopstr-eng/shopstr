import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import UserProfilePage from "@/pages/settings/user-profile";
import { CashuWalletContext, ProfileMapContext } from "@/utils/context/context";
import { createNostrProfileEvent } from "@/utils/nostr/nostr-helper-functions";
import { fetchNewerContent } from "@/utils/nostr/save-settings";
import {
  SignerContext,
  NostrContext,
} from "@/components/utility-components/nostr-context-provider";
import {
  isP2pkEscrowFeatureEnabled,
  normalizeCashuPubkey,
} from "@/utils/cashu/p2pk-checkout";

// ── Module mocks ──────────────────────────────────────────────────────────────

jest.mock("@/utils/cashu/p2pk-checkout", () => ({
  isP2pkEscrowFeatureEnabled: jest.fn().mockReturnValue(false),
  normalizeCashuPubkey: jest.fn().mockReturnValue(null),
}));

jest.mock("next/router", () => ({ useRouter: () => ({ push: jest.fn() }) }));

jest.mock("nostr-tools", () => ({
  nip19: { decode: jest.fn(), encode: jest.fn() },
}));

jest.mock("@heroui/react", () => {
  const React = require("react");
  return {
    Button: ({ children, onClick, type, isLoading }: any) =>
      React.createElement(
        "button",
        { onClick, type, disabled: !!isLoading },
        children
      ),
    Textarea: ({ label, value, onChange, onBlur }: any) =>
      React.createElement("textarea", {
        "aria-label": label,
        value: value ?? "",
        onChange,
        onBlur,
      }),
    Input: ({
      label,
      value,
      onChange,
      onBlur,
      type = "text",
      isInvalid,
      errorMessage,
      placeholder,
    }: any) =>
      React.createElement(
        "div",
        null,
        React.createElement("input", {
          "aria-invalid": isInvalid ? "true" : undefined,
          "aria-label": label,
          placeholder,
          type,
          value: value ?? "",
          onChange,
          onBlur,
        }),
        isInvalid && errorMessage
          ? React.createElement("span", null, errorMessage)
          : null
      ),
    Image: ({ src, alt }: any) => React.createElement("img", { src, alt }),
    Select: ({ label, children }: any) =>
      React.createElement("select", { "aria-label": label }, children),
    SelectItem: ({ children }: any) =>
      React.createElement("option", null, children),
  };
});

jest.mock("@heroicons/react/24/outline", () => ({
  CheckIcon: () => null,
  ClipboardIcon: () => null,
  EyeSlashIcon: () => null,
  EyeIcon: () => null,
}));

jest.mock("@/utils/nostr/nostr-helper-functions", () => ({
  createNostrProfileEvent: jest.fn(),
  getLocalUserProfileKey: (pubkey: string) => `shopstr:user-profile:${pubkey}`,
  parseLocalProfileFallback: jest.fn().mockReturnValue(null),
  isProfileContentPopulated: jest.fn().mockReturnValue(false),
}));

jest.mock("@/utils/nostr/save-settings", () => ({
  ...jest.requireActual("@/utils/nostr/save-settings"),
  fetchNewerContent: jest.fn(),
}));

jest.mock("@/utils/nostr/signers/nostr-nsec-signer", () => ({
  NostrNSecSigner: jest.fn(),
}));

jest.mock("@/components/utility-components/file-uploader", () => ({
  FileUploaderButton: ({ children }: any) =>
    React.createElement("button", { type: "button" }, children),
}));

jest.mock("@/components/utility-components/shopstr-spinner", () => ({
  __esModule: true,
  default: () => React.createElement("div", { "data-testid": "spinner" }),
}));

jest.mock("@/components/utility-components/protected-route", () => ({
  __esModule: true,
  default: ({ children }: any) =>
    React.createElement(React.Fragment, null, children),
}));

jest.mock("@/components/settings/settings-bread-crumbs", () => ({
  SettingsBreadCrumbs: () => null,
}));

// ── Typed mock handle ─────────────────────────────────────────────────────────

const mockIsP2pkEscrowFeatureEnabled = isP2pkEscrowFeatureEnabled as jest.Mock;
const mockCreateNostrProfileEvent = createNostrProfileEvent as jest.Mock;
const mockFetchNewerContent = fetchNewerContent as jest.Mock;

// ── Render helper ─────────────────────────────────────────────────────────────

function renderUserProfilePage({
  profileIsLoading = false,
  includeProfile = true,
  content = {},
}: {
  profileIsLoading?: boolean;
  includeProfile?: boolean;
  content?: Record<string, unknown>;
} = {}) {
  const profileData = new Map<string, any>();
  if (includeProfile) {
    profileData.set("test_pubkey", { content, created_at: 0 });
  }

  return render(
    <NostrContext.Provider value={{ nostr: {} } as any}>
      <SignerContext.Provider
        value={
          {
            pubkey: "test_pubkey",
            signer: {},
            isLoggedIn: true,
            setPubkey: jest.fn(),
          } as any
        }
      >
        <CashuWalletContext.Provider
          value={
            {
              cashuPubkey: undefined,
              cashuPrivkey: undefined,
              proofEvents: [],
              cashuMints: [],
              cashuProofs: [],
              isLoading: false,
            } as any
          }
        >
          <ProfileMapContext.Provider
            value={{
              profileData,
              isLoading: profileIsLoading,
              updateProfileData: jest.fn(),
            }}
          >
            <UserProfilePage />
          </ProfileMapContext.Provider>
        </CashuWalletContext.Provider>
      </SignerContext.Provider>
    </NostrContext.Provider>
  );
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("UserProfile page — P2PK seller toggle feature flag", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockIsP2pkEscrowFeatureEnabled.mockReturnValue(false);
  });

  it("hides the seller escrow section when NEXT_PUBLIC_P2PK_ESCROW_ENABLED is off", () => {
    renderUserProfilePage();
    expect(
      screen.queryByText(/P2PK escrow \(for your shop\)/i)
    ).not.toBeInTheDocument();
    expect(
      screen.queryByLabelText(/Enable P2PK escrow on my listings/i)
    ).not.toBeInTheDocument();
  });

  it("shows the seller escrow section when NEXT_PUBLIC_P2PK_ESCROW_ENABLED is on", () => {
    mockIsP2pkEscrowFeatureEnabled.mockReturnValue(true);
    renderUserProfilePage();
    expect(
      screen.getByText(/P2PK escrow \(for your shop\)/i)
    ).toBeInTheDocument();
    expect(
      screen.getByLabelText(/Enable P2PK escrow on my listings/i)
    ).toBeInTheDocument();
  });

  it("shows profile controls while relay profile loading is still pending", () => {
    mockIsP2pkEscrowFeatureEnabled.mockReturnValue(true);
    renderUserProfilePage({ profileIsLoading: true, includeProfile: false });

    expect(screen.queryByTestId("spinner")).not.toBeInTheDocument();
    expect(
      screen.getByText(/P2PK escrow \(for your shop\)/i)
    ).toBeInTheDocument();
    expect(
      screen.getByLabelText(/Enable P2PK escrow on my listings/i)
    ).toBeInTheDocument();
  });

  it("always shows the buyer reclaim keys section regardless of the flag", () => {
    renderUserProfilePage();
    expect(
      screen.getByText(/Escrow reclaim keys \(when you buy\)/i)
    ).toBeInTheDocument();
  });

  it("shows a visible error when seller P2PK is enabled without a Cashu wallet key", async () => {
    mockIsP2pkEscrowFeatureEnabled.mockReturnValue(true);
    renderUserProfilePage();

    fireEvent.click(
      screen.getByLabelText(/Enable P2PK escrow on my listings/i)
    );
    fireEvent.change(screen.getByLabelText(/Reclaim opens after/i), {
      target: { value: "7" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Save Profile/i }));

    expect(
      await screen.findByText(/Cashu wallet key not yet available/i)
    ).toBeInTheDocument();
    expect(
      screen.getByLabelText(/P2PK Redeem Pubkey \(Cashu wallet key\)/i)
    ).toHaveAttribute("aria-invalid", "true");
    expect(mockCreateNostrProfileEvent).not.toHaveBeenCalled();
  });
});

describe("UserProfile page, newer version on a slow relay", () => {
  it("keeps the newer fields, including the escrow settings", async () => {
    mockIsP2pkEscrowFeatureEnabled.mockReturnValue(true);
    mockCreateNostrProfileEvent.mockReset().mockResolvedValue({});
    (normalizeCashuPubkey as jest.Mock).mockImplementationOnce((key) => key);
    const p2pk = {
      enabled: true,
      pubkey: "02" + "a".repeat(64),
      refundDelayDays: 7,
    };
    mockFetchNewerContent.mockResolvedValueOnce({
      display_name: "Old",
      about: "Changed elsewhere",
      bot: true,
      payment_preference: "lightning",
      shopstr_donation: 0,
      p2pk,
    });
    renderUserProfilePage({
      content: { display_name: "Old", about: "Old about" },
    });

    fireEvent.change(await screen.findByDisplayValue("Old"), {
      target: { value: "Edited" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Save Profile/i }));

    await waitFor(() =>
      expect(mockCreateNostrProfileEvent).toHaveBeenCalledTimes(1)
    );
    expect(
      JSON.parse(mockCreateNostrProfileEvent.mock.calls[0][2])
    ).toMatchObject({
      display_name: "Edited",
      about: "Changed elsewhere",
      bot: true,
      payment_preference: "lightning",
      shopstr_donation: 0,
      p2pk,
    });
  });

  it("still uses the newer version when a failed save is retried", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    localStorage.clear();
    mockCreateNostrProfileEvent
      .mockReset()
      .mockRejectedValueOnce(new Error("rejected"))
      .mockResolvedValueOnce({});
    mockFetchNewerContent.mockImplementation(async (...args) =>
      (args[3] ?? 0) < 200 ? { about: "Changed elsewhere" } : undefined
    );
    renderUserProfilePage({
      content: { display_name: "Old", about: "Old about" },
    });

    await screen.findByDisplayValue("Old");
    const save = screen.getByRole("button", { name: /Save Profile/i });
    fireEvent.click(save);
    await waitFor(() =>
      expect(mockCreateNostrProfileEvent).toHaveBeenCalledTimes(1)
    );
    await waitFor(() => expect(save).toBeEnabled());
    fireEvent.click(save);

    await waitFor(() =>
      expect(mockCreateNostrProfileEvent).toHaveBeenCalledTimes(2)
    );
    expect(JSON.parse(mockCreateNostrProfileEvent.mock.calls[1][2]).about).toBe(
      "Changed elsewhere"
    );
    mockFetchNewerContent.mockReset();
    error.mockRestore();
  });
});
