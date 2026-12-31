import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import type { ReactNode } from "react";
import AgeGateHost, { AgeGateTrigger } from "../age-gate-host";
import { ProductContext } from "@/utils/context/context";
import { SignerContext } from "@/components/utility-components/nostr-context-provider";
import { writeAgeConfirmation } from "@/utils/age-restriction";
import type { NostrEvent } from "@/utils/types/types";

const mockBack = jest.fn();
const mockPush = jest.fn();
let mockRouter = {
  pathname: "/listing/[[...productId]]",
  query: { productId: "reserve" } as Record<string, unknown>,
  back: mockBack,
  push: mockPush,
};

jest.mock("next/router", () => ({
  useRouter: () => mockRouter,
}));

jest.mock("@heroui/react", () => ({
  Modal: ({ isOpen, children }: { isOpen?: boolean; children: ReactNode }) =>
    isOpen ? <div role="dialog">{children}</div> : null,
  ModalContent: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  ModalHeader: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ModalBody: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ModalFooter: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Button: ({
    children,
    onPress,
  }: {
    children: ReactNode;
    onPress?: () => void;
  }) => (
    <button type="button" onClick={onPress}>
      {children}
    </button>
  ),
}));

const listing: NostrEvent = {
  id: "listing-1",
  pubkey: "seller-pubkey",
  created_at: 1,
  kind: 30402,
  sig: "sig",
  content: "Reserve bottle",
  tags: [
    ["d", "reserve"],
    ["title", "Reserve"],
    ["price", "20", "USD"],
    ["image", "https://example.com/reserve.jpg"],
    ["content-warning", "age-restricted"],
    ["age-restriction", "21"],
  ],
};

function renderHost({
  pathname,
  query,
  focusedPubkey,
  events = [listing],
  pubkey = "buyer",
  trigger,
}: {
  pathname: string;
  query?: Record<string, unknown>;
  focusedPubkey?: string;
  events?: NostrEvent[];
  pubkey?: string;
  trigger?: ReactNode;
}) {
  mockRouter = {
    pathname,
    query: query ?? {},
    back: mockBack,
    push: mockPush,
  };
  return render(
    <SignerContext.Provider value={{ pubkey } as any}>
      <ProductContext.Provider
        value={{ productEvents: events, isLoading: false } as any}
      >
        <AgeGateHost focusedPubkey={focusedPubkey}>
          {trigger}
          <div>Page content</div>
        </AgeGateHost>
      </ProductContext.Provider>
    </SignerContext.Provider>
  );
}

describe("Age gate", () => {
  beforeEach(() => {
    window.localStorage.clear();
    mockBack.mockClear();
    mockPush.mockClear();
    Object.defineProperty(window, "history", {
      value: { length: 2 },
      writable: true,
    });
  });

  it("asks for confirmation when landing directly on a restricted listing", async () => {
    renderHost({
      pathname: "/listing/[[...productId]]",
      query: { productId: "reserve" },
      trigger: (
        <AgeGateTrigger
          enabled
          threshold={21}
          sellerPubkey="seller-pubkey"
          source="listing"
        />
      ),
    });

    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText(/at least 21 years old/i)).toBeInTheDocument();
  });

  it("asks for confirmation when landing on a store with restricted listings", async () => {
    renderHost({
      pathname: "/marketplace/[[...npub]]",
      focusedPubkey: "seller-pubkey",
      trigger: (
        <AgeGateTrigger
          enabled
          threshold={21}
          sellerPubkey="seller-pubkey"
          source="store"
        />
      ),
    });

    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(
      screen.getByText(/This shop has 21\+ listings/i)
    ).toBeInTheDocument();
  });

  it("remembers confirmation and skips the gate on the next visit", async () => {
    writeAgeConfirmation(21);
    renderHost({
      pathname: "/listing/[[...productId]]",
      query: { productId: "reserve" },
      trigger: (
        <AgeGateTrigger
          enabled
          threshold={21}
          sellerPubkey="seller-pubkey"
          source="listing"
        />
      ),
    });

    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    );
  });

  it("confirms age and closes the gate", async () => {
    renderHost({
      pathname: "/listing/[[...productId]]",
      query: { productId: "reserve" },
      trigger: (
        <AgeGateTrigger
          enabled
          threshold={21}
          sellerPubkey="seller-pubkey"
          source="listing"
        />
      ),
    });

    fireEvent.click(await screen.findByRole("button", { name: "Confirm" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    );
  });

  it("leaves the restricted page", async () => {
    renderHost({
      pathname: "/listing/[[...productId]]",
      query: { productId: "reserve" },
      trigger: (
        <AgeGateTrigger
          enabled
          threshold={21}
          sellerPubkey="seller-pubkey"
          source="listing"
        />
      ),
    });

    fireEvent.click(await screen.findByRole("button", { name: "Leave" }));
    expect(mockBack).toHaveBeenCalled();
  });
});
