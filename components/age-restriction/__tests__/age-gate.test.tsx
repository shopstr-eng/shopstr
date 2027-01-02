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
  isAuthStateResolved = true,
  trigger,
}: {
  pathname: string;
  query?: Record<string, unknown>;
  focusedPubkey?: string;
  events?: NostrEvent[];
  pubkey?: string;
  isAuthStateResolved?: boolean;
  trigger?: ReactNode;
}) {
  mockRouter = {
    pathname,
    query: query ?? {},
    back: mockBack,
    push: mockPush,
  };
  return render(
    <SignerContext.Provider value={{ pubkey, isAuthStateResolved } as any}>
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

  it("does not gate a shop whose only restricted listing is hidden", async () => {
    const hiddenRestricted: NostrEvent = {
      ...listing,
      id: "hidden-1",
      tags: [...listing.tags, ["visibility", "hidden"]],
    };
    const ordinary: NostrEvent = {
      ...listing,
      id: "mug-1",
      tags: [
        ["d", "mug"],
        ["title", "Mug"],
        ["price", "10", "USD"],
        ["image", "https://example.com/mug.jpg"],
      ],
    };
    renderHost({
      pathname: "/shop/[slug]",
      focusedPubkey: "seller-pubkey",
      events: [hiddenRestricted, ordinary],
      trigger: (
        <AgeGateTrigger
          enabled
          threshold={undefined}
          sellerPubkey="seller-pubkey"
          source="store"
        />
      ),
    });

    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    );
  });

  it("gates a buyer on /shop after auth resolves", async () => {
    renderHost({
      pathname: "/shop/[slug]",
      focusedPubkey: "seller-pubkey",
      pubkey: "buyer",
      isAuthStateResolved: true,
    });

    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });

  it("does not gate the seller on their own shop before or after the pubkey loads", async () => {
    const { rerender } = renderHost({
      pathname: "/shop/[slug]",
      focusedPubkey: "seller-pubkey",
      pubkey: undefined,
      isAuthStateResolved: false,
      trigger: (
        <AgeGateTrigger
          enabled
          threshold={21}
          sellerPubkey="seller-pubkey"
          source="store"
        />
      ),
    });

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    rerender(
      <SignerContext.Provider
        value={{ pubkey: "seller-pubkey", isAuthStateResolved: true } as any}
      >
        <ProductContext.Provider
          value={{ productEvents: [listing], isLoading: false } as any}
        >
          <AgeGateHost focusedPubkey="seller-pubkey">
            <AgeGateTrigger
              enabled
              threshold={21}
              sellerPubkey="seller-pubkey"
              source="store"
            />
            <div>Page content</div>
          </AgeGateHost>
        </ProductContext.Provider>
      </SignerContext.Provider>
    );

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
