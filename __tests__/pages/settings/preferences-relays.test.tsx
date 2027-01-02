import React from "react";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import "@testing-library/jest-dom";
import { Relay } from "nostr-tools";
import PreferencesPage from "@/pages/settings/preferences";
import { saveRelayLists, saveWalletMints } from "@/utils/nostr/save-settings";

// ── Module mocks ──────────────────────────────────────────────────────────────

jest.mock("nostr-tools", () => ({
  Relay: { connect: jest.fn() },
}));

jest.mock("@heroui/react", () => {
  const React = require("react");
  return {
    Modal: ({ isOpen, children }: any) =>
      isOpen ? React.createElement("div", { role: "dialog" }, children) : null,
    ModalContent: ({ children }: any) =>
      React.createElement(
        React.Fragment,
        null,
        typeof children === "function" ? children(() => {}) : children
      ),
    ModalHeader: ({ children }: any) =>
      React.createElement("h2", null, children),
    ModalBody: ({ children }: any) =>
      React.createElement("div", null, children),
    ModalFooter: ({ children }: any) =>
      React.createElement("div", null, children),
    Button: ({ children, onClick, type, ...props }: any) =>
      React.createElement(
        "button",
        {
          onClick,
          type: type ?? "button",
          disabled: props.isDisabled || props.isLoading,
          "aria-label": props["aria-label"],
        },
        children
      ),
    Textarea: ({
      value,
      onChange,
      onBlur,
      onKeyDown,
      placeholder,
      isInvalid,
      errorMessage,
    }: any) =>
      React.createElement(
        "div",
        null,
        React.createElement("textarea", {
          placeholder,
          value: value ?? "",
          onChange,
          onBlur,
          onKeyDown,
        }),
        isInvalid && errorMessage
          ? React.createElement("span", null, errorMessage)
          : null
      ),
    Radio: ({ children }: any) => React.createElement("label", null, children),
    RadioGroup: ({ children }: any) =>
      React.createElement("div", null, children),
  };
});

jest.mock("@heroicons/react/24/outline", () => ({
  InformationCircleIcon: () => null,
  MinusCircleIcon: () => null,
}));

jest.mock("next-themes", () => ({
  useTheme: () => ({ theme: "light", setTheme: jest.fn() }),
}));

jest.mock("@/utils/nostr/nostr-helper-functions", () => ({
  getStoredBlossomServers: jest.fn().mockReturnValue([]),
  getStoredMints: jest.fn().mockReturnValue([]),
  getStoredRelays: jest.fn().mockReturnValue(["wss://shared.example"]),
  getStoredReadRelays: jest.fn().mockReturnValue(["wss://read.example"]),
  getStoredWriteRelays: jest.fn().mockReturnValue(["wss://write.example"]),
  saveAddress: jest.fn(),
  deleteAddress: jest.fn(),
  getSavedAddresses: jest.fn().mockReturnValue([]),
}));

jest.mock("@/utils/nostr/save-settings", () => ({
  saveBlossomServers: jest.fn(),
  saveRelayLists: jest.fn(),
  saveWalletMints: jest.fn(),
}));

jest.mock("@/components/utility-components/nostr-context-provider", () => {
  const React = require("react");
  return {
    NostrContext: React.createContext({ nostr: undefined }),
    SignerContext: React.createContext({ signer: undefined }),
  };
});

jest.mock("@/utils/context/context", () => {
  const React = require("react");
  return {
    CashuWalletContext: React.createContext({ cashuPrivkey: "wallet-key" }),
  };
});

jest.mock("@/components/utility-components/protected-route", () => ({
  __esModule: true,
  default: ({ children }: any) =>
    React.createElement(React.Fragment, null, children),
}));

jest.mock("@/components/settings/settings-bread-crumbs", () => ({
  SettingsBreadCrumbs: () => null,
}));

jest.mock("@/components/utility-components/shopstr-slider", () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock("@/components/utility-components/failure-modal", () => ({
  __esModule: true,
  default: ({ isOpen, bodyText }: any) =>
    isOpen ? React.createElement("div", { role: "alert" }, bodyText) : null,
}));

jest.mock("@/components/utility-components/edit-address-form", () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock("@/components/utility-components/saved-addresses-list", () => ({
  __esModule: true,
  default: () => null,
}));

// ── Helpers ───────────────────────────────────────────────────────────────────

const mockConnect = Relay.connect as jest.Mock;

// The three "Add Relay" buttons on the page, in order: Read/Write, Read Only,
// Write Only. Taken before any modal is open, so the modal's own submit
// button isn't included.
const openRelayModal = (section: "all" | "read" | "write") => {
  const index = { all: 0, read: 1, write: 2 }[section];
  const buttons = screen.getAllByRole("button", { name: "Add Relay" });
  expect(buttons).toHaveLength(3);
  fireEvent.click(buttons[index]!);
};

const submitRelay = (url: string) => {
  const dialog = screen.getByRole("dialog");
  fireEvent.change(within(dialog).getByPlaceholderText("wss://..."), {
    target: { value: url },
  });
  fireEvent.click(within(dialog).getByRole("button", { name: "Add Relay" }));
};

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("PreferencesPage relay management", () => {
  beforeEach(() => {
    mockConnect.mockReset();
    mockConnect.mockResolvedValue({ close: jest.fn() });
    (saveRelayLists as jest.Mock).mockReset();
    (saveWalletMints as jest.Mock)
      .mockReset()
      .mockImplementation(async (...args) => args[3]);
  });

  const loaded = {
    relayList: ["wss://shared.example"],
    readRelayList: ["wss://read.example"],
    writeRelayList: ["wss://write.example"],
  };
  const addRelayAndSave = async () => {
    render(<PreferencesPage />);
    openRelayModal("read");
    submitRelay("wss://added.example");
    fireEvent.click(
      (await screen.findAllByRole("button", { name: "Save" }))[0]!
    );
  };

  it("shows the saved lists, with the relays that were added elsewhere", async () => {
    (saveRelayLists as jest.Mock).mockResolvedValue({
      ...loaded,
      relayList: ["wss://elsewhere.example"],
    });
    await addRelayAndSave();

    expect(await screen.findByText("wss://elsewhere.example")).toBeVisible();
    expect(screen.queryByText("wss://shared.example")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect((saveRelayLists as jest.Mock).mock.calls[0].slice(2)).toEqual([
      {
        ...loaded,
        readRelayList: ["wss://read.example", "wss://added.example"],
      },
      loaded,
    ]);
  });

  it("keeps the mints locked when a relay save finishes first", async () => {
    const helpers = jest.requireMock("@/utils/nostr/nostr-helper-functions");
    helpers.getStoredMints.mockReturnValueOnce(["mint-a", "mint-b"]);
    let finishRelays!: (lists: typeof loaded) => void;
    (saveRelayLists as jest.Mock).mockReturnValue(
      new Promise((resolve) => (finishRelays = resolve))
    );
    (saveWalletMints as jest.Mock).mockReturnValue(new Promise(() => {}));
    await addRelayAndSave();
    expect(
      screen.getByRole("button", {
        name: "Delete read relay wss://read.example",
      })
    ).toBeDisabled();

    fireEvent.click(
      screen.getByRole("button", { name: "Set mint-b as active mint" })
    );
    finishRelays(loaded);

    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Save" })).toBeNull()
    );
    expect(
      screen.getByRole("button", { name: "Set mint-a as active mint" })
    ).toBeDisabled();
  });

  it("keeps the edits and the Save button when saving fails", async () => {
    jest.spyOn(console, "error").mockImplementationOnce(() => {});
    (saveRelayLists as jest.Mock).mockRejectedValue(new Error("rejected"));
    await addRelayAndSave();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Failed to save your relays!"
    );
    expect(screen.getByText("wss://added.example")).toBeVisible();
    expect(screen.getAllByRole("button", { name: "Save" })).not.toHaveLength(0);
  });

  it.each([
    ["all", "Add Read/Write Relay"],
    ["read", "Add Read Only Relay"],
    ["write", "Add Write Only Relay"],
  ] as const)(
    "opens a single Add Relay modal for the %s section",
    (section, heading) => {
      render(<PreferencesPage />);
      openRelayModal(section);

      expect(screen.getAllByRole("dialog")).toHaveLength(1);
      expect(
        screen.getByRole("heading", { name: heading })
      ).toBeInTheDocument();
    }
  );

  it("rejects a relay that is already in the Read Only list", async () => {
    render(<PreferencesPage />);
    openRelayModal("read");
    submitRelay("wss://read.example");

    expect(
      await screen.findByText("This relay is already in your Read Only relays.")
    ).toBeInTheDocument();
    expect(mockConnect).not.toHaveBeenCalled();
    // The modal stays open so the user can fix the URL, and the list is unchanged.
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(
      screen.getAllByText("wss://read.example", { selector: "div" })
    ).toHaveLength(1);
  });

  it("rejects a relay that is already in the Write Only list", async () => {
    render(<PreferencesPage />);
    openRelayModal("write");
    submitRelay("wss://write.example");

    expect(
      await screen.findByText(
        "This relay is already in your Write Only relays."
      )
    ).toBeInTheDocument();
    expect(mockConnect).not.toHaveBeenCalled();
  });

  it("adds a Read/Write relay to the Read Only list too", async () => {
    render(<PreferencesPage />);
    openRelayModal("read");
    submitRelay("wss://shared.example");

    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    );
    expect(mockConnect).toHaveBeenCalledWith("wss://shared.example");
    // Once in Read/Write Relays and once in Read Only Relays.
    expect(screen.getAllByText("wss://shared.example")).toHaveLength(2);
  });

  it("ignores surrounding whitespace when checking for duplicates", async () => {
    render(<PreferencesPage />);
    openRelayModal("write");
    submitRelay("wss://write.example  ");

    expect(
      await screen.findByText(
        "This relay is already in your Write Only relays."
      )
    ).toBeInTheDocument();
    expect(mockConnect).not.toHaveBeenCalled();
  });

  it("promotes secondary mints and Blossom servers and exposes accessible delete labels", async () => {
    const helpers = jest.requireMock(
      "@/utils/nostr/nostr-helper-functions"
    ) as {
      getStoredMints: jest.Mock;
      getStoredBlossomServers: jest.Mock;
    };
    helpers.getStoredMints.mockReturnValueOnce([
      "https://mint.first",
      "https://mint.second",
    ]);
    helpers.getStoredBlossomServers.mockReturnValueOnce([
      "https://blossom.first",
      "https://blossom.second",
    ]);

    render(<PreferencesPage />);

    expect(
      screen.getByRole("button", { name: "Delete mint https://mint.first" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: "Delete server https://blossom.first",
      })
    ).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", {
        name: "Set https://mint.second as active mint",
      })
    );
    expect(
      screen.queryByRole("button", {
        name: "Set https://mint.second as active mint",
      })
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: "Set https://mint.first as active mint",
      })
    ).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", {
        name: "Set https://blossom.second as primary server",
      })
    );
    expect(
      screen.queryByRole("button", {
        name: "Set https://blossom.second as primary server",
      })
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: "Set https://blossom.first as primary server",
      })
    ).toBeInTheDocument();
  });
});
