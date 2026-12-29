import type { ReactNode } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import NWCSettingsPage from "@/pages/settings/nostr-wallet-connect";
import { NWCContext } from "@/components/utility-components/nostr-context-provider";

const mockEnable = jest.fn();
const mockGetInfo = jest.fn();
const mockGetBalance = jest.fn();
const mockClose = jest.fn();

jest.mock("@getalby/sdk", () => ({
  NostrWebLNProvider: jest.fn().mockImplementation(() => ({
    enable: mockEnable,
    getInfo: mockGetInfo,
    getBalance: mockGetBalance,
    close: mockClose,
  })),
}));

jest.mock("@/components/settings/settings-bread-crumbs", () => ({
  SettingsBreadCrumbs: () => <div data-testid="breadcrumbs" />,
}));

jest.mock("@/components/utility-components/protected-route", () => ({
  __esModule: true,
  default: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

jest.mock("@heroui/react", () => ({
  Button: ({
    children,
    onClick,
    isDisabled,
    isLoading,
    type,
  }: {
    children?: ReactNode;
    onClick?: () => void;
    isDisabled?: boolean;
    isLoading?: boolean;
    type?: "button" | "submit" | "reset";
  }) => (
    <button
      disabled={isDisabled || isLoading}
      onClick={onClick}
      type={type || "button"}
    >
      {children}
    </button>
  ),
  Input: ({
    value,
    onValueChange,
    label,
    isDisabled,
    type,
    name,
    autoComplete,
  }: {
    value?: string;
    onValueChange?: (val: string) => void;
    label: string;
    isDisabled?: boolean;
    type?: string;
    name?: string;
    autoComplete?: string;
  }) => (
    <label>
      {label}
      <input
        aria-label={label}
        disabled={isDisabled}
        type={type || "text"}
        name={name}
        autoComplete={autoComplete}
        value={value}
        onChange={(event) => onValueChange?.(event.target.value)}
      />
    </label>
  ),
  Card: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  CardHeader: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  CardBody: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Spinner: () => <div role="status">Loading spinner</div>,
}));

const VALID_NWC_URL = `nostr+walletconnect://${"a".repeat(64)}?relay=wss://relay.example.com&secret=${"b".repeat(64)}`;

describe("NWCSettingsPage", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockEnable.mockResolvedValue(undefined);
    mockGetBalance.mockResolvedValue({ balance: 250000 });
  });

  it("reads node.alias, fetches balance for getBalance, and omits empty methods", async () => {
    render(
      <NWCContext.Provider
        value={{
          nwcString: VALID_NWC_URL,
          legacyNWCString: null,
          nwcInfo: {
            node: { alias: "Alby Hub" },
            methods: ["payKeysend", "sendPayment", undefined, "", "getBalance"],
          },
          hasStoredConnection: true,
          hasLegacyConnection: false,
          isUnlocked: true,
        }}
      >
        <NWCSettingsPage />
      </NWCContext.Provider>
    );

    expect(screen.getByText("Connected Wallet: Alby Hub")).toBeInTheDocument();
    expect(
      screen.getByText("Supports: payKeysend, sendPayment, getBalance")
    ).toBeInTheDocument();

    await waitFor(() => {
      expect(mockGetBalance).toHaveBeenCalledTimes(1);
      expect(screen.getByText("Balance: 250 sats")).toBeInTheDocument();
    });
  });

  it("shows locked message instead of a spinner when locked", () => {
    render(
      <NWCContext.Provider
        value={{
          nwcString: null,
          legacyNWCString: null,
          nwcInfo: {
            node: { alias: "My Wallet" },
            methods: ["getBalance", "get_balance"],
          },
          hasStoredConnection: true,
          hasLegacyConnection: false,
          isUnlocked: false,
        }}
      >
        <NWCSettingsPage />
      </NWCContext.Provider>
    );

    expect(
      screen.getByText("Balance: Unlock wallet to view")
    ).toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(mockGetBalance).not.toHaveBeenCalled();
  });

  it("stops the spinner and renders an error message when balance fetch fails", async () => {
    mockGetBalance.mockRejectedValueOnce(new Error("Relay timeout"));

    render(
      <NWCContext.Provider
        value={{
          nwcString: VALID_NWC_URL,
          legacyNWCString: null,
          nwcInfo: {
            alias: "Mutiny",
            methods: ["getBalance"],
          },
          hasStoredConnection: true,
          hasLegacyConnection: false,
          isUnlocked: true,
        }}
      >
        <NWCSettingsPage />
      </NWCContext.Provider>
    );

    await waitFor(() => {
      expect(screen.getByText("Unable to fetch balance.")).toBeInTheDocument();
    });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("renders Not available when wallet does not support balance queries", async () => {
    render(
      <NWCContext.Provider
        value={{
          nwcString: VALID_NWC_URL,
          legacyNWCString: null,
          nwcInfo: {
            node: { alias: "PayOnly" },
            methods: ["sendPayment"],
          },
          hasStoredConnection: true,
          hasLegacyConnection: false,
          isUnlocked: true,
        }}
      >
        <NWCSettingsPage />
      </NWCContext.Provider>
    );

    expect(screen.getByText("Balance: Not available")).toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(mockGetBalance).not.toHaveBeenCalled();
  });

  it("fetches balance after saving a new WebLN getBalance connection", async () => {
    const saveConnection = jest.fn().mockResolvedValue(undefined);
    mockGetInfo.mockResolvedValueOnce({
      node: { alias: "CoinOS" },
      methods: ["sendPayment", undefined, "getBalance"],
    });

    render(
      <NWCContext.Provider
        value={{
          nwcString: null,
          legacyNWCString: null,
          nwcInfo: null,
          hasStoredConnection: false,
          hasLegacyConnection: false,
          isUnlocked: false,
          saveConnection,
        }}
      >
        <NWCSettingsPage />
      </NWCContext.Provider>
    );

    fireEvent.change(screen.getByLabelText("Nostr Wallet Connect String"), {
      target: { value: VALID_NWC_URL },
    });
    fireEvent.change(screen.getByLabelText("Wallet Passphrase"), {
      target: { value: "secret-pass" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save Connection" }));

    await waitFor(() => {
      expect(saveConnection).toHaveBeenCalledTimes(1);
      expect(mockGetBalance).toHaveBeenCalledTimes(1);
      expect(screen.getByText("Connected Wallet: CoinOS")).toBeInTheDocument();
      expect(screen.getByText("Balance: 250 sats")).toBeInTheDocument();
      expect(
        screen.getByText("Supports: sendPayment, getBalance")
      ).toBeInTheDocument();
    });
  });

  it("marks NWC connection string and passphrase fields against credential autofill", () => {
    render(
      <NWCContext.Provider
        value={{
          nwcString: null,
          legacyNWCString: null,
          nwcInfo: null,
          hasStoredConnection: false,
          hasLegacyConnection: false,
          isUnlocked: false,
        }}
      >
        <NWCSettingsPage />
      </NWCContext.Provider>
    );

    const nwcInput = screen.getByLabelText("Nostr Wallet Connect String");
    const passphraseInput = screen.getByLabelText("Wallet Passphrase");

    expect(nwcInput).toHaveAttribute("type", "password");
    expect(nwcInput).toHaveAttribute("name", "nwc-connection-string");
    expect(nwcInput).toHaveAttribute("autocomplete", "off");
    expect(passphraseInput).toHaveAttribute("name", "nwc-wallet-passphrase");
    expect(passphraseInput).toHaveAttribute("autocomplete", "new-password");
  });
});
