import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import type { Proof } from "@cashu/cashu-ts";
import PendingWalletMelts from "../pending-wallet-melts";
import {
  getPendingWalletMelts,
  recordPendingWalletMelt,
  resolvePendingWalletMelt,
} from "@/utils/payments/pending-wallet-melts";
import {
  NostrContext,
  SignerContext,
} from "@/components/utility-components/nostr-context-provider";

jest.mock("@/utils/payments/pending-wallet-melts", () => {
  const actual = jest.requireActual("@/utils/payments/pending-wallet-melts");
  return { ...actual, resolvePendingWalletMelt: jest.fn() };
});

const mockResolve = resolvePendingWalletMelt as jest.MockedFunction<
  typeof resolvePendingWalletMelt
>;

describe("PendingWalletMelts", () => {
  beforeEach(() => {
    window.localStorage.clear();
    jest.clearAllMocks();
  });

  it("shows only current owner's pending wallet melts and recovers on click", async () => {
    const proof = {
      id: "ks1",
      amount: 40,
      secret: "s40",
      C: "02a",
    } as unknown as Proof;
    recordPendingWalletMelt({
      meltQuoteId: "q-mine",
      mintUrl: "https://mint.example",
      invoice: "lnbc40",
      ownerPubkey: "owner-ui",
      status: "pending",
      recoverableProofs: [],
      quarantinedProofs: [proof],
      errorMessage: "Melt pending",
    });
    recordPendingWalletMelt({
      meltQuoteId: "q-other",
      mintUrl: "https://mint.example",
      invoice: "lnbc99",
      ownerPubkey: "other-user",
      status: "pending",
      recoverableProofs: [],
      quarantinedProofs: [
        { id: "ks1", amount: 99, secret: "s99", C: "02a" } as unknown as Proof,
      ],
      errorMessage: "Melt pending",
    });

    mockResolve.mockImplementation(async (rec) => {
      const actual = jest.requireActual(
        "@/utils/payments/pending-wallet-melts"
      );
      actual.removePendingWalletMelt(rec.meltQuoteId);
      return { status: "recovered", recoveredAmount: 40 };
    });

    render(
      <NostrContext.Provider value={{ nostr: {} as any }}>
        <SignerContext.Provider
          value={{ signer: {} as any, pubkey: "owner-ui" }}
        >
          <PendingWalletMelts />
        </SignerContext.Provider>
      </NostrContext.Provider>
    );

    expect(
      await screen.findByText(/Pending wallet payments/i)
    ).toBeInTheDocument();
    expect(screen.getByText(/40 sats/i)).toBeInTheDocument();
    expect(screen.queryByText(/99 sats/i)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /Check & recover/i }));
    await waitFor(() =>
      expect(
        screen.getByText(/Recovered 40 sats back to your wallet/i)
      ).toBeInTheDocument()
    );
    expect(getPendingWalletMelts().map((r) => r.meltQuoteId)).toEqual([
      "q-other",
    ]);
  });
});
