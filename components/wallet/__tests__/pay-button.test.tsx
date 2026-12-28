import {
  act,
  render,
  screen,
  fireEvent,
  waitFor,
  within,
} from "@testing-library/react";
import "@testing-library/jest-dom";
import PayButton from "../pay-button";
import { CashuWalletContext } from "../../../utils/context/context";
import {
  SignerContext,
  NostrContext,
} from "@/components/utility-components/nostr-context-provider";
import {
  getStoredMints,
  getLocalStorageData,
  publishProofEvent,
} from "@/utils/nostr/nostr-helper-functions";
import { NostrNIP46Signer } from "@/utils/nostr/signers/nostr-nip46-signer";

jest.mock("next-themes", () => ({
  useTheme: () => ({ theme: "dark" }),
}));

jest.mock("@/utils/nostr/nostr-helper-functions", () => ({
  getStoredMints: jest.fn(),
  getLocalStorageData: jest.fn(),
  publishProofEvent: jest.fn(),
}));

jest.mock("../../utility-components/display-monetary-info", () => ({
  formatWithCommas: (amount: number) => `${amount} sats`,
}));

jest.mock("@/utils/nostr/signers/nostr-nip46-signer", () => ({
  NostrNIP46Signer: jest.fn().mockImplementation(() => ({})),
}));

const mockCreateMeltQuote = jest.fn();
const mockGetKeySets = jest.fn();
const mockSend = jest.fn();
const mockMeltProofs = jest.fn();
const mockCheckMeltQuote = jest
  .fn()
  .mockResolvedValue({ state: "UNPAID", change: [] });

jest.mock("@cashu/cashu-ts", () => ({
  Mint: jest.fn().mockImplementation(() => ({})),
  Wallet: jest.fn().mockImplementation(() => ({
    loadMint: jest.fn().mockResolvedValue(undefined),
    createMeltQuoteBolt11: mockCreateMeltQuote,
    keyChain: { getKeysets: mockGetKeySets },
    send: mockSend,
    meltProofsBolt11: mockMeltProofs,
    checkMeltQuoteBolt11: mockCheckMeltQuote,
  })),
}));

const localStorageMock = (() => {
  let store: { [key: string]: string } = {};
  return {
    getItem: (key: string) => store[key] || null,
    setItem: (key: string, value: string) => {
      store[key] = value.toString();
    },
    clear: () => {
      store = {};
    },
    removeItem: (key: string) => {
      delete store[key];
    },
  };
})();
Object.defineProperty(window, "localStorage", {
  value: localStorageMock,
});

const mockSigner = {
  getPubKey: jest.fn().mockResolvedValue("owner-pubkey"),
} as any;

const cashuAmount = (n: number) => ({ toNumber: () => n });
const mockNostr = {} as any;
const mockWalletContext = {
  proofEvents: [
    {
      id: "event1",
      proofs: [{ id: "00d0a1b24d1c1a53", amount: 50, secret: "secret1" }],
    },
    {
      id: "event2",
      proofs: [{ id: "00d0a1b24d1c1a53", amount: 30, secret: "secret2" }],
    },
  ],
  cashuMints: [],
  cashuProofs: [],
  isLoading: false,
  setProofEvents: jest.fn(),
};

const renderComponent = (customSigner = mockSigner) => {
  return render(
    <NostrContext.Provider
      value={{ nostr: mockNostr, setNostr: jest.fn() } as any}
    >
      <SignerContext.Provider
        value={{ signer: customSigner, setSigner: jest.fn() } as any}
      >
        <CashuWalletContext.Provider value={mockWalletContext as any}>
          <PayButton />
        </CashuWalletContext.Provider>
      </SignerContext.Provider>
    </NostrContext.Provider>
  );
};

describe("PayButton Component", () => {
  const initialTokens = [
    { id: "00d0a1b24d1c1a53", amount: 100, secret: "mock_secret" },
    { id: "different_keyset", amount: 50, secret: "other_secret" },
  ];

  beforeEach(() => {
    jest.clearAllMocks();
    localStorageMock.clear();

    localStorageMock.setItem("tokens", JSON.stringify(initialTokens));
    localStorageMock.setItem("history", JSON.stringify([]));

    (getLocalStorageData as jest.Mock).mockImplementation(() => ({
      mints: ["https://legend.lnbits.com/cashu/api/v1/4gr9XkQ8ez543F4L6f5UqA"],
      tokens: JSON.parse(localStorageMock.getItem("tokens") || "[]"),
      history: JSON.parse(localStorageMock.getItem("history") || "[]"),
    }));
    (getStoredMints as jest.Mock).mockReturnValue([
      "https://legend.lnbits.com/cashu/api/v1/4gr9XkQ8ez543F4L6f5UqA",
    ]);
  });

  test("renders the pay button initially", () => {
    renderComponent();
    expect(screen.getByRole("button", { name: /pay/i })).toBeInTheDocument();
    expect(screen.queryByText("Pay Lightning Invoice")).not.toBeInTheDocument();
  });

  test("opens and closes the pay modal on button clicks", async () => {
    renderComponent();

    const payButton = screen.getByRole("button", { name: /pay/i });
    fireEvent.click(payButton);
    expect(
      await screen.findByText("Pay Lightning Invoice")
    ).toBeInTheDocument();

    const cancelButton = screen.getByRole("button", { name: "Cancel" });
    fireEvent.click(cancelButton);
    await waitFor(() => {
      expect(
        screen.queryByText("Pay Lightning Invoice")
      ).not.toBeInTheDocument();
    });
  });

  test("shows validation error for invalid invoice prefix", async () => {
    renderComponent();
    fireEvent.click(screen.getByRole("button", { name: /pay/i }));

    const invoiceInput = await screen.findByLabelText("Lightning invoice");
    const modal = screen.getByRole("dialog");
    const submitButton = within(modal).getByRole("button", { name: "Pay" });

    fireEvent.change(invoiceInput, {
      target: { value: "this_is_an_invalid_invoice" },
    });
    fireEvent.click(submitButton);

    expect(
      await screen.findByText("The lightning invoice must start with 'lnbc'.")
    ).toBeVisible();
    expect(publishProofEvent).not.toHaveBeenCalled();
  });

  test("shows validation error for empty invoice", async () => {
    renderComponent();
    fireEvent.click(screen.getByRole("button", { name: /pay/i }));

    const modal = screen.getByRole("dialog");
    const submitButton = within(modal).getByRole("button", { name: "Pay" });

    fireEvent.click(submitButton);

    expect(
      await screen.findByText("A Lightning invoice is required.")
    ).toBeVisible();
    expect(publishProofEvent).not.toHaveBeenCalled();
  });

  test("calculates and displays fee reserve correctly", async () => {
    const mockInvoice = "lnbc100n...";
    mockCreateMeltQuote.mockResolvedValue({
      amount: cashuAmount(100),
      fee_reserve: cashuAmount(5),
      quote: "fee-quote",
    });

    renderComponent();
    fireEvent.click(screen.getByRole("button", { name: /pay/i }));

    const invoiceInput = await screen.findByLabelText("Lightning invoice");
    fireEvent.change(invoiceInput, { target: { value: mockInvoice } });

    expect(await screen.findByText("Fee Reserve: 5 sats")).toBeVisible();
    expect(mockCreateMeltQuote).toHaveBeenCalledWith(mockInvoice);
  });

  test("clears the fee reserve when the modal is closed and reopened", async () => {
    mockCreateMeltQuote.mockResolvedValue({
      amount: cashuAmount(100),
      fee_reserve: cashuAmount(5),
      quote: "fee-quote",
    });

    renderComponent();
    fireEvent.click(screen.getByRole("button", { name: /pay/i }));
    fireEvent.change(await screen.findByLabelText("Lightning invoice"), {
      target: { value: "lnbc100n1firstinvoice" },
    });
    expect(await screen.findByText("Fee Reserve: 5 sats")).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => {
      expect(
        screen.queryByText("Pay Lightning Invoice")
      ).not.toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: /pay/i }));
    expect(await screen.findByLabelText("Lightning invoice")).toHaveValue("");
    expect(screen.queryByText(/Fee Reserve/)).not.toBeInTheDocument();
  });

  test("ignores a fee quote that arrives after the invoice changed", async () => {
    let resolveFirstQuote: (quote: unknown) => void = () => {};
    mockCreateMeltQuote
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirstQuote = resolve;
          })
      )
      .mockResolvedValueOnce({
        amount: cashuAmount(200),
        fee_reserve: cashuAmount(3),
        quote: "second-quote",
      });

    renderComponent();
    fireEvent.click(screen.getByRole("button", { name: /pay/i }));
    const invoiceInput = await screen.findByLabelText("Lightning invoice");

    fireEvent.change(invoiceInput, {
      target: { value: "lnbc100n1firstinvoice" },
    });
    await waitFor(() => expect(mockCreateMeltQuote).toHaveBeenCalledTimes(1));
    fireEvent.change(invoiceInput, {
      target: { value: "lnbc200n1secondinvoice" },
    });
    expect(await screen.findByText("Fee Reserve: 3 sats")).toBeVisible();

    // The quote for the first invoice comes back last.
    await act(async () => {
      resolveFirstQuote({
        amount: cashuAmount(100),
        fee_reserve: cashuAmount(9),
        quote: "first-quote",
      });
    });

    expect(screen.getByText("Fee Reserve: 3 sats")).toBeVisible();
    expect(screen.queryByText("Fee Reserve: 9 sats")).not.toBeInTheDocument();
  });

  test("hides the fee reserve when the invoice is cleared before its quote returns", async () => {
    let resolveQuote: (quote: unknown) => void = () => {};
    mockCreateMeltQuote.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveQuote = resolve;
        })
    );

    renderComponent();
    fireEvent.click(screen.getByRole("button", { name: /pay/i }));
    const invoiceInput = await screen.findByLabelText("Lightning invoice");

    fireEvent.change(invoiceInput, {
      target: { value: "lnbc100n1firstinvoice" },
    });
    await waitFor(() => expect(mockCreateMeltQuote).toHaveBeenCalledTimes(1));
    fireEvent.change(invoiceInput, { target: { value: "" } });

    await act(async () => {
      resolveQuote({
        amount: cashuAmount(100),
        fee_reserve: cashuAmount(9),
        quote: "first-quote",
      });
    });

    expect(screen.queryByText(/Fee Reserve/)).not.toBeInTheDocument();
  });

  test("accepts an uppercase invoice and quotes it in lowercase", async () => {
    mockCreateMeltQuote.mockResolvedValue({ amount: 100, fee_reserve: 5 });

    renderComponent();
    fireEvent.click(screen.getByRole("button", { name: /pay/i }));

    const invoiceInput = await screen.findByLabelText("Lightning invoice");
    fireEvent.change(invoiceInput, {
      target: { value: "LNBC100N1MOCKINVOICE" },
    });

    expect(await screen.findByText("Fee Reserve: 5 sats")).toBeVisible();
    expect(mockCreateMeltQuote).toHaveBeenCalledWith("lnbc100n1mockinvoice");
  });

  test("pays an invoice pasted with a lightning: prefix", async () => {
    mockCreateMeltQuote.mockResolvedValue({ amount: 100, fee_reserve: 2 });
    mockGetKeySets.mockResolvedValue([{ id: "00d0a1b24d1c1a53" }]);

    renderComponent();
    fireEvent.click(screen.getByRole("button", { name: /pay/i }));

    const invoiceInput = await screen.findByLabelText("Lightning invoice");
    fireEvent.change(invoiceInput, {
      target: { value: " lightning:LNBC100N1MOCKINVOICE " },
    });

    const modal = screen.getByRole("dialog");
    fireEvent.click(within(modal).getByRole("button", { name: "Pay" }));

    await waitFor(() => {
      expect(mockGetKeySets).toHaveBeenCalled();
    });
    expect(mockCreateMeltQuote).toHaveBeenLastCalledWith(
      "lnbc100n1mockinvoice"
    );
    expect(
      screen.queryByText("The lightning invoice must start with 'lnbc'.")
    ).not.toBeInTheDocument();
  });

  test("handles fee calculation error gracefully", async () => {
    const mockInvoice = "lnbc100n...";
    mockCreateMeltQuote.mockRejectedValue(new Error("Fee calculation failed"));

    renderComponent();
    fireEvent.click(screen.getByRole("button", { name: /pay/i }));

    const invoiceInput = await screen.findByLabelText("Lightning invoice");
    fireEvent.change(invoiceInput, { target: { value: mockInvoice } });

    await waitFor(() => {
      expect(screen.queryByText(/Fee Reserve:/)).not.toBeInTheDocument();
    });
  });

  test("resets fee reserve for invalid invoice format", async () => {
    renderComponent();
    fireEvent.click(screen.getByRole("button", { name: /pay/i }));

    const invoiceInput = await screen.findByLabelText("Lightning invoice");

    fireEvent.change(invoiceInput, { target: { value: "lnbc100n..." } });
    fireEvent.change(invoiceInput, { target: { value: "invalid_format" } });

    await waitFor(() => {
      expect(screen.queryByText(/Fee Reserve:/)).not.toBeInTheDocument();
    });
  });

  test("shows NIP46 signer information when using NostrNIP46Signer", async () => {
    const nip46Signer = new NostrNIP46Signer(
      { bunker: "bunker://dummy@dummy" },
      jest.fn()
    );
    renderComponent(nip46Signer);

    fireEvent.click(screen.getByRole("button", { name: /pay/i }));

    await screen.findByText("Pay Lightning Invoice");

    expect(
      screen.queryByText(/If the invoice payment is taking a while/)
    ).not.toBeInTheDocument();
  });

  test("does not show NIP46 information for regular signer", async () => {
    renderComponent();

    fireEvent.click(screen.getByRole("button", { name: /pay/i }));

    await screen.findByText("Pay Lightning Invoice");
    expect(
      screen.queryByText(/If the invoice payment is taking a while/)
    ).not.toBeInTheDocument();
  });

  test("handles payment with change proofs correctly", async () => {
    const mockInvoice = "lnbc100n...";
    const changeProofs = [
      { id: "00d0a1b24d1c1a53", amount: 20, secret: "change_secret" },
    ];

    mockCreateMeltQuote.mockResolvedValue({
      amount: cashuAmount(100),
      fee_reserve: cashuAmount(2),
      quote: "paid-quote",
    });
    mockGetKeySets.mockResolvedValue([{ id: "00d0a1b24d1c1a53" }]);
    mockSend.mockResolvedValue({
      keep: [{ id: "00d0a1b24d1c1a53", amount: 10, secret: "keep_secret" }],
      send: [{ id: "00d0a1b24d1c1a53", amount: 102, secret: "send_secret" }],
    });
    mockMeltProofs.mockResolvedValue({
      quote: { state: "PAID" },
      change: changeProofs,
    });
    (publishProofEvent as jest.Mock).mockResolvedValue(undefined);

    renderComponent();
    fireEvent.click(screen.getByRole("button", { name: /pay/i }));

    const invoiceInput = await screen.findByLabelText("Lightning invoice");
    fireEvent.change(invoiceInput, { target: { value: mockInvoice } });

    const modal = screen.getByRole("dialog");
    const submitButton = within(modal).getByRole("button", { name: "Pay" });
    fireEvent.click(submitButton);

    await waitFor(() => {
      expect(mockMeltProofs).toHaveBeenCalled();
    });

    expect(JSON.parse(localStorageMock.getItem("tokens") || "[]")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "different_keyset" }),
        expect.objectContaining({ amount: 10 }), // keep proof
        expect.objectContaining({ amount: 20 }), // change proof
      ])
    );
  });

  test("handles payment without change proofs", async () => {
    const mockInvoice = "lnbc100n...";

    mockCreateMeltQuote.mockResolvedValue({
      amount: cashuAmount(100),
      fee_reserve: cashuAmount(2),
      quote: "paid-quote-2",
    });
    mockGetKeySets.mockResolvedValue([{ id: "00d0a1b24d1c1a53" }]);
    mockSend.mockResolvedValue({
      keep: [],
      send: [{ id: "00d0a1b24d1c1a53", amount: 102, secret: "send_secret" }],
    });
    mockMeltProofs.mockResolvedValue({ quote: { state: "PAID" }, change: [] });
    (publishProofEvent as jest.Mock).mockResolvedValue(undefined);

    renderComponent();
    fireEvent.click(screen.getByRole("button", { name: /pay/i }));

    const invoiceInput = await screen.findByLabelText("Lightning invoice");
    fireEvent.change(invoiceInput, { target: { value: mockInvoice } });

    const modal = screen.getByRole("dialog");
    const submitButton = within(modal).getByRole("button", { name: "Pay" });
    fireEvent.click(submitButton);

    await waitFor(() => {
      expect(mockMeltProofs).toHaveBeenCalled();
    });

    expect(JSON.parse(localStorageMock.getItem("tokens") || "[]")).toEqual([
      { id: "different_keyset", amount: 50, secret: "other_secret" },
    ]);
  });

  test("persists swap outputs when melt is unpaid", async () => {
    const mockInvoice = "lnbc100n...";
    const keepProof = {
      id: "00d0a1b24d1c1a53",
      amount: 12,
      secret: "NEW_keep_12",
    };
    const sendProof = {
      id: "00d0a1b24d1c1a53",
      amount: 52,
      secret: "NEW_send_52",
    };
    mockCreateMeltQuote.mockResolvedValue({
      amount: cashuAmount(50),
      fee_reserve: cashuAmount(2),
      quote: "unpaid-quote",
    });
    mockGetKeySets.mockResolvedValue([{ id: "00d0a1b24d1c1a53" }]);
    mockSend.mockResolvedValue({ keep: [keepProof], send: [sendProof] });
    mockMeltProofs.mockRejectedValue(new Error("Payment failed"));
    mockCheckMeltQuote.mockResolvedValue({ state: "UNPAID", change: [] });
    (publishProofEvent as jest.Mock).mockResolvedValue(undefined);

    renderComponent();

    fireEvent.click(screen.getByRole("button", { name: /pay/i }));

    const invoiceInput = await screen.findByLabelText("Lightning invoice");
    fireEvent.change(invoiceInput, { target: { value: mockInvoice } });

    const modal = screen.getByRole("dialog");
    const submitButton = within(modal).getByRole("button", { name: "Pay" });
    fireEvent.click(submitButton);

    await waitFor(() => {
      expect(screen.getByText("Payment failed!")).toBeVisible();
    });

    expect(screen.getByText(/No routes could be found/)).toBeVisible();
    expect(publishProofEvent).toHaveBeenCalled();
    const tokens = JSON.parse(localStorageMock.getItem("tokens") || "[]");
    expect(tokens).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ secret: "other_secret" }),
        expect.objectContaining({ secret: "NEW_keep_12" }),
        expect.objectContaining({ secret: "NEW_send_52" }),
      ])
    );
    expect(tokens).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ secret: "mock_secret" }),
      ])
    );
  });

  test("quarantines send proofs when melt is pending", async () => {
    const mockInvoice = "lnbc100n...";
    const keepProof = {
      id: "00d0a1b24d1c1a53",
      amount: 12,
      secret: "NEW_keep_12",
    };
    const sendProof = {
      id: "00d0a1b24d1c1a53",
      amount: 52,
      secret: "NEW_send_52",
    };
    mockCreateMeltQuote.mockResolvedValue({
      amount: cashuAmount(50),
      fee_reserve: cashuAmount(2),
      quote: "pending-quote",
    });
    mockGetKeySets.mockResolvedValue([{ id: "00d0a1b24d1c1a53" }]);
    mockSend.mockResolvedValue({ keep: [keepProof], send: [sendProof] });
    mockMeltProofs.mockRejectedValue(new Error("timeout"));
    mockCheckMeltQuote.mockResolvedValue({
      state: "PENDING",
      quote: "pending-quote",
      change: [],
    });
    (publishProofEvent as jest.Mock).mockResolvedValue(undefined);

    renderComponent();

    fireEvent.click(screen.getByRole("button", { name: /pay/i }));

    const invoiceInput = await screen.findByLabelText("Lightning invoice");
    fireEvent.change(invoiceInput, { target: { value: mockInvoice } });

    const modal = screen.getByRole("dialog");
    const submitButton = within(modal).getByRole("button", { name: "Pay" });
    fireEvent.click(submitButton);

    await waitFor(() => {
      expect(screen.getByText("Payment failed!")).toBeVisible();
    });

    const tokens = JSON.parse(localStorageMock.getItem("tokens") || "[]");
    expect(tokens).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ secret: "other_secret" }),
        expect.objectContaining({ secret: "NEW_keep_12" }),
      ])
    );
    expect(tokens).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ secret: "NEW_send_52" }),
        expect.objectContaining({ secret: "mock_secret" }),
      ])
    );
    const pending = JSON.parse(
      localStorageMock.getItem("shopstr.pendingWalletMelts") || "[]"
    );
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({
      meltQuoteId: "pending-quote",
      ownerPubkey: "owner-pubkey",
      status: "pending",
    });
    expect(pending[0].quarantinedProofs).toEqual([
      expect.objectContaining({ secret: "NEW_send_52" }),
    ]);
  });

  test("retains send proofs when recording a pending melt fails", async () => {
    const mockInvoice = "lnbc100n...";
    const keepProof = {
      id: "00d0a1b24d1c1a53",
      amount: 12,
      secret: "NEW_keep_12",
    };
    const sendProof = {
      id: "00d0a1b24d1c1a53",
      amount: 52,
      secret: "NEW_send_52",
    };
    mockCreateMeltQuote.mockResolvedValue({
      amount: cashuAmount(50),
      fee_reserve: cashuAmount(2),
      quote: "pending-storage-error-quote",
    });
    mockGetKeySets.mockResolvedValue([{ id: "00d0a1b24d1c1a53" }]);
    mockSend.mockResolvedValue({ keep: [keepProof], send: [sendProof] });
    mockMeltProofs.mockRejectedValue(new Error("timeout"));
    mockCheckMeltQuote.mockResolvedValue({
      state: "PENDING",
      quote: "pending-storage-error-quote",
      change: [],
    });
    (publishProofEvent as jest.Mock).mockResolvedValue(undefined);

    const originalSetItem = localStorageMock.setItem;
    localStorageMock.setItem = (key: string, value: string) => {
      if (key === "shopstr.pendingWalletMelts") {
        throw new Error("quota exceeded");
      }
      originalSetItem(key, value);
    };

    try {
      renderComponent();
      fireEvent.click(screen.getByRole("button", { name: /pay/i }));

      const invoiceInput = await screen.findByLabelText("Lightning invoice");
      fireEvent.change(invoiceInput, { target: { value: mockInvoice } });

      const modal = screen.getByRole("dialog");
      fireEvent.click(within(modal).getByRole("button", { name: "Pay" }));

      await waitFor(() => {
        expect(screen.getByText("Payment failed!")).toBeVisible();
      });

      const tokens = JSON.parse(localStorageMock.getItem("tokens") || "[]");
      expect(tokens).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ secret: "NEW_keep_12" }),
          expect.objectContaining({ secret: "NEW_send_52" }),
        ])
      );
      expect(tokens).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ secret: "other_secret" }),
        ])
      );
      expect(tokens).not.toEqual(
        expect.arrayContaining([
          expect.objectContaining({ secret: "mock_secret" }),
        ])
      );
    } finally {
      localStorageMock.setItem = originalSetItem;
    }
  });

  test("does not swap when signer rejects before swap", async () => {
    const mockInvoice = "lnbc100n...";
    const rejectingSigner = {
      getPubKey: jest.fn().mockRejectedValue(new Error("Signer rejected")),
    };
    mockCreateMeltQuote.mockResolvedValue({
      amount: cashuAmount(50),
      fee_reserve: cashuAmount(2),
      quote: "rejected-signer-quote",
    });
    mockGetKeySets.mockResolvedValue([{ id: "00d0a1b24d1c1a53" }]);

    renderComponent(rejectingSigner);

    fireEvent.click(screen.getByRole("button", { name: /pay/i }));

    const invoiceInput = await screen.findByLabelText("Lightning invoice");
    fireEvent.change(invoiceInput, { target: { value: mockInvoice } });

    const modal = screen.getByRole("dialog");
    const submitButton = within(modal).getByRole("button", { name: "Pay" });
    fireEvent.click(submitButton);

    await waitFor(() => {
      expect(screen.getByText("Payment failed!")).toBeVisible();
    });

    expect(rejectingSigner.getPubKey).toHaveBeenCalledTimes(1);
    expect(mockSend).not.toHaveBeenCalled();
    expect(JSON.parse(localStorageMock.getItem("tokens") || "[]")).toEqual(
      initialTokens
    );
  });

  test("does not swap when signer returns no pubkey", async () => {
    const mockInvoice = "lnbc100n...";
    const emptySigner = {
      getPubKey: jest.fn().mockResolvedValue(""),
    };
    mockCreateMeltQuote.mockResolvedValue({
      amount: cashuAmount(50),
      fee_reserve: cashuAmount(2),
      quote: "empty-pubkey-quote",
    });
    mockGetKeySets.mockResolvedValue([{ id: "00d0a1b24d1c1a53" }]);

    renderComponent(emptySigner);

    fireEvent.click(screen.getByRole("button", { name: /pay/i }));

    const invoiceInput = await screen.findByLabelText("Lightning invoice");
    fireEvent.change(invoiceInput, { target: { value: mockInvoice } });

    const modal = screen.getByRole("dialog");
    const submitButton = within(modal).getByRole("button", { name: "Pay" });
    fireEvent.click(submitButton);

    await waitFor(() => {
      expect(screen.getByText("Payment failed!")).toBeVisible();
    });

    expect(emptySigner.getPubKey).toHaveBeenCalledTimes(1);
    expect(mockSend).not.toHaveBeenCalled();
    expect(JSON.parse(localStorageMock.getItem("tokens") || "[]")).toEqual(
      initialTokens
    );
    expect(localStorageMock.getItem("shopstr.pendingWalletMelts")).toBeNull();
  });

  test("closes payment failed modal", async () => {
    const mockInvoice = "lnbc100n...";
    mockCreateMeltQuote.mockResolvedValue({
      amount: cashuAmount(100),
      fee_reserve: cashuAmount(2),
      quote: "close-quote",
    });
    mockGetKeySets.mockResolvedValue([{ id: "00d0a1b24d1c1a53" }]);
    mockSend.mockResolvedValue({
      keep: [],
      send: [{ id: "00d0a1b24d1c1a53", amount: 102, secret: "mock_secret" }],
    });
    mockMeltProofs.mockRejectedValue(new Error("Payment failed"));
    mockCheckMeltQuote.mockResolvedValue({ state: "UNPAID", change: [] });

    renderComponent();

    fireEvent.click(screen.getByRole("button", { name: /pay/i }));

    const invoiceInput = await screen.findByLabelText("Lightning invoice");
    fireEvent.change(invoiceInput, { target: { value: mockInvoice } });

    const modal = screen.getByRole("dialog");
    const submitButton = within(modal).getByRole("button", { name: "Pay" });
    fireEvent.click(submitButton);

    await waitFor(() => {
      expect(screen.getByText("Payment failed!")).toBeVisible();
    });

    const failedModal = screen.getByRole("dialog", { name: /payment failed/i });
    const closeButton = within(failedModal).getByLabelText("Close");
    fireEvent.click(closeButton);

    await waitFor(() => {
      expect(screen.queryByText("Payment failed!")).not.toBeInTheDocument();
    });
  });

  test("shows loading spinner during payment processing", async () => {
    const mockInvoice = "lnbc100n...";
    mockCreateMeltQuote.mockResolvedValue({
      amount: cashuAmount(100),
      fee_reserve: cashuAmount(2),
      quote: "spinner-quote",
    });
    mockGetKeySets.mockResolvedValue([{ id: "00d0a1b24d1c1a53" }]);
    mockSend.mockResolvedValue({
      keep: [],
      send: [{ id: "00d0a1b24d1c1a53", amount: 102, secret: "mock_secret" }],
    });

    mockMeltProofs.mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(
            () => resolve({ quote: { state: "PAID" }, change: [] }),
            100
          )
        )
    );

    renderComponent();

    fireEvent.click(screen.getByRole("button", { name: /pay/i }));

    const invoiceInput = await screen.findByLabelText("Lightning invoice");
    fireEvent.change(invoiceInput, { target: { value: mockInvoice } });

    const modal = screen.getByRole("dialog");
    const submitButton = within(modal).getByRole("button", { name: "Pay" });
    fireEvent.click(submitButton);

    await waitFor(() => {
      const loadingElement = screen.getByLabelText("Loading");
      expect(loadingElement).toBeInTheDocument();
    });

    // Let the payment finish, or it writes to the next test's localStorage.
    expect(
      await screen.findByText("Invoice successfully paid!")
    ).toBeInTheDocument();
  });

  test("shows the success message once the payment closes the Pay modal", async () => {
    mockCreateMeltQuote.mockResolvedValue({
      amount: cashuAmount(98),
      fee_reserve: cashuAmount(2),
      quote: "success-message-quote",
    });
    mockGetKeySets.mockResolvedValue([{ id: "00d0a1b24d1c1a53" }]);
    mockSend.mockResolvedValue({
      keep: [],
      send: [{ id: "00d0a1b24d1c1a53", amount: 100, secret: "send_secret" }],
    });
    mockMeltProofs.mockResolvedValue({ quote: { state: "PAID" }, change: [] });

    renderComponent();
    fireEvent.click(screen.getByRole("button", { name: "Pay" }));
    fireEvent.change(await screen.findByLabelText("Lightning invoice"), {
      target: { value: "lnbc100n..." },
    });
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Pay" })
    );

    const successModal = await screen.findByRole("dialog", {
      name: /invoice successfully paid/i,
    });
    await waitFor(() => {
      expect(
        screen.queryByText("Pay Lightning Invoice")
      ).not.toBeInTheDocument();
    });

    fireEvent.click(within(successModal).getByLabelText("Close"));
    await waitFor(() => {
      expect(
        screen.queryByText("Invoice successfully paid!")
      ).not.toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Pay" }));
    expect(
      await screen.findByText("Pay Lightning Invoice")
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Invoice successfully paid!")
    ).not.toBeInTheDocument();
  });

  test("shows the failure message when the Pay modal was closed during the payment", async () => {
    mockCreateMeltQuote.mockResolvedValue({
      amount: cashuAmount(98),
      fee_reserve: cashuAmount(2),
      quote: "failure-message-quote",
    });
    mockGetKeySets.mockResolvedValue([{ id: "00d0a1b24d1c1a53" }]);
    mockSend.mockResolvedValue({
      keep: [],
      send: [{ id: "00d0a1b24d1c1a53", amount: 100, secret: "send_secret" }],
    });
    let failMelt: (error: Error) => void = () => {};
    mockMeltProofs.mockImplementation(
      () =>
        new Promise((_, reject) => {
          failMelt = reject;
        })
    );
    mockCheckMeltQuote.mockResolvedValue({ state: "UNPAID", change: [] });

    renderComponent();
    fireEvent.click(screen.getByRole("button", { name: "Pay" }));
    fireEvent.change(await screen.findByLabelText("Lightning invoice"), {
      target: { value: "lnbc100n..." },
    });
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Pay" })
    );
    await waitFor(() => {
      expect(mockMeltProofs).toHaveBeenCalled();
    });

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => {
      expect(
        screen.queryByText("Pay Lightning Invoice")
      ).not.toBeInTheDocument();
    });
    await act(async () => {
      failMelt(new Error("Payment failed"));
    });

    expect(await screen.findByText("Payment failed!")).toBeInTheDocument();
  });

  test("preserves concurrent same-mint proofs and history added while melt is in flight", async () => {
    const concurrentSameMintProof = {
      id: "00d0a1b24d1c1a53",
      amount: 25,
      secret: "concurrent_mint_recovery_secret",
    };
    const concurrentHistoryEntry = {
      type: 3,
      amount: 25,
      date: 1700000000,
    };

    mockCreateMeltQuote.mockResolvedValue({
      amount: cashuAmount(98),
      fee_reserve: cashuAmount(2),
      quote: "concurrent-paid-quote",
    });
    mockGetKeySets.mockResolvedValue([{ id: "00d0a1b24d1c1a53" }]);
    mockSend.mockResolvedValue({
      keep: [],
      send: [{ id: "00d0a1b24d1c1a53", amount: 100, secret: "mock_secret" }],
    });
    mockMeltProofs.mockImplementation(async () => {
      // Simulate MintRecoveryBoot or another tab persisting a newly minted
      // proof on the SAME mint keyset and a history entry mid-melt.
      const currentTokens = JSON.parse(
        localStorageMock.getItem("tokens") || "[]"
      );
      localStorageMock.setItem(
        "tokens",
        JSON.stringify([...currentTokens, concurrentSameMintProof])
      );
      localStorageMock.setItem(
        "history",
        JSON.stringify([concurrentHistoryEntry])
      );
      return {
        quote: { state: "PAID" },
        change: [{ id: "00d0a1b24d1c1a53", amount: 2, secret: "change_2" }],
      };
    });
    (publishProofEvent as jest.Mock).mockResolvedValue(undefined);

    renderComponent();
    fireEvent.click(screen.getByRole("button", { name: /pay/i }));

    const invoiceInput = await screen.findByLabelText("Lightning invoice");
    fireEvent.change(invoiceInput, { target: { value: "lnbc100n..." } });

    const modal = screen.getByRole("dialog");
    fireEvent.click(within(modal).getByRole("button", { name: "Pay" }));

    await waitFor(() => {
      expect(mockMeltProofs).toHaveBeenCalled();
    });
    await waitFor(() => {
      expect(publishProofEvent).toHaveBeenCalled();
    });

    const savedTokens = JSON.parse(localStorageMock.getItem("tokens") || "[]");
    expect(savedTokens).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ secret: "other_secret" }),
        expect.objectContaining({ secret: "concurrent_mint_recovery_secret" }),
        expect.objectContaining({ secret: "change_2" }),
      ])
    );
    expect(savedTokens).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ secret: "mock_secret" }),
      ])
    );

    const savedHistory = JSON.parse(
      localStorageMock.getItem("history") || "[]"
    );
    expect(savedHistory).toHaveLength(2);
    expect(savedHistory).toEqual(
      expect.arrayContaining([
        expect.objectContaining(concurrentHistoryEntry),
        expect.objectContaining({ amount: 98 }),
      ])
    );
  });

  test("preserves concurrent same-mint proofs when melt resolves unpaid or pending", async () => {
    const concurrentSameMintProof = {
      id: "00d0a1b24d1c1a53",
      amount: 25,
      secret: "concurrent_unpaid_secret",
    };

    mockCreateMeltQuote.mockResolvedValue({
      amount: cashuAmount(50),
      fee_reserve: cashuAmount(2),
      quote: "concurrent-unpaid-quote",
    });
    mockGetKeySets.mockResolvedValue([{ id: "00d0a1b24d1c1a53" }]);
    mockSend.mockResolvedValue({
      keep: [{ id: "00d0a1b24d1c1a53", amount: 48, secret: "keep_48" }],
      send: [{ id: "00d0a1b24d1c1a53", amount: 52, secret: "send_52" }],
    });
    mockMeltProofs.mockImplementation(async () => {
      const currentTokens = JSON.parse(
        localStorageMock.getItem("tokens") || "[]"
      );
      localStorageMock.setItem(
        "tokens",
        JSON.stringify([...currentTokens, concurrentSameMintProof])
      );
      throw new Error("Payment failed");
    });
    mockCheckMeltQuote.mockResolvedValue({ state: "UNPAID", change: [] });
    (publishProofEvent as jest.Mock).mockResolvedValue(undefined);

    renderComponent();
    fireEvent.click(screen.getByRole("button", { name: /pay/i }));

    const invoiceInput = await screen.findByLabelText("Lightning invoice");
    fireEvent.change(invoiceInput, { target: { value: "lnbc50n..." } });

    const modal = screen.getByRole("dialog");
    fireEvent.click(within(modal).getByRole("button", { name: "Pay" }));

    await waitFor(() => {
      expect(screen.getByText("Payment failed!")).toBeVisible();
    });

    const savedTokens = JSON.parse(localStorageMock.getItem("tokens") || "[]");
    expect(savedTokens).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ secret: "other_secret" }),
        expect.objectContaining({ secret: "concurrent_unpaid_secret" }),
        expect.objectContaining({ secret: "keep_48" }),
        expect.objectContaining({ secret: "send_52" }),
      ])
    );
    expect(savedTokens).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ secret: "mock_secret" }),
      ])
    );
  });

  test("handles missing active mint without throwing in fee lookup or pay", async () => {
    (getLocalStorageData as jest.Mock).mockImplementation(() => ({
      mints: [],
      tokens: initialTokens,
      history: [],
    }));

    renderComponent();
    fireEvent.click(screen.getByRole("button", { name: /pay/i }));

    const invoiceInput = await screen.findByLabelText("Lightning invoice");
    fireEvent.change(invoiceInput, { target: { value: "lnbc100n..." } });

    const modal = screen.getByRole("dialog");
    fireEvent.click(within(modal).getByRole("button", { name: "Pay" }));

    await waitFor(() => {
      expect(screen.getByText("Payment failed!")).toBeVisible();
    });
    expect(mockCreateMeltQuote).not.toHaveBeenCalled();
  });
});
