import React from "react";
import { render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom";
import userEvent from "@testing-library/user-event";
import SendButton from "../send-button";
import {
  NostrContext,
  SignerContext,
} from "@/components/utility-components/nostr-context-provider";
import { CashuWalletContext } from "@/utils/context/context";
import {
  Wallet as CashuWallet,
  getEncodedToken,
  type Proof,
} from "@cashu/cashu-ts";
import {
  getStoredMints,
  getLocalStorageData,
  publishProofEvent,
} from "@/utils/nostr/nostr-helper-functions";
import { NostrNIP46Signer } from "@/utils/nostr/signers/nostr-nip46-signer";
import { NostrManager } from "@/utils/nostr/nostr-manager";
import { ChallengeHandler } from "@/utils/nostr/signers/nostr-signer";
import {
  getPendingWalletSwaps,
  recordPendingWalletSwap,
} from "@/utils/cashu/pending-wallet-swaps";
import { STORAGE_KEYS } from "@/utils/storage";

jest.setTimeout(20000);

jest.mock("@cashu/cashu-ts", () => ({
  ...jest.requireActual("@cashu/cashu-ts"),
  Wallet: jest.fn(),
  getEncodedToken: jest.fn(),
  Mint: jest.fn().mockImplementation(() => ({})),
}));
jest.mock("@/utils/nostr/nostr-helper-functions");
jest.mock("@/utils/nostr/signers/nostr-nip46-signer");
jest.mock("@/utils/nostr/nostr-manager");

const MockedNostrNIP46Signer = NostrNIP46Signer as jest.MockedClass<
  typeof NostrNIP46Signer
>;
const MockedNostrManager = NostrManager as jest.MockedClass<
  typeof NostrManager
>;

const mockChallengeHandler: jest.MockedFunction<ChallengeHandler> = jest
  .fn()
  .mockResolvedValue({ res: "response", remind: false });

jest.mock("@heroicons/react/24/outline", () => ({
  ArrowUpTrayIcon: () => <div data-testid="arrow-up-icon" />,
  ClipboardIcon: () => <div data-testid="clipboard-icon" />,
  CheckIcon: () => <div data-testid="check-icon" />,
  CheckCircleIcon: () => <div data-testid="check-circle-icon" />,
  InformationCircleIcon: () => <div data-testid="info-icon" />,
  XCircleIcon: () => <div data-testid="x-circle-icon" />,
}));

const mockGetLocalStorageData = getLocalStorageData as jest.Mock;
const mockGetStoredMints = getStoredMints as jest.Mock;
const mockPublishProofEvent = publishProofEvent as jest.Mock;
const mockGetEncodedToken = getEncodedToken as jest.Mock;
const MockCashuWallet = CashuWallet as jest.Mock;

const mockSigner = {
  getPublicKey: jest.fn().mockResolvedValue("mock-pubkey"),
  getPubKey: jest.fn().mockResolvedValue("mock-pubkey"),
  sign: jest.fn(),
  encrypt: jest.fn(),
  decrypt: jest.fn(),
  nip04: {
    encrypt: jest.fn(),
    decrypt: jest.fn(),
  },
  nip44: {
    encrypt: jest.fn(),
    decrypt: jest.fn(),
  },
  connect: jest.fn(),
  close: jest.fn(),
  toJSON: jest.fn(),
};

const mockNostr = new MockedNostrManager();
const mockWalletContext = {
  proofEvents: [{ id: "event1", proofs: [{ id: "keyset_id_1", C: "C1" }] }],
  cashuMints: [],
  cashuProofs: [],
  isLoading: false,
};

const renderWithProviders = (
  ui: React.ReactElement,
  {
    signer = mockSigner as any,
    nostr = mockNostr as any,
    walletContext = mockWalletContext,
  } = {}
) => {
  return render(
    <NostrContext.Provider value={{ nostr } as any}>
      <SignerContext.Provider value={{ signer } as any}>
        <CashuWalletContext.Provider value={walletContext as any}>
          {ui}
        </CashuWalletContext.Provider>
      </SignerContext.Provider>
    </NostrContext.Provider>
  );
};

describe("SendButton", () => {
  let setItemSpy: jest.SpyInstance;
  let mockSend: jest.Mock;
  let mockCheckProofsStates: jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    jest.spyOn(Date, "now").mockImplementation(() => 1758309680000);

    mockSend = jest.fn();
    mockCheckProofsStates = jest.fn();
    MockCashuWallet.mockImplementation(() => ({
      loadMint: jest.fn().mockResolvedValue(undefined),
      keyChain: {
        getKeysets: jest.fn().mockResolvedValue([{ id: "keyset_id_1" }]),
      },
      send: mockSend,
      checkProofsStates: mockCheckProofsStates,
    }));

    setItemSpy = jest.spyOn(Storage.prototype, "setItem");
    localStorage.setItem(
      "mints",
      JSON.stringify(["https://legend.lnbits.com/cashu/api/v1/4_sadf7asdf78"])
    );
    localStorage.setItem(
      "tokens",
      JSON.stringify([{ id: "keyset_id_1", amount: 1000, C: "C1" }])
    );

    mockPublishProofEvent.mockResolvedValue(undefined);
    mockGetLocalStorageData.mockReturnValue({
      mints: ["https://legend.lnbits.com/cashu/api/v1/4_sadf7asdf78"],
      tokens: [{ id: "keyset_id_1", amount: 1000, C: "C1" }],
      history: [],
    });
    mockGetStoredMints.mockReturnValue([
      "https://legend.lnbits.com/cashu/api/v1/4_sadf7asdf78",
    ]);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: jest.fn().mockResolvedValue(undefined) },
      writable: true,
    });
  });

  afterEach(() => {
    setItemSpy.mockRestore();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  test("renders button and handles modal open/close", async () => {
    renderWithProviders(<SendButton />);
    await userEvent.click(screen.getByRole("button", { name: /Send/i }));
    const modal = await screen.findByRole("dialog");
    await userEvent.click(
      within(modal).getByRole("button", { name: /Cancel/i })
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
  });

  test("shows validation errors for invalid input", async () => {
    renderWithProviders(<SendButton />);
    await userEvent.click(screen.getByRole("button", { name: /Send/i }));
    const modal = await screen.findByRole("dialog");
    await userEvent.click(within(modal).getByRole("button", { name: /Send/i }));
    expect(
      await within(modal).findByText("A whole number is required.")
    ).toBeVisible();
  });

  test("handles a successful send transaction", async () => {
    const mockSendResult = {
      keep: [{ id: "keyset_id_1", amount: 900 }],
      send: [{ id: "keyset_id_1", amount: 100 }],
    };
    mockSend.mockResolvedValue(mockSendResult);
    mockGetEncodedToken.mockReturnValue("cashuA_mock_token");

    renderWithProviders(<SendButton />);
    await userEvent.click(screen.getByRole("button", { name: /Send/i }));
    const modal = await screen.findByRole("dialog");
    await userEvent.type(
      within(modal).getByLabelText(/Token amount in sats/i),
      "100"
    );
    await userEvent.click(within(modal).getByRole("button", { name: /Send/i }));

    await screen.findByText("New token string is ready to be copied and sent!");

    const historyCall = setItemSpy.mock.calls.find(
      (call) => call[0] === "history"
    );
    expect(historyCall).toBeDefined();
    const historyData = JSON.parse(historyCall![1]);
    expect(historyData[0]).toMatchObject({
      type: 2,
      amount: 100,
    });
  });

  test("handles send with no change proofs", async () => {
    const mockSendResult = {
      keep: [],
      send: [{ id: "keyset_id_1", amount: 100 }],
    };
    mockSend.mockResolvedValue(mockSendResult);
    mockGetEncodedToken.mockReturnValue("cashuA_mock_token_no_change");

    renderWithProviders(<SendButton />);
    await userEvent.click(screen.getByRole("button", { name: /Send/i }));
    const modal = await screen.findByRole("dialog");
    await userEvent.type(
      within(modal).getByLabelText(/Token amount in sats/i),
      "100"
    );
    await userEvent.click(within(modal).getByRole("button", { name: /Send/i }));

    await screen.findByText("New token string is ready to be copied and sent!");
    expect(mockPublishProofEvent).toHaveBeenCalledWith(
      mockNostr,
      mockSigner,
      "https://legend.lnbits.com/cashu/api/v1/4_sadf7asdf78",
      [],
      "out",
      "100",
      expect.any(Array)
    );
  });

  test("handles input validation for non-numeric values", async () => {
    renderWithProviders(<SendButton />);
    await userEvent.click(screen.getByRole("button", { name: /Send/i }));
    const modal = await screen.findByRole("dialog");
    const input = within(modal).getByLabelText(/Token amount in sats/i);

    await userEvent.type(input, "abc");
    await userEvent.click(within(modal).getByRole("button", { name: /Send/i }));

    expect(
      await within(modal).findByText("Please enter a whole number.")
    ).toBeVisible();
  });

  test("handles input validation for values exceeding max length", async () => {
    renderWithProviders(<SendButton />);
    await userEvent.click(screen.getByRole("button", { name: /Send/i }));
    const modal = await screen.findByRole("dialog");
    const input = within(modal).getByLabelText(/Token amount in sats/i);

    const longString = "1".repeat(501);
    await userEvent.type(input, longString);
    await userEvent.click(within(modal).getByRole("button", { name: /Send/i }));

    expect(
      await within(modal).findByText("This input exceed maxLength of 500.")
    ).toBeVisible();
  });

  test("resets form and states when modal is toggled", async () => {
    mockSend.mockRejectedValue(new Error("Insufficient funds"));

    renderWithProviders(<SendButton />);
    await userEvent.click(screen.getByRole("button", { name: /Send/i }));
    let modal = await screen.findByRole("dialog");
    await userEvent.type(
      within(modal).getByLabelText(/Token amount in sats/i),
      "2000"
    );
    await userEvent.click(within(modal).getByRole("button", { name: /Send/i }));

    expect(await screen.findByText("Send failed!")).toBeVisible();

    await userEvent.click(
      within(modal).getByRole("button", { name: /Cancel/i })
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    await userEvent.click(screen.getByRole("button", { name: /Send/i }));
    modal = await screen.findByRole("dialog");

    expect(within(modal).getByLabelText(/Token amount in sats/i)).toHaveValue(
      ""
    );
    expect(screen.queryByText("Send failed!")).not.toBeInTheDocument();
  });

  test("handles tokens with different keyset IDs", async () => {
    localStorage.setItem(
      "tokens",
      JSON.stringify([
        { id: "keyset_id_1", amount: 500, C: "C1" },
        { id: "keyset_id_2", amount: 300, C: "C2" },
        { id: "keyset_id_3", amount: 200, C: "C3" },
      ])
    );
    mockGetLocalStorageData.mockReturnValue({
      mints: ["https://legend.lnbits.com/cashu/api/v1/4_sadf7asdf78"],
      tokens: [
        { id: "keyset_id_1", amount: 500, C: "C1" },
        { id: "keyset_id_2", amount: 300, C: "C2" },
        { id: "keyset_id_3", amount: 200, C: "C3" },
      ],
      history: [],
    });

    MockCashuWallet.mockImplementation(() => ({
      loadMint: jest.fn().mockResolvedValue(undefined),
      keyChain: {
        getKeysets: jest
          .fn()
          .mockResolvedValue([{ id: "keyset_id_1" }, { id: "keyset_id_2" }]),
      },
      send: jest.fn().mockResolvedValue({
        keep: [{ id: "keyset_id_1", amount: 400 }],
        send: [{ id: "keyset_id_1", amount: 100 }],
      }),
    }));

    mockGetEncodedToken.mockReturnValue("cashuA_filtered_token");

    renderWithProviders(<SendButton />);
    await userEvent.click(screen.getByRole("button", { name: /Send/i }));
    const modal = await screen.findByRole("dialog");
    await userEvent.type(
      within(modal).getByLabelText(/Token amount in sats/i),
      "100"
    );
    await userEvent.click(within(modal).getByRole("button", { name: /Send/i }));

    await screen.findByText("New token string is ready to be copied and sent!");

    // Verify that tokens are filtered and stored correctly
    // Should include the remaining proof with keyset_id_3 plus the change proof
    expect(localStorage.setItem).toHaveBeenCalledWith(
      "tokens",
      expect.stringContaining("keyset_id_3")
    );
  });

  test("handles a failed send transaction", async () => {
    mockSend.mockRejectedValue(new Error("Insufficient funds"));

    renderWithProviders(<SendButton />);
    await userEvent.click(screen.getByRole("button", { name: /Send/i }));
    const modal = await screen.findByRole("dialog");
    await userEvent.type(
      within(modal).getByLabelText(/Token amount in sats/i),
      "2000"
    );
    await userEvent.click(within(modal).getByRole("button", { name: /Send/i }));

    expect(await screen.findByText("Send failed!")).toBeVisible();
    expect(
      screen.getByText(/You don't have enough funds to send/)
    ).toBeVisible();
  });

  test("shows NIP-46 info when using a bunker signer", async () => {
    const nip46Signer = new MockedNostrNIP46Signer(
      { bunker: "bunker://dummy" },
      mockChallengeHandler
    );
    renderWithProviders(<SendButton />, { signer: nip46Signer });
    await userEvent.click(screen.getByRole("button", { name: /Send/i }));

    expect(
      await screen.findByText(/If the token is taking a while to be generated/i)
    ).toBeInTheDocument();
  });

  test("handles send to nostr contact", async () => {
    const mockSendResult = {
      keep: [{ id: "keyset_id_1", amount: 900 }],
      send: [{ id: "keyset_id_1", amount: 100 }],
    };
    mockSend.mockResolvedValue(mockSendResult);
    mockGetEncodedToken.mockReturnValue("cashuA_mock_token_nostr");

    const nip46Signer = new MockedNostrNIP46Signer(
      { bunker: "bunker://dummy" },
      mockChallengeHandler
    );
    renderWithProviders(<SendButton />, { signer: nip46Signer });
    await userEvent.click(screen.getByRole("button", { name: /Send/i }));
    const modal = await screen.findByRole("dialog");
    await userEvent.type(
      within(modal).getByLabelText(/Token amount in sats/i),
      "100"
    );
    await userEvent.click(within(modal).getByRole("button", { name: /Send/i }));

    await screen.findByText("New token string is ready to be copied and sent!");
  });

  test("preserves concurrent same-mint proofs and history added while send swap is in flight", async () => {
    localStorage.setItem(
      "tokens",
      JSON.stringify([
        { id: "keyset_id_1", amount: 1000, secret: "spent_secret", C: "C1" },
      ])
    );
    localStorage.setItem("history", JSON.stringify([]));

    const concurrentProof = {
      id: "keyset_id_1",
      amount: 250,
      secret: "concurrent_same_mint_secret",
      C: "C_concurrent",
    };
    const concurrentHistory = { type: 3, amount: 250, date: 1700000000 };

    mockSend.mockImplementation(async () => {
      const current = JSON.parse(localStorage.getItem("tokens") || "[]");
      localStorage.setItem(
        "tokens",
        JSON.stringify([...current, concurrentProof])
      );
      localStorage.setItem("history", JSON.stringify([concurrentHistory]));
      return {
        keep: [{ id: "keyset_id_1", amount: 900, secret: "keep_secret" }],
        send: [{ id: "keyset_id_1", amount: 100, secret: "send_secret" }],
      };
    });
    mockGetEncodedToken.mockReturnValue("cashuA_concurrent_send");

    renderWithProviders(<SendButton />);
    await userEvent.click(screen.getByRole("button", { name: /Send/i }));
    const modal = await screen.findByRole("dialog");
    await userEvent.type(
      within(modal).getByLabelText(/Token amount in sats/i),
      "100"
    );
    await userEvent.click(within(modal).getByRole("button", { name: /Send/i }));

    await screen.findByText("New token string is ready to be copied and sent!");

    const savedTokens = JSON.parse(localStorage.getItem("tokens") || "[]");
    expect(savedTokens).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ secret: "concurrent_same_mint_secret" }),
        expect.objectContaining({ secret: "keep_secret" }),
      ])
    );
    expect(savedTokens).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ secret: "spent_secret" }),
      ])
    );

    const savedHistory = JSON.parse(localStorage.getItem("history") || "[]");
    expect(savedHistory).toHaveLength(2);
    expect(savedHistory).toEqual(
      expect.arrayContaining([
        expect.objectContaining(concurrentHistory),
        expect.objectContaining({ type: 2, amount: 100 }),
      ])
    );
  });

  test("handles missing active mint gracefully without sending", async () => {
    mockGetStoredMints.mockReturnValue([]);

    renderWithProviders(<SendButton />);
    await userEvent.click(screen.getByRole("button", { name: /Send/i }));
    const modal = await screen.findByRole("dialog");
    await userEvent.type(
      within(modal).getByLabelText(/Token amount in sats/i),
      "100"
    );
    await userEvent.click(within(modal).getByRole("button", { name: /Send/i }));

    expect(await screen.findByText("Send failed!")).toBeVisible();
    expect(mockSend).not.toHaveBeenCalled();
  });

  test("prevents concurrent double-submits and blocks closing while send is in flight", async () => {
    let resolveSend!: (value: { keep: any[]; send: any[] }) => void;
    mockSend.mockReturnValue(
      new Promise((resolve) => {
        resolveSend = resolve;
      })
    );
    mockGetEncodedToken.mockReturnValue("cashuA_single_send");

    renderWithProviders(<SendButton />);
    await userEvent.click(screen.getByRole("button", { name: /Send/i }));
    const modal = await screen.findByRole("dialog");
    await userEvent.type(
      within(modal).getByLabelText(/Token amount in sats/i),
      "100"
    );

    const submitButton = within(modal).getByRole("button", { name: /Send/i });
    const cancelButton = within(modal).getByRole("button", { name: /Cancel/i });

    await userEvent.click(submitButton);
    await waitFor(() => {
      expect(mockSend).toHaveBeenCalledTimes(1);
    });

    expect(submitButton).toBeDisabled();
    expect(cancelButton).toBeDisabled();

    // Attempt a second submit and cancel while swap is still in flight
    await userEvent.click(submitButton);
    await userEvent.click(cancelButton);
    expect(mockSend).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    resolveSend({
      keep: [{ id: "keyset_id_1", amount: 900, secret: "k1" }],
      send: [{ id: "keyset_id_1", amount: 100, secret: "s1" }],
    });

    await screen.findByText("New token string is ready to be copied and sent!");
  });

  test("quarantines unknown swap proofs before removing from TOKENS and preserves concurrent same-mint proofs", async () => {
    const spentCandidate = {
      id: "keyset_id_1",
      amount: 1000,
      secret: "ambiguous_secret",
      C: "C1",
    };
    const concurrentProof = {
      id: "keyset_id_1",
      amount: 300,
      secret: "concurrent_secret",
      C: "C_concurrent",
    };
    localStorage.setItem("tokens", JSON.stringify([spentCandidate]));

    mockSend.mockImplementation(async () => {
      const current = JSON.parse(localStorage.getItem("tokens") || "[]");
      localStorage.setItem(
        "tokens",
        JSON.stringify([...current, concurrentProof])
      );
      throw new Error("Gateway timeout");
    });
    mockCheckProofsStates.mockResolvedValue([{ state: "SPENT" }]);

    renderWithProviders(<SendButton />);
    await userEvent.click(screen.getByRole("button", { name: /Send/i }));
    const modal = await screen.findByRole("dialog");
    await userEvent.type(
      within(modal).getByLabelText(/Token amount in sats/i),
      "100"
    );
    await userEvent.click(within(modal).getByRole("button", { name: /Send/i }));

    expect(await screen.findByText("Send failed!")).toBeVisible();
    expect(
      screen.getByText(/Affected proofs have been safely quarantined/i)
    ).toBeVisible();

    const savedQuarantine = getPendingWalletSwaps({
      ownerPubkey: "mock-pubkey",
    });
    expect(savedQuarantine).toHaveLength(1);
    expect(savedQuarantine[0]!.quarantinedProofs).toEqual([spentCandidate]);

    const savedTokens = JSON.parse(localStorage.getItem("tokens") || "[]");
    expect(savedTokens).toEqual([concurrentProof]);
  });

  test("does not remove proofs from TOKENS if writing quarantine record fails", async () => {
    const originalSetItem = Storage.prototype.setItem;
    setItemSpy.mockImplementation(function (
      this: Storage,
      key: string,
      value: string
    ) {
      if (key === STORAGE_KEYS.PENDING_WALLET_SWAPS) {
        throw new Error("QuotaExceededError");
      }
      return originalSetItem.call(this, key, value);
    });

    mockSend.mockRejectedValue(new Error("Gateway timeout"));
    mockCheckProofsStates.mockResolvedValue([{ state: "SPENT" }]);

    renderWithProviders(<SendButton />);
    await userEvent.click(screen.getByRole("button", { name: /Send/i }));
    const modal = await screen.findByRole("dialog");
    await userEvent.type(
      within(modal).getByLabelText(/Token amount in sats/i),
      "100"
    );
    await userEvent.click(within(modal).getByRole("button", { name: /Send/i }));

    expect(await screen.findByText("Send failed!")).toBeVisible();
    expect(JSON.parse(localStorage.getItem("tokens") || "[]")).toEqual([
      { id: "keyset_id_1", amount: 1000, C: "C1" },
    ]);
  });

  test("preserves TOKENS on unswapped transient mint errors with non-balance messaging", async () => {
    mockSend.mockRejectedValue(new Error("Mint temporarily unreachable"));
    mockCheckProofsStates.mockResolvedValue([{ state: "UNSPENT" }]);

    renderWithProviders(<SendButton />);
    await userEvent.click(screen.getByRole("button", { name: /Send/i }));
    const modal = await screen.findByRole("dialog");
    await userEvent.type(
      within(modal).getByLabelText(/Token amount in sats/i),
      "100"
    );
    await userEvent.click(within(modal).getByRole("button", { name: /Send/i }));

    expect(await screen.findByText("Send failed!")).toBeVisible();
    expect(
      screen.queryByText(/You don't have enough funds to send/i)
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(/Swap failed; inputs confirmed UNSPENT on mint/i)
    ).toBeVisible();
    expect(JSON.parse(localStorage.getItem("tokens") || "[]")).toEqual([
      { id: "keyset_id_1", amount: 1000, C: "C1" },
    ]);
    expect(getPendingWalletSwaps()).toEqual([]);
  });

  test("reconciles UNSPENT quarantined proofs when Send modal opens and surfaces recovery notice", async () => {
    const quarantinedProof = {
      id: "keyset_id_1",
      amount: 400,
      secret: "reopen_secret",
      C: "C_reopen",
    } as unknown as Proof;
    localStorage.setItem("tokens", JSON.stringify([]));
    recordPendingWalletSwap({
      mintUrl: "https://legend.lnbits.com/cashu/api/v1/4_sadf7asdf78",
      amount: 400,
      ownerPubkey: "mock-pubkey",
      quarantinedProofs: [quarantinedProof],
      errorMessage: "unknown",
    });
    mockCheckProofsStates.mockResolvedValue([{ state: "UNSPENT" }]);

    renderWithProviders(<SendButton />);
    await userEvent.click(screen.getByRole("button", { name: /Send/i }));

    expect(
      await screen.findByText(
        "Recovered 1 unspent proof(s) from an interrupted send."
      )
    ).toBeVisible();
    expect(JSON.parse(localStorage.getItem("tokens") || "[]")).toEqual([
      quarantinedProof,
    ]);
    expect(getPendingWalletSwaps()).toEqual([]);
  });

  test("does not show Send failed when publishProofEvent rejects after swap succeeds", async () => {
    const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});
    mockSend.mockResolvedValue({
      keep: [{ id: "keyset_id_1", amount: 900, secret: "keep_rel" }],
      send: [{ id: "keyset_id_1", amount: 100, secret: "send_rel" }],
    });
    mockGetEncodedToken.mockReturnValue("cashuA_publish_fail_ok");
    mockPublishProofEvent.mockRejectedValue(new Error("relays unreachable"));

    renderWithProviders(<SendButton />);
    await userEvent.click(screen.getByRole("button", { name: /Send/i }));
    const modal = await screen.findByRole("dialog");
    await userEvent.type(
      within(modal).getByLabelText(/Token amount in sats/i),
      "100"
    );
    await userEvent.click(within(modal).getByRole("button", { name: /Send/i }));

    await screen.findByText("New token string is ready to be copied and sent!");
    expect(screen.getByText("cashuA_publish_fail_ok")).toBeVisible();
    expect(screen.queryByText("Send failed!")).not.toBeInTheDocument();
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining("proof event publish failed"),
      expect.any(Error)
    );
    warnSpy.mockRestore();
  });

  test("only quarantines swap inputs when wallet has more proofs than the swap needs", async () => {
    const bigProof = {
      id: "keyset_id_1",
      amount: 1000,
      secret: "unselected_big",
      C: "C_big",
    };
    const medProof = {
      id: "keyset_id_1",
      amount: 500,
      secret: "unselected_med",
      C: "C_med",
    };
    const smallProof = {
      id: "keyset_id_1",
      amount: 10,
      secret: "selected_small",
      C: "C_small",
    };
    localStorage.setItem(
      "tokens",
      JSON.stringify([bigProof, medProof, smallProof])
    );

    const mockPrepareSwapToSend = jest.fn().mockResolvedValue({
      amount: 10,
      fees: 0,
      keysetId: "keyset_id_1",
      inputs: [smallProof],
      keepOutputs: [],
      sendOutputs: [],
      unselectedProofs: [bigProof, medProof],
    });
    const mockCompleteSwap = jest
      .fn()
      .mockRejectedValue(new Error("Gateway timeout"));

    MockCashuWallet.mockImplementation(() => ({
      loadMint: jest.fn().mockResolvedValue(undefined),
      keyChain: {
        getKeysets: jest.fn().mockResolvedValue([{ id: "keyset_id_1" }]),
      },
      prepareSwapToSend: mockPrepareSwapToSend,
      completeSwap: mockCompleteSwap,
      checkProofsStates: jest.fn().mockResolvedValue([{ state: "SPENT" }]),
    }));

    renderWithProviders(<SendButton />);
    await userEvent.click(screen.getByRole("button", { name: /Send/i }));
    const modal = await screen.findByRole("dialog");
    await userEvent.type(
      within(modal).getByLabelText(/Token amount in sats/i),
      "10"
    );
    await userEvent.click(within(modal).getByRole("button", { name: /Send/i }));

    expect(await screen.findByText("Send failed!")).toBeVisible();
    expect(
      screen.getByText(
        /Affected proofs have been safely quarantined \(10 sats\)/i
      )
    ).toBeVisible();

    const savedQuarantine = getPendingWalletSwaps({
      ownerPubkey: "mock-pubkey",
    });
    expect(savedQuarantine).toHaveLength(1);
    expect(savedQuarantine[0]!.quarantinedProofs).toEqual([smallProof]);

    const savedTokens = JSON.parse(localStorage.getItem("tokens") || "[]");
    expect(savedTokens).toEqual([bigProof, medProof]);
  });

  test("does not quarantine wallet when user enters more than available balance and mint check would fail", async () => {
    const checkStates = jest
      .fn()
      .mockRejectedValue(new Error("mint unreachable"));
    MockCashuWallet.mockImplementation(() => ({
      loadMint: jest.fn().mockResolvedValue(undefined),
      keyChain: {
        getKeysets: jest.fn().mockResolvedValue([{ id: "keyset_id_1" }]),
      },
      prepareSwapToSend: jest
        .fn()
        .mockRejectedValue(new Error("Not enough funds available to send")),
      completeSwap: jest.fn(),
      checkProofsStates: checkStates,
    }));

    renderWithProviders(<SendButton />);
    await userEvent.click(screen.getByRole("button", { name: /Send/i }));
    const modal = await screen.findByRole("dialog");
    await userEvent.type(
      within(modal).getByLabelText(/Token amount in sats/i),
      "99999"
    );
    await userEvent.click(within(modal).getByRole("button", { name: /Send/i }));

    expect(await screen.findByText("Send failed!")).toBeVisible();
    expect(
      screen.getByText(/You don't have enough funds to send/i)
    ).toBeVisible();
    expect(checkStates).not.toHaveBeenCalled();
    expect(getPendingWalletSwaps()).toEqual([]);
    expect(JSON.parse(localStorage.getItem("tokens") || "[]")).toEqual([
      { id: "keyset_id_1", amount: 1000, C: "C1" },
    ]);
  });
});
