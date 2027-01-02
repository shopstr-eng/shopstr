/** @jest-environment jsdom */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";
import PendingSwaps from "../pending-swaps";
import { SignerContext } from "@/components/utility-components/nostr-context-provider";
import {
  getPendingWalletSwaps,
  recordPendingWalletSwap,
} from "@/utils/cashu/pending-wallet-swaps";
import { STORAGE_KEYS } from "@/utils/storage";
import { Wallet as CashuWallet, type Proof } from "@cashu/cashu-ts";

const mockLoadMint = jest.fn();
const mockCheckProofsStates = jest.fn();

jest.mock("@cashu/cashu-ts", () => ({
  ...jest.requireActual("@cashu/cashu-ts"),
  Mint: jest.fn().mockImplementation((url: string) => ({ url })),
  Wallet: jest.fn().mockImplementation(() => ({
    loadMint: (...args: any[]) => mockLoadMint(...args),
    checkProofsStates: (...args: any[]) => mockCheckProofsStates(...args),
  })),
}));

const OWNER = "a".repeat(64);
const OLD_MINT = "https://old-mint.example";
const NEW_MINT = "https://new-mint.example";

const mkProof = (secret: string, amount: number): Proof =>
  ({
    id: "keyset-old",
    amount,
    secret,
    C: `C-${secret}`,
  }) as unknown as Proof;

describe("PendingSwaps", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    window.localStorage.clear();
    mockLoadMint.mockResolvedValue(undefined);
  });

  it("shows and recovers quarantined swaps from an inactive mint after switching active mint", async () => {
    const oldProof = mkProof("old-mint-secret", 250);
    window.localStorage.setItem(
      STORAGE_KEYS.MINTS,
      JSON.stringify([NEW_MINT, OLD_MINT])
    );
    window.localStorage.setItem(STORAGE_KEYS.TOKENS, JSON.stringify([]));
    recordPendingWalletSwap({
      swapId: "swap-old-mint",
      mintUrl: OLD_MINT,
      amount: 250,
      ownerPubkey: OWNER,
      quarantinedProofs: [oldProof],
      errorMessage: "timeout",
    });

    mockCheckProofsStates.mockResolvedValue([{ state: "UNSPENT" }]);

    render(
      <SignerContext.Provider value={{ pubkey: OWNER } as any}>
        <PendingSwaps />
      </SignerContext.Provider>
    );

    expect(
      await screen.findByText(
        /Send 250 sats \(250 sats quarantined\) · old-mint\.example/i
      )
    ).toBeInTheDocument();

    await userEvent.click(
      screen.getByRole("button", { name: /Check & recover/i })
    );

    await waitFor(() => {
      expect(CashuWallet).toHaveBeenCalled();
    });
    expect(
      await screen.findByText(
        /Recovered 250 sats \(1 unspent proof\(s\)\) back to your wallet/i
      )
    ).toBeInTheDocument();
    expect(
      JSON.parse(window.localStorage.getItem(STORAGE_KEYS.TOKENS) || "[]")
    ).toEqual([oldProof]);
    expect(getPendingWalletSwaps({ ownerPubkey: OWNER })).toEqual([]);
  });

  it("shows spent_unrecovered amount and allows dismissing the record", async () => {
    const spentProof = mkProof("spent-old-secret", 400);
    window.localStorage.setItem(
      STORAGE_KEYS.PENDING_WALLET_SWAPS,
      JSON.stringify([
        {
          swapId: "swap-spent-banner",
          mintUrl: OLD_MINT,
          amount: 400,
          ownerPubkey: OWNER,
          quarantinedProofs: [spentProof],
          status: "spent_unrecovered",
          spentAmount: 400,
          errorMessage: "timeout",
          createdAt: Date.now() - 120_000,
          updatedAt: Date.now() - 120_000,
        },
      ])
    );

    render(
      <SignerContext.Provider value={{ pubkey: OWNER } as any}>
        <PendingSwaps />
      </SignerContext.Provider>
    );

    expect(
      await screen.findByText(
        /The mint already spent 400 sats from this interrupted swap/i
      )
    ).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /Dismiss/i }));

    await waitFor(() => {
      expect(
        screen.queryByText(/The mint already spent 400 sats/i)
      ).not.toBeInTheDocument();
    });
    expect(getPendingWalletSwaps({ ownerPubkey: OWNER })).toEqual([]);
  });
});
