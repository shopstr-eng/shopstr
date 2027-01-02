import React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";

import BuyerProfileForm from "../buyer-profile-form";
import { ProfileMapContext } from "@/utils/context/context";
import {
  NostrContext,
  SignerContext,
} from "@/components/utility-components/nostr-context-provider";
import { createNostrProfileEvent } from "@/utils/nostr/nostr-helper-functions";
import { fetchNewerContent } from "@/utils/nostr/save-settings";

const mockRouterPush = jest.fn();
jest.mock("next/router", () => ({
  useRouter: jest.fn(() => ({ push: mockRouterPush })),
}));

jest.mock("@heroui/react", () => ({
  Button: ({
    children,
    isDisabled,
    isLoading,
    onClick,
    onKeyDown,
    type,
  }: any) => (
    <button
      type={type || "button"}
      disabled={isDisabled || isLoading}
      onClick={onClick}
      onKeyDown={onKeyDown}
    >
      {children}
    </button>
  ),
  Input: ({ label, value, onChange, onBlur, type = "text" }: any) => (
    <label>
      {label}
      <input
        aria-label={label}
        type={type}
        value={value}
        onChange={onChange}
        onBlur={onBlur}
      />
    </label>
  ),
  Image: ({ src, alt, className }: any) => (
    <img src={src} alt={alt} className={className} />
  ),
}));

jest.mock("@/utils/nostr/nostr-helper-functions", () => ({
  createNostrProfileEvent: jest.fn(),
}));
const mockCreateNostrProfileEvent = createNostrProfileEvent as jest.Mock;

jest.mock("@/utils/nostr/save-settings", () => ({
  ...jest.requireActual("@/utils/nostr/save-settings"),
  fetchNewerContent: jest.fn(),
}));
const mockFetchNewerContent = fetchNewerContent as jest.Mock;

jest.mock("@/components/utility-components/file-uploader", () => ({
  FileUploaderButton: jest.fn(
    ({ children, imgCallbackOnUpload, isIconOnly }: any) => (
      <button
        data-testid={isIconOnly ? "upload-picture-btn" : "upload-banner-btn"}
        onClick={() => imgCallbackOnUpload("https://new.image/url")}
      >
        {children}
      </button>
    )
  ),
}));

jest.mock("@/components/utility-components/shopstr-spinner", () => () => null);

const mockUserPubkey = "buyer_pubkey_123";
const mockSavedProfileEvent = {
  id: "buyer-profile-event-1",
  pubkey: mockUserPubkey,
  created_at: 54321,
  kind: 0,
  tags: [],
  content: "{}",
  sig: "sig",
};

const renderWithProviders = (
  component: React.ReactElement,
  profileData = new Map()
) => {
  const mockUpdateProfileData = jest.fn();
  render(
    <NostrContext.Provider value={{ nostr: {} as any }}>
      <SignerContext.Provider
        value={{ signer: {} as any, pubkey: mockUserPubkey }}
      >
        <ProfileMapContext.Provider
          value={{
            profileData,
            updateProfileData: mockUpdateProfileData,
            isLoading: false,
          }}
        >
          {component}
        </ProfileMapContext.Provider>
      </SignerContext.Provider>
    </NostrContext.Provider>
  );

  return { mockUpdateProfileData };
};

describe("BuyerProfileForm fast saves", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test("updates context with the returned created_at and clears save loading state", async () => {
    mockCreateNostrProfileEvent.mockResolvedValue(mockSavedProfileEvent);
    const user = userEvent.setup();
    const { mockUpdateProfileData } = renderWithProviders(<BuyerProfileForm />);

    await user.type(await screen.findByLabelText("Display name"), "Buyer Name");
    const saveButton = screen.getByRole("button", { name: /Save Profile/i });
    await user.click(saveButton);

    await waitFor(() => {
      expect(mockUpdateProfileData).toHaveBeenCalledWith(
        expect.objectContaining({
          pubkey: mockUserPubkey,
          created_at: mockSavedProfileEvent.created_at,
        })
      );
      expect(saveButton).not.toBeDisabled();
      expect(
        screen.getByRole("button", { name: /Saved!/i })
      ).toBeInTheDocument();
    });
  });

  test("applies the edit to a newer version that page load missed", async () => {
    mockCreateNostrProfileEvent.mockResolvedValue(mockSavedProfileEvent);
    mockFetchNewerContent.mockResolvedValueOnce({
      display_name: "Old",
      name: "renamed-elsewhere",
      bot: true,
    });
    const user = userEvent.setup();
    renderWithProviders(
      <BuyerProfileForm />,
      new Map([
        [
          mockUserPubkey,
          {
            pubkey: mockUserPubkey,
            created_at: 100,
            content: { display_name: "Old", name: "old-name" },
          },
        ],
      ])
    );

    const input = await screen.findByDisplayValue("Old");
    await user.clear(input);
    await user.type(input, "Edited");
    await user.click(screen.getByRole("button", { name: /Save Profile/i }));

    await waitFor(() =>
      expect(mockCreateNostrProfileEvent).toHaveBeenCalledTimes(1)
    );
    expect(mockFetchNewerContent.mock.calls[0].slice(1)).toEqual([
      mockUserPubkey,
      0,
      100,
    ]);
    expect(JSON.parse(mockCreateNostrProfileEvent.mock.calls[0][2])).toEqual({
      display_name: "Edited",
      name: "renamed-elsewhere",
      bot: true,
    });
  });
});
