import type { ReactNode } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import Wallet from "@/pages/wallet";
import { getLocalStorageData } from "@/utils/nostr/nostr-helper-functions";

const mockPush = jest.fn();

jest.mock("next/router", () => ({
  useRouter: () => ({ push: mockPush }),
}));

jest.mock("@/components/utility-components/protected-route", () => ({
  __esModule: true,
  default: ({ children }: { children: ReactNode }) => children,
}));

jest.mock("@/components/wallet/receive-button", () => () => <div />);
jest.mock("@/components/wallet/send-button", () => () => <div />);
jest.mock("@/components/wallet/mint-button", () => () => <div />);
jest.mock("@/components/wallet/pay-button", () => () => <div />);
jest.mock("@/components/wallet/transactions", () => () => <div />);
jest.mock("@/components/wallet/pending-payouts", () => () => <div />);

jest.mock("@/utils/nostr/nostr-helper-functions", () => ({
  getLocalStorageData: jest.fn(),
}));

const mockLoadMint = jest.fn();
const mockGetKeysets = jest.fn();

jest.mock("@cashu/cashu-ts", () => ({
  Mint: jest.fn().mockImplementation((url: string) => ({ url })),
  Wallet: jest.fn().mockImplementation((mint: { url: string }) => ({
    loadMint: () => mockLoadMint(mint.url),
    keyChain: {
      getKeysets: () => mockGetKeysets(mint.url),
    },
  })),
}));

const mockedGetLocalStorageData = getLocalStorageData as jest.Mock;

describe("Wallet page per-mint balances", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("renders total balance, Active badge, and per-mint breakdown across mints", async () => {
    mockedGetLocalStorageData.mockReturnValue({
      mints: ["https://mint-a.example", "https://mint-b.example"],
      tokens: [
        { id: "keyset-a", amount: 300 },
        { id: "keyset-b", amount: 700 },
      ],
    });
    mockLoadMint.mockResolvedValue(undefined);
    mockGetKeysets.mockImplementation(async (url: string) =>
      url === "https://mint-a.example"
        ? [{ id: "keyset-a" }]
        : [{ id: "keyset-b" }]
    );

    render(<Wallet />);

    expect(screen.getByText("1000 sats")).toBeInTheDocument();
    expect(screen.getByText("Active")).toBeInTheDocument();

    expect(
      await screen.findByText("https://mint-a.example: 300 sats")
    ).toBeInTheDocument();
    expect(
      await screen.findByText("https://mint-b.example: 700 sats")
    ).toBeInTheDocument();

    fireEvent.click(screen.getByText("https://mint-a.example: 300 sats"));
    expect(mockPush).toHaveBeenCalledWith("/settings/preferences");
  });

  it("isolates a failing active mint so remaining mints and unmapped proofs still render", async () => {
    const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});

    mockedGetLocalStorageData.mockReturnValue({
      mints: ["https://down-mint.example", "https://up-mint.example"],
      tokens: [
        { id: "down-keyset", amount: 250 },
        { id: "up-keyset", amount: 500 },
      ],
    });
    mockLoadMint.mockImplementation(async (url: string) => {
      if (url === "https://down-mint.example") {
        throw new Error("Mint unreachable");
      }
    });
    mockGetKeysets.mockResolvedValue([{ id: "up-keyset" }]);

    render(<Wallet />);

    await waitFor(() => {
      expect(
        screen.getByText("https://up-mint.example: 500 sats")
      ).toBeInTheDocument();
    });

    expect(screen.getByText("750 sats")).toBeInTheDocument();
    expect(
      screen.getByText("https://down-mint.example: 0 sats")
    ).toBeInTheDocument();
    expect(screen.getByText("(Unavailable)")).toBeInTheDocument();
    expect(screen.getByText("Other / Unmapped: 250 sats")).toBeInTheDocument();

    warnSpy.mockRestore();
  });
});
