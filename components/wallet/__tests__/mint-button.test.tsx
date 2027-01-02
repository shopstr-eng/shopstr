import {
  render,
  screen,
  fireEvent,
  waitFor,
  act,
} from "@testing-library/react";
import "@testing-library/jest-dom";
import MintButton from "../mint-button";
import {
  NostrContext,
  SignerContext,
} from "@/components/utility-components/nostr-context-provider";
import { Mint as CashuMint, Wallet as CashuWallet } from "@cashu/cashu-ts";
import {
  CashuWalletContext,
  CashuWalletContextInterface,
} from "@/utils/context/context";
import {
  getPendingMintQuotes,
  onMintRecoveryRequest,
  removePendingMintQuote,
} from "@/utils/cashu/pending-mint-operations";
import * as NostrHelper from "@/utils/nostr/nostr-helper-functions";
import QRCode from "qrcode";

jest.mock("@cashu/cashu-ts", () => ({
  ...jest.requireActual("@cashu/cashu-ts"),
  Wallet: jest.fn(),
  Mint: jest.fn().mockImplementation(() => ({})),
}));
const mockCreateMintQuote = jest.fn();
const mockCheckMintQuote = jest.fn();
const mockMintProofs = jest.fn();
(CashuWallet as jest.Mock).mockImplementation(() => ({
  loadMint: jest.fn().mockResolvedValue(undefined),
  createMintQuoteBolt11: mockCreateMintQuote,
  checkMintQuoteBolt11: mockCheckMintQuote,
  mintProofsBolt11: mockMintProofs,
  getMintInfo: () => ({ isSupported: () => ({ supported: false }) }),
}));
(CashuMint as unknown as jest.Mock).mockImplementation(() => ({}));

jest.mock("@/utils/nostr/nostr-helper-functions", () => ({
  getLocalStorageData: jest.fn(),
  getStoredMints: jest.fn(),
  publishProofEvent: jest.fn(),
}));
const mockGetLocalStorageData = NostrHelper.getLocalStorageData as jest.Mock;
const mockGetStoredMints = NostrHelper.getStoredMints as jest.Mock;
const mockPublishProofEvent = NostrHelper.publishProofEvent as jest.Mock;

jest.mock("qrcode", () => ({
  toDataURL: jest.fn(),
}));
const mockToDataURL = QRCode.toDataURL as jest.Mock;

jest.mock("@/components/utility-components/failure-modal", () => ({
  __esModule: true,
  default: ({
    isOpen,
    bodyText,
    onClose,
  }: {
    isOpen: boolean;
    bodyText: string;
    onClose: () => void;
  }) =>
    isOpen ? (
      <div data-testid="failure-modal">
        <p>{bodyText}</p>
        <button onClick={onClose} data-testid="failure-modal-close">
          Close
        </button>
      </div>
    ) : null,
}));

jest.mock("@/components/utility-components/success-modal", () => ({
  __esModule: true,
  default: ({ isOpen, bodyText }: { isOpen: boolean; bodyText: string }) =>
    isOpen ? <div data-testid="success-modal">{bodyText}</div> : null,
}));

jest.mock("@heroicons/react/24/outline", () => ({
  BanknotesIcon: () => <div data-testid="banknotes-icon" />,
  ClipboardIcon: (props: any) => (
    <svg data-testid="clipboard-icon" {...props} />
  ),
  CheckIcon: () => <div data-testid="check-icon" />,
  InformationCircleIcon: () => <div data-testid="info-icon" />,
}));

jest.mock("@/utils/nostr/signers/nostr-nip46-signer", () => ({
  NostrNIP46Signer: jest.fn().mockImplementation(() => ({
    name: "NostrNIP46Signer",
  })),
}));

const mockSigner = { name: "mockSigner" };
const mockNostr = { relays: [] };
const mockLocalStorage = {
  mints: ["https://legend.lnbits.com/cashu/api/v1/4gr9Xcmz3e3g3pC1YyQ1e3"],
  tokens: [],
  history: [],
};

const withContexts = (
  customSigner: unknown,
  wallet?: Partial<CashuWalletContextInterface>
) => (
  <SignerContext.Provider
    value={{ signer: customSigner as any, setSigner: jest.fn() } as any}
  >
    <NostrContext.Provider
      value={{ nostr: mockNostr as any, setNostr: jest.fn() } as any}
    >
      <CashuWalletContext.Provider
        value={{
          proofEvents: [],
          cashuMints: [],
          cashuProofs: [],
          isLoading: false,
          ...wallet,
        }}
      >
        <MintButton />
      </CashuWalletContext.Provider>
    </NostrContext.Provider>
  </SignerContext.Provider>
);

const renderComponent = (
  customSigner: unknown = mockSigner,
  wallet?: Partial<CashuWalletContextInterface>
) => render(withContexts(customSigner, wallet));

const mockWebLN = {
  enable: jest.fn(),
  isEnabled: jest.fn(),
  sendPayment: jest.fn(),
};

describe("MintButton Component", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    mockGetLocalStorageData.mockReturnValue(mockLocalStorage);
    mockGetStoredMints.mockReturnValue(mockLocalStorage.mints);
    mockToDataURL.mockResolvedValue("data:image/png;base64,mock-qr-code");
    mockPublishProofEvent.mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: jest.fn().mockResolvedValue(undefined) },
      writable: true,
    });
    delete (window as any).webln;
    jest.spyOn(console, "error").mockImplementation(() => {});
    jest.spyOn(console, "warn").mockImplementation(() => {});

    const stored = new Map<string, string>();
    const localStorageMock = {
      setItem: jest.fn((key: string, value: string) => stored.set(key, value)),
      getItem: jest.fn((key: string) => stored.get(key) ?? null),
      removeItem: jest.fn((key: string) => stored.delete(key)),
      clear: jest.fn(() => stored.clear()),
    };
    Object.defineProperty(window, "localStorage", {
      value: localStorageMock,
    });
  });

  afterEach(() => {
    act(() => {
      jest.runOnlyPendingTimers();
    });
    jest.useRealTimers();
    jest.clearAllMocks();
    (console.error as jest.Mock).mockRestore();
    (console.warn as jest.Mock).mockRestore();
  });

  it("should render the Mint button and open the modal on click", async () => {
    renderComponent();
    fireEvent.click(screen.getByRole("button", { name: /Mint/i }));
    await waitFor(() => {
      expect(screen.getByRole("dialog")).toBeVisible();
    });
  });

  it("should close the modal when Cancel is clicked", async () => {
    renderComponent();
    fireEvent.click(screen.getByRole("button", { name: /Mint/i }));
    await waitFor(() => expect(screen.getByRole("dialog")).toBeVisible());
    fireEvent.click(screen.getByRole("button", { name: /Cancel/i }));
    act(() => {
      jest.runOnlyPendingTimers();
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
  });

  it("should show validation error for invalid input", async () => {
    renderComponent();
    fireEvent.click(screen.getByRole("button", { name: /Mint/i }));
    await waitFor(() => expect(screen.getByRole("dialog")).toBeVisible());
    const input = screen.getByLabelText(/Token amount in sats/i);
    const submitButton = screen.getByRole("button", {
      name: /Mint/i,
    });
    fireEvent.change(input, { target: { value: "abc" } });
    fireEvent.click(submitButton);
    expect(
      await screen.findByText("Please enter a whole number.")
    ).toBeVisible();
  });

  it("should handle the full successful minting process", async () => {
    const satsToMint = "100";
    const invoiceAmount = 100;
    const mockInvoice = "lnbc1...";
    const mockHash = "mock_hash";
    const mockProofs = [{ id: "proof1" }];

    mockCreateMintQuote.mockResolvedValue({
      request: mockInvoice,
      quote: mockHash,
    });
    mockCheckMintQuote.mockResolvedValue({ state: "PAID" });
    mockMintProofs.mockResolvedValue(mockProofs);

    renderComponent();
    fireEvent.click(screen.getByRole("button", { name: /Mint/i }));
    await waitFor(() => expect(screen.getByRole("dialog")).toBeVisible());
    fireEvent.change(screen.getByLabelText(/Token amount in sats/i), {
      target: { value: satsToMint },
    });
    fireEvent.click(screen.getByRole("button", { name: /Mint/i }));

    await waitFor(() => {
      expect(mockCreateMintQuote).toHaveBeenCalledWith(invoiceAmount);
    });

    await waitFor(() => {
      expect(mockMintProofs).toHaveBeenCalledWith(
        invoiceAmount,
        mockHash,
        undefined,
        { type: "random" }
      );
      expect(screen.getByText("Payment confirmed!")).toBeVisible();
    });
  });

  const submitMintAmount = async (sats: string) => {
    renderComponent();
    fireEvent.click(screen.getByRole("button", { name: /Mint/i }));
    await waitFor(() => expect(screen.getByRole("dialog")).toBeVisible());
    fireEvent.change(screen.getByLabelText(/Token amount in sats/i), {
      target: { value: sats },
    });
    fireEvent.click(screen.getByRole("button", { name: /Mint/i }));
  };

  const expectInvoiceFailure = async () => {
    expect(await screen.findByTestId("failure-modal")).toHaveTextContent(
      "Failed to get a lightning invoice from your mint!"
    );
    expect(screen.queryByText("Lightning Invoice")).not.toBeInTheDocument();
    expect(mockCheckMintQuote).not.toHaveBeenCalled();
  };

  it("should show a failure when the mint cannot be loaded", async () => {
    (CashuWallet as jest.Mock).mockImplementationOnce(() => ({
      loadMint: jest.fn().mockRejectedValue(new TypeError("Failed to fetch")),
    }));

    await submitMintAmount("100");

    await expectInvoiceFailure();
    expect(mockCreateMintQuote).not.toHaveBeenCalled();
  });

  it("should show a failure when the mint rejects the quote request", async () => {
    mockCreateMintQuote.mockRejectedValue(new Error("Minting is disabled"));

    await submitMintAmount("100");

    await expectInvoiceFailure();
  });

  it("should handle payment timeout", async () => {
    const satsToMint = "50";
    mockCreateMintQuote.mockResolvedValue({
      request: "lnbc500...",
      quote: "hash50",
    });
    mockCheckMintQuote.mockRejectedValue(
      new TypeError("Network connection failed")
    );

    renderComponent();
    fireEvent.click(screen.getByRole("button", { name: /Mint/i }));
    await waitFor(() => expect(screen.getByRole("dialog")).toBeVisible());
    fireEvent.change(screen.getByLabelText(/Token amount in sats/i), {
      target: { value: satsToMint },
    });
    fireEvent.click(screen.getByRole("button", { name: /Mint/i }));

    await waitFor(
      () => {
        expect(screen.getByTestId("failure-modal")).toBeVisible();
      },
      // The two retries wait a random time of up to about 3s in total.
      { timeout: 5000 }
    );

    expect(
      screen.getByText(
        "Failed to validate invoice! Change your mint in settings and/or please try again."
      )
    ).toBeVisible();
  });

  it("should handle max retries timeout", async () => {
    const satsToMint = "25";
    mockCreateMintQuote.mockResolvedValue({
      request: "lnbc250...",
      quote: "hashTimeout",
    });

    let callCount = 0;
    mockCheckMintQuote.mockImplementation(async () => {
      callCount++;
      throw new Error("Generic polling failure");
    });

    renderComponent();
    fireEvent.click(screen.getByRole("button", { name: /Mint/i }));
    await waitFor(() => expect(screen.getByRole("dialog")).toBeVisible());
    fireEvent.change(screen.getByLabelText(/Token amount in sats/i), {
      target: { value: satsToMint },
    });
    fireEvent.click(screen.getByRole("button", { name: /Mint/i }));

    expect(await screen.findByText("Lightning Invoice")).toBeVisible();

    for (let retry = 0; retry < 31; retry++) {
      await act(async () => {
        jest.advanceTimersByTime(2100);
        await Promise.resolve();
        await Promise.resolve();
      });
    }

    await waitFor(
      () => {
        expect(screen.getByTestId("failure-modal")).toBeVisible();
      },
      { timeout: 5000 }
    );

    expect(
      screen.getByText(
        "Payment timed out! Please check your wallet balance or try again."
      )
    ).toBeVisible();
    expect(callCount).toBeGreaterThan(1);
  });

  it("should handle copy to clipboard functionality", async () => {
    const mockInvoice = "lnbc_very_long_invoice_string";
    mockCreateMintQuote.mockResolvedValue({
      request: mockInvoice,
      quote: "some_hash",
    });

    renderComponent();
    fireEvent.click(screen.getByRole("button", { name: /Mint/i }));
    await waitFor(() => expect(screen.getByRole("dialog")).toBeVisible());
    fireEvent.change(screen.getByLabelText(/Token amount in sats/i), {
      target: { value: "10" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Mint/i }));

    const clipboardIcon = await screen.findByTestId("clipboard-icon");
    fireEvent.click(clipboardIcon);

    await waitFor(() => {
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith(mockInvoice);
      expect(screen.getByTestId("check-icon")).toBeVisible();
    });

    await waitFor(() => {
      expect(clipboardIcon).toHaveClass("hidden");
    });
  });

  it("should handle QR code generation error", async () => {
    const satsToMint = "100";
    const mockInvoice = "lnbc1...";
    const mockHash = "mock_hash";

    mockCreateMintQuote.mockResolvedValue({
      request: mockInvoice,
      quote: mockHash,
    });
    mockToDataURL.mockRejectedValue(new Error("QR generation failed"));

    renderComponent();
    fireEvent.click(screen.getByRole("button", { name: /Mint/i }));
    await waitFor(() => expect(screen.getByRole("dialog")).toBeVisible());
    fireEvent.change(screen.getByLabelText(/Token amount in sats/i), {
      target: { value: satsToMint },
    });
    fireEvent.click(screen.getByRole("button", { name: /Mint/i }));

    await waitFor(() => {
      expect(console.error).toHaveBeenCalledWith("ERROR", expect.any(Error));
    });
  });

  it("should handle WebLN when available and enabled", async () => {
    const satsToMint = "50";
    const mockInvoice = "lnbc500...";
    const mockHash = "hash50";
    const mockProofs = [{ id: "proof1" }];

    (window as any).webln = mockWebLN;
    mockWebLN.enable.mockResolvedValue(undefined);
    mockWebLN.isEnabled.mockResolvedValue(true);
    mockWebLN.sendPayment.mockResolvedValue({ preimage: "mock_preimage" });

    mockCreateMintQuote.mockResolvedValue({
      request: mockInvoice,
      quote: mockHash,
    });
    mockCheckMintQuote.mockResolvedValue({ state: "PAID" });
    mockMintProofs.mockResolvedValue(mockProofs);

    renderComponent();
    fireEvent.click(screen.getByRole("button", { name: /Mint/i }));
    await waitFor(() => expect(screen.getByRole("dialog")).toBeVisible());
    fireEvent.change(screen.getByLabelText(/Token amount in sats/i), {
      target: { value: satsToMint },
    });
    fireEvent.click(screen.getByRole("button", { name: /Mint/i }));

    await waitFor(() => {
      expect(mockWebLN.enable).toHaveBeenCalled();
      expect(mockWebLN.isEnabled).toHaveBeenCalled();
      expect(mockWebLN.sendPayment).toHaveBeenCalledWith(mockInvoice);
    });
  });

  it("should handle WebLN enable error", async () => {
    const satsToMint = "50";
    const mockInvoice = "lnbc500...";
    const mockHash = "hash50";

    (window as any).webln = mockWebLN;
    mockWebLN.enable.mockRejectedValue(new Error("WebLN enable failed"));

    mockCreateMintQuote.mockResolvedValue({
      request: mockInvoice,
      quote: mockHash,
    });

    renderComponent();
    fireEvent.click(screen.getByRole("button", { name: /Mint/i }));
    await waitFor(() => expect(screen.getByRole("dialog")).toBeVisible());
    fireEvent.change(screen.getByLabelText(/Token amount in sats/i), {
      target: { value: satsToMint },
    });
    fireEvent.click(screen.getByRole("button", { name: /Mint/i }));

    await waitFor(() => {
      expect(console.error).toHaveBeenCalledWith(expect.any(Error));
    });
  });

  it("should handle WebLN not enabled", async () => {
    const satsToMint = "50";
    const mockInvoice = "lnbc500...";
    const mockHash = "hash50";

    (window as any).webln = mockWebLN;
    mockWebLN.enable.mockResolvedValue(undefined);
    mockWebLN.isEnabled.mockResolvedValue(false);

    mockCreateMintQuote.mockResolvedValue({
      request: mockInvoice,
      quote: mockHash,
    });

    renderComponent();
    fireEvent.click(screen.getByRole("button", { name: /Mint/i }));
    await waitFor(() => expect(screen.getByRole("dialog")).toBeVisible());
    fireEvent.change(screen.getByLabelText(/Token amount in sats/i), {
      target: { value: satsToMint },
    });
    fireEvent.click(screen.getByRole("button", { name: /Mint/i }));

    await waitFor(() => {
      expect(mockWebLN.enable).toHaveBeenCalled();
      expect(mockWebLN.isEnabled).toHaveBeenCalled();
      expect(console.error).toHaveBeenCalledWith(expect.any(Error));
    });
  });

  it("should handle WebLN sendPayment error", async () => {
    const satsToMint = "50";
    const mockInvoice = "lnbc500...";
    const mockHash = "hash50";

    (window as any).webln = mockWebLN;
    mockWebLN.enable.mockResolvedValue(undefined);
    mockWebLN.isEnabled.mockResolvedValue(true);
    mockWebLN.sendPayment.mockRejectedValue(new Error("Payment failed"));

    mockCreateMintQuote.mockResolvedValue({
      request: mockInvoice,
      quote: mockHash,
    });

    renderComponent();
    fireEvent.click(screen.getByRole("button", { name: /Mint/i }));
    await waitFor(() => expect(screen.getByRole("dialog")).toBeVisible());
    fireEvent.change(screen.getByLabelText(/Token amount in sats/i), {
      target: { value: satsToMint },
    });
    fireEvent.click(screen.getByRole("button", { name: /Mint/i }));

    await waitFor(() => {
      expect(console.error).toHaveBeenCalledWith(expect.any(Error));
    });
  });

  it("should handle WebLN sendPayment returning null", async () => {
    const satsToMint = "50";
    const mockInvoice = "lnbc500...";
    const mockHash = "hash50";

    (window as any).webln = mockWebLN;
    mockWebLN.enable.mockResolvedValue(undefined);
    mockWebLN.isEnabled.mockResolvedValue(true);
    mockWebLN.sendPayment.mockResolvedValue(null);

    mockCreateMintQuote.mockResolvedValue({
      request: mockInvoice,
      quote: mockHash,
    });

    renderComponent();
    fireEvent.click(screen.getByRole("button", { name: /Mint/i }));
    await waitFor(() => expect(screen.getByRole("dialog")).toBeVisible());
    fireEvent.change(screen.getByLabelText(/Token amount in sats/i), {
      target: { value: satsToMint },
    });
    fireEvent.click(screen.getByRole("button", { name: /Mint/i }));

    await waitFor(() => {
      expect(console.error).toHaveBeenCalledWith(expect.any(Error));
    });
  });

  it("should handle ISSUED state in invoice polling", async () => {
    const satsToMint = "75";
    const mockInvoice = "lnbc750...";
    const mockHash = "hash75";

    mockCreateMintQuote.mockResolvedValue({
      request: mockInvoice,
      quote: mockHash,
    });
    mockCheckMintQuote.mockResolvedValue({ state: "ISSUED" });

    renderComponent();
    fireEvent.click(screen.getByRole("button", { name: /Mint/i }));
    await waitFor(() => expect(screen.getByRole("dialog")).toBeVisible());
    fireEvent.change(screen.getByLabelText(/Token amount in sats/i), {
      target: { value: satsToMint },
    });
    fireEvent.click(screen.getByRole("button", { name: /Mint/i }));

    await waitFor(() => {
      expect(screen.getByText("Payment confirmed!")).toBeVisible();
    });

    await waitFor(() => {
      expect(screen.getByTestId("failure-modal")).toBeVisible();
    });

    expect(
      screen.getByText(
        "Payment was received but your connection dropped! Please check your wallet balance."
      )
    ).toBeVisible();
  });

  it("should report a quote the mint issued without us getting the proofs", async () => {
    const satsToMint = "80";
    const mockInvoice = "lnbc800...";
    const mockHash = "hash80";

    mockCreateMintQuote.mockResolvedValue({
      request: mockInvoice,
      quote: mockHash,
    });
    mockCheckMintQuote.mockResolvedValue({ state: "PAID" });
    mockMintProofs.mockImplementation(async () => {
      mockCheckMintQuote.mockResolvedValue({ state: "ISSUED" });
      throw new Error("Token already issued");
    });

    renderComponent();
    fireEvent.click(screen.getByRole("button", { name: /Mint/i }));
    await waitFor(() => expect(screen.getByRole("dialog")).toBeVisible());
    fireEvent.change(screen.getByLabelText(/Token amount in sats/i), {
      target: { value: satsToMint },
    });
    fireEvent.click(screen.getByRole("button", { name: /Mint/i }));

    await waitFor(() => {
      expect(screen.getByText("Payment confirmed!")).toBeVisible();
    });

    await waitFor(() => {
      expect(screen.getByTestId("failure-modal")).toBeVisible();
    });

    expect(
      screen.getByText(
        "Payment was received but your connection dropped! Please check your wallet balance."
      )
    ).toBeVisible();
  });

  describe("wallet key", () => {
    const KEY = "11".repeat(32);
    const startMint = async (
      quoteId: string,
      wallet?: Partial<CashuWalletContextInterface>
    ) => {
      mockCreateMintQuote.mockResolvedValue({
        request: "lnbc1...",
        quote: quoteId,
      });
      mockCheckMintQuote.mockResolvedValue({ state: "UNPAID" });
      mockMintProofs.mockReset();
      mockMintProofs.mockResolvedValue([{ id: "proof1", secret: quoteId }]);
      const view = renderComponent(mockSigner, wallet);
      fireEvent.click(screen.getByRole("button", { name: /Mint/i }));
      await waitFor(() => expect(screen.getByRole("dialog")).toBeVisible());
      fireEvent.change(screen.getByLabelText(/Token amount in sats/i), {
        target: { value: "13" },
      });
      fireEvent.click(screen.getByRole("button", { name: /Mint/i }));
      await waitFor(() => expect(mockCheckMintQuote).toHaveBeenCalled());
      return view;
    };
    const nextPoll = () => act(() => jest.advanceTimersByTimeAsync(2200));

    it("uses a key that arrives after the click", async () => {
      const { rerender } = await startMint("late-key", { isLoading: true });
      rerender(withContexts(mockSigner, { cashuPrivkey: KEY }));
      (CashuWallet as jest.Mock).mockClear();
      mockCheckMintQuote.mockResolvedValue({ state: "PAID" });
      await nextPoll();
      await waitFor(() => expect(mockMintProofs).toHaveBeenCalledTimes(1));
      expect(CashuWallet).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.objectContaining({ bip39seed: expect.any(Uint8Array) })
      );
    });

    it("leaves a paid quote to the recovery while the wallet is loading", async () => {
      await startMint("still-loading", { isLoading: true });
      mockCheckMintQuote.mockResolvedValue({ state: "PAID" });
      await nextPoll();
      expect(await screen.findByTestId("success-modal")).toHaveTextContent(
        "Payment received! Your wallet is still loading"
      );
      expect(screen.queryByTestId("failure-modal")).not.toBeInTheDocument();
      expect(mockMintProofs).not.toHaveBeenCalled();
      expect(getPendingMintQuotes()).toEqual([
        expect.objectContaining({
          quoteId: "still-loading",
          status: "paid_unclaimed",
        }),
      ]);
    });

    it("asks the recovery to claim when the page was left while loading", async () => {
      const request = jest.fn();
      const stop = onMintRecoveryRequest(request);
      const { unmount } = await startMint("left-page", { isLoading: true });
      unmount();
      mockCheckMintQuote.mockResolvedValue({ state: "PAID" });
      await nextPoll();
      expect(request).toHaveBeenCalledTimes(1);
      stop();
    });

    it("closes the quote as soon as the proofs are saved", async () => {
      await startMint("publish-fails");
      mockPublishProofEvent.mockImplementation(async () => {
        expect(getPendingMintQuotes()).toEqual([]);
        throw new Error("relay down");
      });
      mockCheckMintQuote.mockResolvedValue({ state: "PAID" });
      await nextPoll();
      expect(await screen.findByText("Payment confirmed!")).toBeVisible();
      expect(mockPublishProofEvent).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId("failure-modal")).not.toBeInTheDocument();
      expect(getPendingMintQuotes()).toEqual([]);
    });

    it("shows success when the recovery claimed the quote first", async () => {
      await startMint("claimed-elsewhere");
      removePendingMintQuote("claimed-elsewhere");
      mockCheckMintQuote.mockResolvedValue({ state: "ISSUED" });
      await nextPoll();
      expect(await screen.findByText("Payment confirmed!")).toBeVisible();
      expect(screen.queryByTestId("failure-modal")).not.toBeInTheDocument();
      expect(mockMintProofs).not.toHaveBeenCalled();
    });

    it("keeps the quote when the mint says it is already pending", async () => {
      await startMint("pending");
      mockMintProofs.mockRejectedValue(new Error("Mint quote already pending"));
      mockCheckMintQuote.mockResolvedValue({ state: "PAID" });
      await nextPoll();
      expect(await screen.findByTestId("failure-modal")).toHaveTextContent(
        "automatically retry"
      );
      expect(getPendingMintQuotes()[0]!.status).toBe("paid_unclaimed");
    });
  });

  it("should close failure modal when close button is clicked", async () => {
    const satsToMint = "50";
    mockCreateMintQuote.mockResolvedValue({
      request: "lnbc500...",
      quote: "hash50",
    });
    mockCheckMintQuote.mockRejectedValue(
      new TypeError("Network connection failed")
    );

    renderComponent();
    fireEvent.click(screen.getByRole("button", { name: /Mint/i }));
    await waitFor(() => expect(screen.getByRole("dialog")).toBeVisible());
    fireEvent.change(screen.getByLabelText(/Token amount in sats/i), {
      target: { value: satsToMint },
    });
    fireEvent.click(screen.getByRole("button", { name: /Mint/i }));

    await waitFor(
      () => {
        expect(screen.getByTestId("failure-modal")).toBeVisible();
      },
      { timeout: 5000 }
    );

    fireEvent.click(screen.getByTestId("failure-modal-close"));

    await waitFor(() => {
      expect(screen.queryByTestId("failure-modal")).not.toBeInTheDocument();
    });
  });

  it("should handle UNPAID state and continue polling", async () => {
    const satsToMint = "60";
    const mockInvoice = "lnbc600...";
    const mockHash = "hash60";
    const mockProofs = [{ id: "proof1" }];

    mockCreateMintQuote.mockResolvedValue({
      request: mockInvoice,
      quote: mockHash,
    });

    let callCount = 0;
    mockCheckMintQuote.mockImplementation(async () => {
      callCount++;
      if (callCount === 1) {
        return { state: "UNPAID" };
      } else {
        return { state: "PAID" };
      }
    });

    mockMintProofs.mockResolvedValue(mockProofs);

    renderComponent();
    fireEvent.click(screen.getByRole("button", { name: /Mint/i }));
    await waitFor(() => expect(screen.getByRole("dialog")).toBeVisible());
    fireEvent.change(screen.getByLabelText(/Token amount in sats/i), {
      target: { value: satsToMint },
    });
    fireEvent.click(screen.getByRole("button", { name: /Mint/i }));

    expect(await screen.findByText("Lightning Invoice")).toBeVisible();

    // Advance time to trigger the retry
    await act(async () => {
      jest.advanceTimersByTime(2100);
      await Promise.resolve();
    });

    await waitFor(
      () => {
        expect(screen.getByText("Payment confirmed!")).toBeVisible();
      },
      { timeout: 5000 }
    );

    expect(callCount).toBeGreaterThanOrEqual(2);
  });

  it("stops UNPAID polling immediately and requests recovery when modal is closed", async () => {
    mockCreateMintQuote.mockResolvedValue({
      request: "lnbc100...",
      quote: "hashCancelPoll",
    });
    mockCheckMintQuote.mockResolvedValue({ state: "UNPAID" });
    const recoveryListener = jest.fn();
    const stopListening = onMintRecoveryRequest(recoveryListener);

    try {
      renderComponent();
      fireEvent.click(screen.getByRole("button", { name: /Mint/i }));
      await waitFor(() => expect(screen.getByRole("dialog")).toBeVisible());
      fireEvent.change(screen.getByLabelText(/Token amount in sats/i), {
        target: { value: "100" },
      });
      fireEvent.click(screen.getByRole("button", { name: /Mint/i }));

      await waitFor(() => {
        expect(mockCheckMintQuote).toHaveBeenCalledTimes(1);
      });

      fireEvent.click(screen.getByRole("button", { name: /Cancel/i }));
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      });

      expect(recoveryListener).toHaveBeenCalledTimes(1);

      // Advance past all 30 polling rounds (~63s): no further checks or timeout errors
      for (let i = 0; i < 32; i++) {
        await act(async () => {
          jest.advanceTimersByTime(2100);
          await Promise.resolve();
        });
      }

      expect(mockCheckMintQuote).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId("failure-modal")).not.toBeInTheDocument();
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    } finally {
      stopListening();
    }
  });

  it("stops UNPAID polling on unmount", async () => {
    mockCreateMintQuote.mockResolvedValue({
      request: "lnbc100...",
      quote: "hashUnmountPoll",
    });
    mockCheckMintQuote.mockResolvedValue({ state: "UNPAID" });

    const { unmount } = renderComponent();
    fireEvent.click(screen.getByRole("button", { name: /Mint/i }));
    await waitFor(() => expect(screen.getByRole("dialog")).toBeVisible());
    fireEvent.change(screen.getByLabelText(/Token amount in sats/i), {
      target: { value: "100" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Mint/i }));

    await waitFor(() => {
      expect(mockCheckMintQuote).toHaveBeenCalledTimes(1);
    });

    unmount();

    for (let i = 0; i < 32; i++) {
      await act(async () => {
        jest.advanceTimersByTime(2100);
        await Promise.resolve();
      });
    }

    expect(mockCheckMintQuote).toHaveBeenCalledTimes(1);
  });

  it("persists an in-flight mintProofsBolt11 claim without re-opening a closed modal", async () => {
    let resolveMintProofs!: (proofs: any[]) => void;
    const mintProofsPromise = new Promise<any[]>((resolve) => {
      resolveMintProofs = resolve;
    });

    mockCreateMintQuote.mockResolvedValue({
      request: "lnbc100...",
      quote: "hashInFlightClose",
    });
    mockCheckMintQuote.mockResolvedValue({ state: "PAID" });
    mockMintProofs.mockReturnValue(mintProofsPromise);

    renderComponent();
    fireEvent.click(screen.getByRole("button", { name: /Mint/i }));
    await waitFor(() => expect(screen.getByRole("dialog")).toBeVisible());
    fireEvent.change(screen.getByLabelText(/Token amount in sats/i), {
      target: { value: "100" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Mint/i }));

    await waitFor(() => {
      expect(mockMintProofs).toHaveBeenCalledWith(
        100,
        "hashInFlightClose",
        undefined,
        { type: "random" }
      );
    });

    // User closes modal while mintProofsBolt11 is already in flight
    fireEvent.click(screen.getByRole("button", { name: /Cancel/i }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    await act(async () => {
      resolveMintProofs([{ id: "proof-in-flight", amount: 100, secret: "s1" }]);
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(mockPublishProofEvent).toHaveBeenCalledTimes(1);
    });

    // Advance past the 1900ms auto-close timer: modal must stay closed
    await act(async () => {
      jest.advanceTimersByTime(2500);
      await Promise.resolve();
    });

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("does not request recovery when closing the modal after mint finishes cleanly", async () => {
    mockCreateMintQuote.mockResolvedValue({
      request: "lnbc100...",
      quote: "hashCleanExit",
    });
    mockCheckMintQuote.mockResolvedValue({ state: "PAID" });
    mockMintProofs.mockResolvedValue([
      { id: "proof1", amount: 100, secret: "sec-clean" },
    ]);
    const recoveryListener = jest.fn();
    const stopListening = onMintRecoveryRequest(recoveryListener);

    try {
      renderComponent();
      fireEvent.click(screen.getByRole("button", { name: /Mint/i }));
      await waitFor(() => expect(screen.getByRole("dialog")).toBeVisible());
      fireEvent.change(screen.getByLabelText(/Token amount in sats/i), {
        target: { value: "100" },
      });
      fireEvent.click(screen.getByRole("button", { name: /Mint/i }));

      expect(await screen.findByText("Payment confirmed!")).toBeVisible();

      fireEvent.click(screen.getByRole("button", { name: /Cancel/i }));
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      });

      expect(recoveryListener).not.toHaveBeenCalled();
    } finally {
      stopListening();
    }
  });
});
