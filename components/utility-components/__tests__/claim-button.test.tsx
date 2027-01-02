import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import ClaimButton from "../claim-button";
import {
  NostrContext,
  SignerContext,
} from "@/components/utility-components/nostr-context-provider";
import {
  ProfileMapContext,
  ChatsContext,
  CashuWalletContext,
} from "@/utils/context/context";
import {
  getDecodedToken,
  getTokenMetadata,
  Wallet as CashuWallet,
} from "@cashu/cashu-ts";
import { generateKeys } from "@/utils/nostr/key-utilities";
import {
  getLocalStorageData,
  publishProofEvent,
  publishWalletEvent,
} from "@/utils/nostr/nostr-helper-functions";
import * as giftWrapHelpers from "@/utils/nostr/gift-wrap";
import {
  checkMintP2pkSupport,
  getSellerEscalationAtMs,
  parseP2PKProofSet,
} from "@/utils/cashu/p2pk-checkout";
import { safeSwap } from "@/utils/cashu/swap-retry-service";
import { safeMeltProofs } from "@/utils/cashu/melt-retry-service";
import {
  createPartialRedemption,
  combineAndRedeem,
  findIncomingEscrowPayload,
} from "@/utils/cashu/dispute-redemption";
import {
  fetchDisputeEvent,
  publishDisputeEvent,
  parseDisputeEvent,
} from "@/utils/nostr/dispute-records";
import { updateDisputeStatusWithSigner } from "@/utils/cashu/p2pk-escrow-records";
import { hashEscrowToken } from "@/utils/cashu/escrow-order-commitment";
import { STORAGE_KEYS } from "@/utils/storage";
import { TRANSACTION_TYPES } from "@/utils/types/types";

jest.setTimeout(15000);

// ── Module mocks ──────────────────────────────────────────────────────────────

jest.mock("@/utils/nostr/key-utilities", () => ({
  generateKeys: jest.fn(),
}));
jest.mock("@/utils/nostr/nostr-helper-functions", () => ({
  getLocalStorageData: jest.fn(),
  publishProofEvent: jest.fn(),
  publishWalletEvent: jest.fn(),
}));

jest.mock("@/utils/nostr/gift-wrap", () => ({
  constructGiftWrappedEvent: jest.fn(),
  constructMessageSeal: jest.fn(),
  constructMessageGiftWrap: jest.fn(),
  sendGiftWrappedMessageEvent: jest.fn(),
}));

jest.mock("@cashu/cashu-ts", () => ({
  ...jest.requireActual("@cashu/cashu-ts"),
  getDecodedToken: jest.fn(),
  getTokenMetadata: jest.fn(),
  getEncodedToken: jest.fn().mockReturnValue("cashuAtoken"),
  Mint: jest.fn().mockImplementation(() => ({})),
  Wallet: jest.fn().mockImplementation(() => ({
    loadMint: jest.fn().mockResolvedValue(undefined),
    checkProofsStates: jest.fn().mockResolvedValue([]),
    receive: jest.fn().mockResolvedValue([]),
    createMeltQuoteBolt11: jest.fn(),
  })),
}));

jest.mock("@heroui/react", () => {
  const React = require("react");
  const Passthrough = ({ children }: { children: any }) =>
    React.createElement("div", null, children);

  return {
    Modal: ({
      children,
      isDismissable,
      isOpen,
      onClose,
    }: {
      children: any;
      isDismissable?: boolean;
      isOpen: boolean;
      onClose?: () => void;
    }) =>
      isOpen
        ? React.createElement(
            "div",
            { role: "dialog" },
            isDismissable
              ? React.createElement(
                  "button",
                  { onClick: onClose, type: "button" },
                  "Close"
                )
              : null,
            children
          )
        : null,
    ModalContent: Passthrough,
    ModalBody: Passthrough,
    ModalHeader: Passthrough,
    Button: ({
      children,
      isDisabled,
      onClick,
      startContent,
    }: {
      children: any;
      isDisabled?: boolean;
      onClick?: () => void;
      startContent?: any;
    }) =>
      React.createElement(
        "button",
        { disabled: isDisabled, onClick, type: "button" },
        startContent,
        children
      ),
    Spinner: () => React.createElement("span", { "data-testid": "spinner" }),
  };
});

jest.mock("@/utils/cashu/p2pk-checkout", () => ({
  checkMintP2pkSupport: jest.fn().mockResolvedValue({ supported: true }),
  getSellerEscalationAtMs: jest.fn(
    ({ requestSentAtMs }: { requestSentAtMs: number }) =>
      requestSentAtMs + 48 * 60 * 60 * 1000
  ),
  parseP2PKProofSet: jest.fn().mockReturnValue({ p2pk: null }),
  pubkeysEqual: jest.fn(
    (left?: string, right?: string) => left?.slice(-64) === right?.slice(-64)
  ),
}));

jest.mock("@/utils/cashu/swap-retry-service", () => ({
  safeSwap: jest.fn(),
}));

jest.mock("@/utils/cashu/melt-retry-service", () => ({
  safeMeltProofs: jest.fn(),
}));

jest.mock("@/utils/cashu/dispute-redemption", () => ({
  createPartialRedemption: jest.fn(),
  combineAndRedeem: jest.fn(),
  findIncomingEscrowPayload: jest.fn(),
}));

jest.mock("@/utils/nostr/dispute-records", () => ({
  publishDisputeEvent: jest.fn(),
  fetchDisputeEvent: jest.fn(),
  parseDisputeEvent: jest.fn(),
}));

jest.mock("@/utils/cashu/p2pk-escrow-records", () => ({
  ...jest.requireActual("@/utils/cashu/p2pk-escrow-records"),
  updateDisputeStatusWithSigner: jest.fn(),
}));

jest.mock("next-themes", () => ({
  useTheme: () => ({ theme: "light" }),
}));

jest.mock("nostr-tools", () => ({
  nip19: {
    decode: jest.fn((key: string) => {
      const decoded = new Map<
        string,
        { type: string; data: string | Uint8Array }
      >([
        ["npub1sender", { type: "npub", data: "sender-random-pubkey" }],
        ["nsec1sender", { type: "nsec", data: new Uint8Array([1, 2, 3]) }],
        ["npub1receiver", { type: "npub", data: "receiver-random-pubkey" }],
        ["nsec1receiver", { type: "nsec", data: new Uint8Array([4, 5, 6]) }],
      ]);
      return decoded.get(key) ?? { type: "npub", data: "decoded-key" };
    }),
  },
}));

jest.mock("@getalby/lightning-tools", () => ({
  LightningAddress: jest.fn().mockImplementation(() => ({
    fetch: jest.fn().mockResolvedValue(undefined),
    requestInvoice: jest.fn().mockResolvedValue({
      paymentRequest: "lnbc1test",
    }),
  })),
}));

jest.mock("@heroicons/react/24/outline", () => ({
  ArrowDownTrayIcon: () => <div data-testid="arrow-icon" />,
  BoltIcon: () => <div data-testid="bolt-icon" />,
  CheckCircleIcon: () => <div data-testid="check-icon" />,
  XCircleIcon: () => <div data-testid="x-icon" />,
}));

// ── Typed mock handles ────────────────────────────────────────────────────────

const mockGetLocalStorageData = getLocalStorageData as jest.Mock;
const mockGetDecodedToken = getDecodedToken as jest.Mock;
const mockGetTokenMetadata = getTokenMetadata as jest.Mock;
const mockPublishProofEvent = publishProofEvent as jest.Mock;
const mockPublishWalletEvent = publishWalletEvent as jest.Mock;
const mockGenerateKeys = generateKeys as jest.Mock;
const mockCheckMintP2pkSupport = checkMintP2pkSupport as jest.Mock;
const mockGetSellerEscalationAtMs = getSellerEscalationAtMs as jest.Mock;
const mockParseP2PKProofSet = parseP2PKProofSet as jest.Mock;
const mockSafeSwap = safeSwap as jest.Mock;
const mockSafeMeltProofs = safeMeltProofs as jest.Mock;
const mockConstructGiftWrappedEvent =
  giftWrapHelpers.constructGiftWrappedEvent as jest.Mock;
const mockConstructMessageSeal =
  giftWrapHelpers.constructMessageSeal as jest.Mock;
const mockConstructMessageGiftWrap =
  giftWrapHelpers.constructMessageGiftWrap as jest.Mock;
const mockSendGiftWrappedMessageEvent =
  giftWrapHelpers.sendGiftWrappedMessageEvent as jest.Mock;
const mockCreatePartialRedemption = createPartialRedemption as jest.Mock;
const mockCombineAndRedeem = combineAndRedeem as jest.Mock;
const mockFindIncomingEscrowPayload = findIncomingEscrowPayload as jest.Mock;
const mockFetchDisputeEvent = fetchDisputeEvent as jest.Mock;
const mockPublishDisputeEvent = publishDisputeEvent as jest.Mock;
const mockParseDisputeEvent = parseDisputeEvent as jest.Mock;
const mockUpdateDisputeStatusWithSigner =
  updateDisputeStatusWithSigner as jest.Mock;
const MockCashuWallet = CashuWallet as jest.Mock;

// ── Shared fixtures ───────────────────────────────────────────────────────────

const CASHU_PRIVKEY = "aabbccdd".repeat(8); // 64-char hex
const CASHU_PUBKEY = "02aabbcc".padEnd(64, "0");
const SELLER_CASHU_PUBKEY = "02seller".padEnd(64, "0");

const mockProof = {
  id: "keyset1",
  amount: { toNumber: () => 100 },
  secret: "plain-secret",
  C: "C_plain_1",
};

const mockFreshProof = {
  id: "keyset1",
  amount: { toNumber: () => 100 },
  secret: "fresh-secret",
  C: "C_fresh_1",
};

const mockP2PKProof = {
  id: "keyset1",
  amount: { toNumber: () => 100 },
  secret: '["P2PK","{"data":"02seller","tags":[["locktime",9999999999]]}"]',
  C: "C_p2pk_1",
};

const mockParsedP2PK = {
  pubkey: "02seller" + "0".repeat(56),
  locktime: Math.floor(Date.now() / 1000) + 86400 * 7,
  refundKeys: ["02buyer" + "0".repeat(57)],
  expired: false,
  rawTags: [],
};

const mockBuyerMultisigP2PK = {
  ...mockParsedP2PK,
  pubkey: SELLER_CASHU_PUBKEY,
  pubkeys: [CASHU_PUBKEY],
  nSigs: 2,
};

const mockSellerMultisigP2PK = {
  ...mockParsedP2PK,
  pubkey: SELLER_CASHU_PUBKEY,
  pubkeys: [CASHU_PUBKEY],
  nSigs: 2,
};

const mockSigner = {
  getPubKey: jest.fn().mockResolvedValue("user-pubkey"),
  sign: jest.fn(),
  encrypt: jest.fn(),
  decrypt: jest.fn(),
} as any;

const mockNostr = { pool: {}, fetch: jest.fn().mockResolvedValue([]) } as any;

function makeMockWallet(overrides: Record<string, unknown> = {}) {
  return {
    loadMint: jest.fn().mockResolvedValue(undefined),
    decodeToken: jest.fn(() => mockGetDecodedToken()),
    checkProofsStates: jest
      .fn()
      .mockResolvedValue([{ state: "UNSPENT", Y: "Y1" }]),
    receive: jest.fn().mockResolvedValue([mockFreshProof]),
    createMeltQuoteBolt11: jest.fn().mockResolvedValue({
      amount: { toNumber: () => 95 },
      fee_reserve: { toNumber: () => 3 },
    }),
    ...overrides,
  };
}

// ── Render helper ─────────────────────────────────────────────────────────────

interface ProviderOptions {
  cashuPubkey?: string;
  /** Pass false to omit cashuPrivkey from the context (simulates wallet not loaded). */
  cashuPrivkey?: string | false;
  profileLud16?: string;
  userPubkey?: string;
  orderId?: string;
  buyerPubkey?: string;
  sellerPubkey?: string;
}

function renderClaimButton(
  token = "cashuAtoken",
  options: ProviderOptions = {}
) {
  const {
    cashuPubkey = CASHU_PUBKEY,
    cashuPrivkey: cashuPrivkeyOption = CASHU_PRIVKEY,
    profileLud16,
    userPubkey = "user-pubkey",
    orderId,
    buyerPubkey,
    sellerPubkey,
  } = options;
  // false means "explicitly absent" — distinct from undefined (use default)
  const cashuPrivkey =
    cashuPrivkeyOption === false ? undefined : cashuPrivkeyOption;
  const profileData = new Map<string, any>();
  profileData.set(userPubkey, {
    content: { lud16: profileLud16 ?? undefined },
  });

  return render(
    <NostrContext.Provider value={{ nostr: mockNostr } as any}>
      <SignerContext.Provider
        value={
          { signer: mockSigner, pubkey: userPubkey, isLoggedIn: true } as any
        }
      >
        <CashuWalletContext.Provider
          value={
            {
              cashuPubkey,
              cashuPrivkey,
              proofEvents: [],
              cashuMints: [],
              cashuProofs: [],
              isLoading: false,
            } as any
          }
        >
          <ProfileMapContext.Provider
            value={
              {
                profileData,
                isLoading: false,
                updateProfileData: jest.fn(),
              } as any
            }
          >
            <ChatsContext.Provider
              value={
                {
                  chatsMap: new Map(),
                  isLoading: false,
                  addNewlyCreatedMessageEvent: jest.fn(),
                  markAllMessagesAsRead: jest.fn(),
                  newOrderIds: new Set(),
                } as any
              }
            >
              <ClaimButton
                token={token}
                orderId={orderId}
                buyerPubkey={buyerPubkey}
                sellerPubkey={sellerPubkey}
              />
            </ChatsContext.Provider>
          </ProfileMapContext.Provider>
        </CashuWalletContext.Provider>
      </SignerContext.Provider>
    </NostrContext.Provider>
  );
}

// ── Setup ─────────────────────────────────────────────────────────────────────

beforeEach(() => {
  jest.clearAllMocks();
  Storage.prototype.setItem = jest.fn();
  mockGetLocalStorageData.mockReturnValue({
    mints: [],
    tokens: [],
    history: [],
  });
  mockPublishProofEvent.mockResolvedValue(undefined);
  mockPublishWalletEvent.mockResolvedValue(undefined);
  mockCheckMintP2pkSupport.mockResolvedValue({ supported: true });
  let generatedKeyPairIndex = 0;
  mockGenerateKeys.mockImplementation(async () => {
    const keyPair =
      generatedKeyPairIndex === 0
        ? { nsec: "nsec1sender", npub: "npub1sender" }
        : { nsec: "nsec1receiver", npub: "npub1receiver" };
    generatedKeyPairIndex += 1;
    return keyPair;
  });
  mockConstructGiftWrappedEvent.mockResolvedValue({
    id: "gift-wrapped-message-event",
    content: "Overpaid fee change: cashuAtoken",
    kind: 14,
    pubkey: "sender-random-pubkey",
    created_at: 1,
    tags: [],
  });
  mockConstructMessageSeal.mockResolvedValue({
    id: "sealed-event",
  });
  mockConstructMessageGiftWrap.mockResolvedValue({
    id: "gift-wrap-event",
  });
  mockSendGiftWrappedMessageEvent.mockResolvedValue(undefined);
  mockUpdateDisputeStatusWithSigner.mockResolvedValue(undefined);
  mockNostr.fetch.mockResolvedValue([]);
  mockFindIncomingEscrowPayload.mockResolvedValue(null);
  mockFetchDisputeEvent.mockResolvedValue(null);
  mockPublishDisputeEvent.mockResolvedValue(undefined);
  mockParseDisputeEvent.mockReturnValue(null);
  mockCreatePartialRedemption.mockResolvedValue({
    proofs: [mockP2PKProof],
    partialSigs: ["own-sig"],
  });
  mockCombineAndRedeem.mockResolvedValue({ success: true });
  // Default: plain token, no P2PK
  mockGetTokenMetadata.mockReturnValue({
    mint: "https://testmint.com",
    unit: "sat",
  });
  mockGetDecodedToken.mockReturnValue({
    mint: "https://testmint.com",
    proofs: [mockProof],
  });
  mockParseP2PKProofSet.mockReturnValue({ p2pk: null });
  MockCashuWallet.mockImplementation(() => makeMockWallet());
});

// ── Tests ─────────────────────────────────────────────────────────────────────

function expectReceiveStoredBeforeSigning() {
  const writes = (Storage.prototype.setItem as jest.Mock).mock.calls;
  const history = writes.find(([key]) => key === "history");
  expect(history).toBeDefined();
  expect(JSON.parse(history![1])).toEqual([
    {
      type: TRANSACTION_TYPES.RECEIVE,
      amount: 100,
      date: expect.any(Number),
    },
  ]);
  expect(Storage.prototype.setItem).toHaveBeenCalledWith(
    "mints",
    JSON.stringify(["https://testmint.com"])
  );
  expect(mockPublishWalletEvent).not.toHaveBeenCalled();
}

describe("ClaimButton — non-P2PK token (regression)", () => {
  test("loads the mint and decodes with wallet.decodeToken instead of getDecodedToken", async () => {
    const loadMint = jest.fn().mockResolvedValue(undefined);
    const decodeToken = jest.fn().mockReturnValue({
      mint: "https://testmint.com",
      proofs: [mockProof],
    });
    MockCashuWallet.mockImplementation(() =>
      makeMockWallet({ loadMint, decodeToken })
    );

    renderClaimButton("cashuAtoken");

    expect(await screen.findByText(/Claim: 100/i)).toBeInTheDocument();
    expect(mockGetTokenMetadata).toHaveBeenCalledWith("cashuAtoken");
    expect(loadMint).toHaveBeenCalled();
    expect(decodeToken).toHaveBeenCalledWith("cashuAtoken");
    expect(loadMint.mock.invocationCallOrder[0]!).toBeLessThan(
      decodeToken.mock.invocationCallOrder[0]!
    );
    expect(mockGetDecodedToken).not.toHaveBeenCalled();
  });

  test("loads the mint before checking whether claim proofs are spent", async () => {
    const loadMint = jest.fn().mockResolvedValue(undefined);
    const checkProofsStates = jest
      .fn()
      .mockResolvedValue([{ state: "SPENT", Y: "Y1" }]);
    MockCashuWallet.mockImplementation(() =>
      makeMockWallet({ loadMint, checkProofsStates })
    );

    renderClaimButton();
    fireEvent.click(await screen.findByRole("button", { name: /Claim/i }));

    await waitFor(() => expect(checkProofsStates).toHaveBeenCalled());
    expect(loadMint).toHaveBeenCalled();
    expect(loadMint.mock.invocationCallOrder[0]!).toBeLessThan(
      checkProofsStates.mock.invocationCallOrder[0]!
    );
    expect(
      await screen.findByRole("button", { name: /Claimed:/i })
    ).toBeInTheDocument();
  });

  test("renders claim button with amount", async () => {
    renderClaimButton();
    expect(await screen.findByText(/Claim: 100/i)).toBeInTheDocument();
  });

  test("opens claim-type modal on click for plain token", async () => {
    renderClaimButton();
    const btn = await screen.findByRole("button", { name: /Claim/i });
    fireEvent.click(btn);
    expect(
      await screen.findByText(/claim the token directly/i)
    ).toBeInTheDocument();
  });

  test("receive path swaps plain proofs at the mint and stores the fresh proofs", async () => {
    renderClaimButton();
    fireEvent.click(await screen.findByRole("button", { name: /Claim/i }));
    fireEvent.click(await screen.findByRole("button", { name: /^Receive$/i }));

    await waitFor(() =>
      expect(mockPublishProofEvent).toHaveBeenCalledWith(
        mockNostr,
        mockSigner,
        "https://testmint.com",
        [mockFreshProof],
        "in",
        "100"
      )
    );
    // The buyer still knows the plain proofs' secrets, so they must be
    // swapped for new proofs before the seller keeps them.
    const walletInstance = MockCashuWallet.mock.results[0]!.value;
    expect(walletInstance.receive).toHaveBeenCalledWith([mockProof]);
    expect(Storage.prototype.setItem).toHaveBeenCalledWith(
      "tokens",
      JSON.stringify([mockFreshProof])
    );
    expect(Storage.prototype.setItem).not.toHaveBeenCalledWith(
      "tokens",
      JSON.stringify([mockProof])
    );
  });

  test("receive path stores the fresh proofs before publishing them", async () => {
    // A signer prompt that is never answered (e.g. the tab is closed).
    mockPublishProofEvent.mockImplementationOnce(() => new Promise(() => {}));
    renderClaimButton();
    fireEvent.click(await screen.findByRole("button", { name: /Claim/i }));
    fireEvent.click(await screen.findByRole("button", { name: /^Receive$/i }));

    await waitFor(() => expect(mockPublishProofEvent).toHaveBeenCalled());
    expectReceiveStoredBeforeSigning();
    expect(Storage.prototype.setItem).toHaveBeenCalledWith(
      "tokens",
      JSON.stringify([mockFreshProof])
    );
  });

  test("keeps wallet updates made during the swap and skips a known mint", async () => {
    const previous = { type: TRANSACTION_TYPES.SEND, amount: 20, date: 123 };
    const otherProof = { ...mockFreshProof, secret: "other", C: "C_other" };
    MockCashuWallet.mockImplementation(() =>
      makeMockWallet({
        receive: jest.fn().mockImplementation(async () => {
          mockGetLocalStorageData.mockReturnValue({
            mints: ["https://testmint.com"],
            tokens: [otherProof],
            history: [previous],
          });
          return [mockFreshProof];
        }),
      })
    );
    renderClaimButton();
    fireEvent.click(await screen.findByRole("button", { name: /Claim/i }));
    fireEvent.click(await screen.findByRole("button", { name: /^Receive$/i }));
    await waitFor(() => expect(mockPublishProofEvent).toHaveBeenCalled());

    expect(Storage.prototype.setItem).toHaveBeenCalledWith(
      "tokens",
      JSON.stringify([otherProof, mockFreshProof])
    );
    const writes = (Storage.prototype.setItem as jest.Mock).mock.calls;
    const history = writes.filter(([key]) => key === "history");
    expect(history).toHaveLength(1);
    expect(JSON.parse(history[0]![1])).toEqual([
      expect.objectContaining({ amount: 100 }),
      previous,
    ]);
    expect(Storage.prototype.setItem).not.toHaveBeenCalledWith(
      "mints",
      expect.anything()
    );
    expect(mockPublishWalletEvent).not.toHaveBeenCalled();
  });

  test("receive path stores nothing when the mint refuses the swap", async () => {
    MockCashuWallet.mockImplementation(() =>
      makeMockWallet({
        receive: jest.fn().mockRejectedValue(new Error("Token already spent")),
      })
    );
    renderClaimButton();
    fireEvent.click(await screen.findByRole("button", { name: /Claim/i }));
    fireEvent.click(await screen.findByRole("button", { name: /^Receive$/i }));

    const walletInstance = MockCashuWallet.mock.results[0]!.value;
    await waitFor(() => expect(walletInstance.receive).toHaveBeenCalled());
    expect(mockPublishProofEvent).not.toHaveBeenCalled();
    expect(Storage.prototype.setItem).not.toHaveBeenCalledWith(
      "history",
      expect.anything()
    );
    expect(Storage.prototype.setItem).not.toHaveBeenCalledWith(
      "mints",
      expect.anything()
    );
    expect(Storage.prototype.setItem).not.toHaveBeenCalledWith(
      "tokens",
      expect.anything()
    );
  });

  test("redeem path passes NO privkey to safeSwap for plain token", async () => {
    mockSafeSwap.mockResolvedValue({
      status: "swapped",
      keep: [],
      send: [mockProof],
    });
    mockSafeMeltProofs.mockResolvedValue({
      status: "paid",
      changeProofs: [],
    });
    renderClaimButton("cashuAtoken", { profileLud16: "seller@getalby.com" });

    fireEvent.click(await screen.findByRole("button", { name: /Claim/i }));
    fireEvent.click(await screen.findByRole("button", { name: /^Redeem$/i }));

    await waitFor(() => expect(mockSafeSwap).toHaveBeenCalled());

    const swapArgs = mockSafeSwap.mock.calls[0];
    const sendConfig = swapArgs[3].sendConfig;
    expect(sendConfig.privkey).toBeUndefined();
    expect(sendConfig.includeFees).toBe(true);
  });
});

describe("ClaimButton — P2PK guard: missing cashuPrivkey", () => {
  // Helper: render a P2PK token with no privkey, then wait for the p2pk
  // state to commit before clicking. We rely on the data-testid="p2pk-detected"
  // sentinel rendered by claim-button when p2pk state is non-null; this is the
  // only reliable synchronization point in React 19 where the [proofs] useEffect
  // commit may happen after findByRole would otherwise resolve.
  async function setupAndClickGuard() {
    mockGetDecodedToken.mockReturnValue({
      mint: "https://testmint.com",
      proofs: [mockP2PKProof],
    });
    mockParseP2PKProofSet.mockReturnValue({ p2pk: mockParsedP2PK });

    renderClaimButton("cashuAtoken", { cashuPrivkey: false });

    // findByTestId waits (with retries) until the p2pk state has committed
    // and the sentinel element is in the DOM.
    await screen.findByTestId("p2pk-detected");

    fireEvent.click(screen.getByRole("button", { name: /Claim/i }));
  }

  test("shows 'Wallet not ready' modal when privkey is absent and proof is P2PK locked", async () => {
    await setupAndClickGuard();

    expect(await screen.findByText(/Wallet not ready/i)).toBeInTheDocument();
    expect(
      screen.getByText(/Cashu wallet identity not yet available/i)
    ).toBeInTheDocument();
    // Must not show the claim-type modal
    expect(
      screen.queryByText(/claim the token directly/i)
    ).not.toBeInTheDocument();
  });

  test("does not call wallet.receive when privkey is absent", async () => {
    await setupAndClickGuard();

    await screen.findByText(/Wallet not ready/i);

    const walletInstance = MockCashuWallet.mock.results[0]!.value;
    expect(walletInstance.receive).not.toHaveBeenCalled();
  });

  test("button remains enabled after dismissing the wallet-not-ready modal", async () => {
    await setupAndClickGuard();
    await screen.findByText(/Wallet not ready/i);

    fireEvent.click(screen.getByRole("button", { name: /close/i }));

    await waitFor(() =>
      expect(screen.queryByText(/Wallet not ready/i)).not.toBeInTheDocument()
    );
    const claimBtn = screen.getByRole("button", { name: /Claim/i });
    expect(claimBtn).not.toBeDisabled();
  });
});

describe("ClaimButton — P2PK receive path", () => {
  beforeEach(() => {
    mockGetDecodedToken.mockReturnValue({
      mint: "https://testmint.com",
      proofs: [mockP2PKProof],
    });
    mockParseP2PKProofSet.mockReturnValue({ p2pk: mockParsedP2PK });
    MockCashuWallet.mockImplementation(() =>
      makeMockWallet({
        createMeltQuoteBolt11: jest.fn(),
      })
    );
  });

  test("calls wallet.loadMint() before wallet.receive()", async () => {
    renderClaimButton();

    fireEvent.click(await screen.findByRole("button", { name: /Claim/i }));
    fireEvent.click(await screen.findByRole("button", { name: /^Receive$/i }));

    const walletInstance = MockCashuWallet.mock.results[0]!.value;
    await waitFor(() => expect(walletInstance.receive).toHaveBeenCalled());
    // loadMint must be called before receive
    const loadMintOrder = walletInstance.loadMint.mock.invocationCallOrder[0];
    const receiveOrder = walletInstance.receive.mock.invocationCallOrder[0];
    expect(loadMintOrder).toBeLessThan(receiveOrder);
  });

  test("passes cashuPrivkey into wallet.receive() config", async () => {
    renderClaimButton();

    fireEvent.click(await screen.findByRole("button", { name: /Claim/i }));
    fireEvent.click(await screen.findByRole("button", { name: /^Receive$/i }));

    const walletInstance = MockCashuWallet.mock.results[0]!.value;
    await waitFor(() => expect(walletInstance.receive).toHaveBeenCalled());

    const [receivedProofs, config] = walletInstance.receive.mock.calls[0];
    expect(receivedProofs).toEqual([mockP2PKProof]);
    expect(config.privkey).toBe(CASHU_PRIVKEY);
  });

  test("publishes freshProofs (not locked proofs) to Nostr", async () => {
    renderClaimButton();

    fireEvent.click(await screen.findByRole("button", { name: /Claim/i }));
    fireEvent.click(await screen.findByRole("button", { name: /^Receive$/i }));

    await waitFor(() =>
      expect(mockPublishProofEvent).toHaveBeenCalledWith(
        mockNostr,
        mockSigner,
        "https://testmint.com",
        [mockFreshProof],
        "in",
        "100"
      )
    );
    // Original locked proof must not be published
    expect(mockPublishProofEvent).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      [mockP2PKProof],
      expect.anything(),
      expect.anything()
    );
  });

  test("stores freshProofs (not locked proofs) in localStorage", async () => {
    renderClaimButton();

    fireEvent.click(await screen.findByRole("button", { name: /Claim/i }));
    fireEvent.click(await screen.findByRole("button", { name: /^Receive$/i }));

    await waitFor(() =>
      expect(Storage.prototype.setItem).toHaveBeenCalledWith(
        "tokens",
        JSON.stringify([mockFreshProof])
      )
    );
    // Original locked proof must not be stored
    expect(Storage.prototype.setItem).not.toHaveBeenCalledWith(
      "tokens",
      JSON.stringify([mockP2PKProof])
    );
  });

  test("stores freshProofs before publishing them", async () => {
    // A signer prompt that is never answered (e.g. the tab is closed).
    mockPublishProofEvent.mockImplementationOnce(() => new Promise(() => {}));
    renderClaimButton();

    fireEvent.click(await screen.findByRole("button", { name: /Claim/i }));
    fireEvent.click(await screen.findByRole("button", { name: /^Receive$/i }));

    await waitFor(() => expect(mockPublishProofEvent).toHaveBeenCalled());
    expectReceiveStoredBeforeSigning();
    expect(Storage.prototype.setItem).toHaveBeenCalledWith(
      "tokens",
      JSON.stringify([mockFreshProof])
    );
  });

  test("shows success modal after P2PK receive", async () => {
    renderClaimButton();

    fireEvent.click(await screen.findByRole("button", { name: /Claim/i }));
    fireEvent.click(await screen.findByRole("button", { name: /^Receive$/i }));

    expect(
      await screen.findByText("Token successfully claimed!")
    ).toBeInTheDocument();
  });

  test("shows error when wallet.receive() throws", async () => {
    MockCashuWallet.mockImplementation(() =>
      makeMockWallet({
        checkProofsStates: jest.fn().mockResolvedValue([]),
        receive: jest.fn().mockRejectedValue(new Error("Mint rejected proof")),
        createMeltQuoteBolt11: jest.fn(),
      })
    );

    renderClaimButton();

    fireEvent.click(await screen.findByRole("button", { name: /Claim/i }));
    fireEvent.click(await screen.findByRole("button", { name: /^Receive$/i }));

    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: /Invalid Token/i })
      ).toBeInTheDocument()
    );
  });

  test("blocks P2PK receive when the mint does not advertise P2PK support", async () => {
    mockCheckMintP2pkSupport.mockResolvedValue({
      supported: false,
      reason: "Unsupported P2PK mint",
    });
    renderClaimButton();

    fireEvent.click(await screen.findByRole("button", { name: /Claim/i }));
    fireEvent.click(await screen.findByRole("button", { name: /^Receive$/i }));

    const walletInstance = MockCashuWallet.mock.results[0]!.value;
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: /Invalid Token/i })
      ).toBeInTheDocument()
    );
    expect(mockCheckMintP2pkSupport).toHaveBeenCalledWith(
      "https://testmint.com"
    );
    expect(walletInstance.receive).not.toHaveBeenCalled();
    expect(mockPublishProofEvent).not.toHaveBeenCalled();
  });
});

describe("ClaimButton — P2PK redeem path", () => {
  beforeEach(() => {
    mockGetDecodedToken.mockReturnValue({
      mint: "https://testmint.com",
      proofs: [mockP2PKProof],
    });
    mockParseP2PKProofSet.mockReturnValue({ p2pk: mockParsedP2PK });
    MockCashuWallet.mockImplementation(() => makeMockWallet());
    mockSafeSwap.mockResolvedValue({
      status: "swapped",
      keep: [],
      send: [mockP2PKProof],
    });
    mockSafeMeltProofs.mockResolvedValue({
      status: "paid",
      changeProofs: [],
    });
  });

  test("passes privkey to safeSwap sendConfig for P2PK proof", async () => {
    renderClaimButton("cashuAtoken", { profileLud16: "seller@getalby.com" });

    fireEvent.click(await screen.findByRole("button", { name: /Claim/i }));
    fireEvent.click(await screen.findByRole("button", { name: /^Redeem$/i }));

    await waitFor(() => expect(mockSafeSwap).toHaveBeenCalled());

    const swapArgs = mockSafeSwap.mock.calls[0];
    const sendConfig = swapArgs[3].sendConfig;
    expect(sendConfig.privkey).toBe(CASHU_PRIVKEY);
    expect(sendConfig.includeFees).toBe(true);
  });

  test("shows redemption success modal when melt succeeds", async () => {
    renderClaimButton("cashuAtoken", { profileLud16: "seller@getalby.com" });

    fireEvent.click(await screen.findByRole("button", { name: /Claim/i }));
    fireEvent.click(await screen.findByRole("button", { name: /^Redeem$/i }));

    expect(
      await screen.findByText("Token successfully redeemed!")
    ).toBeInTheDocument();
  });

  test("saves overpaid fee change directly to the wallet instead of sending a DM", async () => {
    const meltChangeProof = {
      id: "keyset1",
      amount: 3,
      secret: "melt-change-secret",
      C: "C_melt_change",
    };
    const storageMap: Record<string, string> = {
      [STORAGE_KEYS.TOKENS]: JSON.stringify([]),
      [STORAGE_KEYS.MINTS]: JSON.stringify([]),
      [STORAGE_KEYS.HISTORY]: JSON.stringify([]),
    };
    const originalGetItem = Storage.prototype.getItem;
    Storage.prototype.getItem = jest.fn(
      (key: string) => storageMap[key] ?? null
    );
    Storage.prototype.setItem = jest.fn((key: string, value: string) => {
      storageMap[key] = value;
    });
    mockGetLocalStorageData.mockImplementation(() => ({
      mints: JSON.parse(storageMap[STORAGE_KEYS.MINTS] ?? "[]"),
      tokens: JSON.parse(storageMap[STORAGE_KEYS.TOKENS] ?? "[]"),
      history: JSON.parse(storageMap[STORAGE_KEYS.HISTORY] ?? "[]"),
    }));
    mockSafeSwap.mockResolvedValue({
      status: "swapped",
      keep: [mockFreshProof],
      send: [mockP2PKProof],
    });
    mockSafeMeltProofs.mockResolvedValue({
      status: "paid",
      meltQuote: { quote: "paid-change-quote" },
      changeProofs: [meltChangeProof],
    });

    try {
      renderClaimButton("cashuAtoken", { profileLud16: "seller@getalby.com" });

      fireEvent.click(await screen.findByRole("button", { name: /Claim/i }));
      fireEvent.click(await screen.findByRole("button", { name: /^Redeem$/i }));

      expect(
        await screen.findByText("Token successfully redeemed!")
      ).toBeInTheDocument();

      expect(mockSendGiftWrappedMessageEvent).not.toHaveBeenCalled();
      expect(mockConstructGiftWrappedEvent).not.toHaveBeenCalled();
      expect(JSON.parse(storageMap[STORAGE_KEYS.TOKENS]!)).toEqual([
        expect.objectContaining({
          id: "keyset1",
          secret: "fresh-secret",
          C: "C_fresh_1",
        }),
        meltChangeProof,
      ]);
      expect(
        JSON.parse(storageMap[STORAGE_KEYS.PENDING_WALLET_MELTS] ?? "[]")
      ).toEqual([]);
      expect(mockPublishProofEvent).toHaveBeenCalledWith(
        mockNostr,
        mockSigner,
        "https://testmint.com",
        [mockFreshProof],
        "in",
        "100"
      );
      expect(mockPublishProofEvent).toHaveBeenCalledWith(
        mockNostr,
        mockSigner,
        "https://testmint.com",
        [meltChangeProof],
        "in",
        "3"
      );
    } finally {
      Storage.prototype.getItem = originalGetItem;
    }
  });

  test("redeem without lnurl falls back to receive path using wallet.receive()", async () => {
    // No lud16 → lnurl stays "invalid" → redeem falls through to receive(true)
    renderClaimButton("cashuAtoken", { profileLud16: undefined });

    fireEvent.click(await screen.findByRole("button", { name: /Claim/i }));
    fireEvent.click(await screen.findByRole("button", { name: /^Redeem$/i }));

    const walletInstance = MockCashuWallet.mock.results[0]!.value;
    await waitFor(() => expect(walletInstance.receive).toHaveBeenCalled());

    const [, config] = walletInstance.receive.mock.calls[0];
    expect(config.privkey).toBe(CASHU_PRIVKEY);
    // safeSwap must NOT be called since we went through receive() not redeem()
    expect(mockSafeSwap).not.toHaveBeenCalled();
  });

  test("blocks P2PK Lightning redeem when the mint does not advertise P2PK support", async () => {
    mockCheckMintP2pkSupport.mockResolvedValue({
      supported: false,
      reason: "Unsupported P2PK mint",
    });
    renderClaimButton("cashuAtoken", { profileLud16: "seller@getalby.com" });

    fireEvent.click(await screen.findByRole("button", { name: /Claim/i }));
    fireEvent.click(await screen.findByRole("button", { name: /^Redeem$/i }));

    await waitFor(() =>
      expect(screen.getByText("Token redemption failed!")).toBeInTheDocument()
    );
    expect(mockCheckMintP2pkSupport).toHaveBeenCalledWith(
      "https://testmint.com"
    );
    expect(mockSafeSwap).not.toHaveBeenCalled();
  });
});

// ── Refund path fixtures ──────────────────────────────────────────────────────

// refundKeys use "02"+x-only format (cashu-ts Lt normalization)
const mockParsedP2PKExpired = {
  pubkey: "02seller" + "0".repeat(56),
  locktime: Math.floor(Date.now() / 1000) - 1, // already past
  refundKeys: ["02" + CASHU_PUBKEY], // buyer's key in refund list
  expired: true,
  rawTags: [],
};

// Same proof but with an expired ParsedP2PK
const mockParsedP2PKExpiredUnauthorized = {
  ...mockParsedP2PKExpired,
  refundKeys: ["02" + "cccccccc".repeat(8)], // different key — not our wallet
};

const mockParsedP2PKNotExpired = {
  ...mockParsedP2PKExpired,
  locktime: Math.floor(Date.now() / 1000) + 86400 * 7,
  expired: false,
};

describe("ClaimButton — P2PK refund path", () => {
  beforeEach(() => {
    mockGetDecodedToken.mockReturnValue({
      mint: "https://testmint.com",
      proofs: [mockP2PKProof],
    });
    MockCashuWallet.mockImplementation(() =>
      makeMockWallet({
        createMeltQuoteBolt11: jest.fn(),
      })
    );
  });

  // Helper: render with an expired P2PK proof that authorizes this wallet,
  // then wait for the sentinel to confirm p2pk state has committed.
  async function renderExpiredRefundScenario(
    authorized = true,
    options: ProviderOptions = {}
  ) {
    mockParseP2PKProofSet.mockReturnValue({
      p2pk: authorized
        ? mockParsedP2PKExpired
        : mockParsedP2PKExpiredUnauthorized,
    });
    renderClaimButton("cashuAtoken", options);
    await screen.findByTestId("p2pk-detected");
  }

  test("shows Refund button when locktime expired and wallet key is in refundKeys", async () => {
    await renderExpiredRefundScenario();
    expect(
      await screen.findByRole("button", { name: /^Refund:/i })
    ).toBeInTheDocument();
  });

  test("does not show Refund button when locktime has not expired", async () => {
    mockParseP2PKProofSet.mockReturnValue({ p2pk: mockParsedP2PKNotExpired });
    renderClaimButton();
    await screen.findByTestId("p2pk-detected");
    expect(
      screen.queryByRole("button", { name: /^Refund:/i })
    ).not.toBeInTheDocument();
  });

  test("does not show Refund button when wallet key is not in refundKeys", async () => {
    await renderExpiredRefundScenario(false);
    expect(
      screen.queryByRole("button", { name: /^Refund:/i })
    ).not.toBeInTheDocument();
  });

  test("shows wallet-not-ready modal instead of refunding when cashuPrivkey is absent", async () => {
    await renderExpiredRefundScenario(true, { cashuPrivkey: false });

    fireEvent.click(screen.getByRole("button", { name: /^Refund:/i }));

    expect(await screen.findByText(/Wallet not ready/i)).toBeInTheDocument();
    const walletInstance = MockCashuWallet.mock.results[0]!.value;
    expect(walletInstance.receive).not.toHaveBeenCalled();
  });

  test("calls wallet.loadMint() then wallet.receive() with privkey on refund click", async () => {
    await renderExpiredRefundScenario();
    fireEvent.click(screen.getByRole("button", { name: /^Refund:/i }));

    const walletInstance = MockCashuWallet.mock.results[0]!.value;
    await waitFor(() => expect(walletInstance.receive).toHaveBeenCalled());

    const loadMintOrder = walletInstance.loadMint.mock.invocationCallOrder[0];
    const receiveOrder = walletInstance.receive.mock.invocationCallOrder[0];
    expect(loadMintOrder).toBeLessThan(receiveOrder);

    const [receivedProofs, config] = walletInstance.receive.mock.calls[0];
    expect(receivedProofs).toEqual([mockP2PKProof]);
    expect(config.privkey).toBe(CASHU_PRIVKEY);
  });

  test("stores the refund and its history before publishing", async () => {
    mockPublishProofEvent.mockImplementationOnce(() => new Promise(() => {}));
    await renderExpiredRefundScenario();
    fireEvent.click(screen.getByRole("button", { name: /^Refund:/i }));

    await waitFor(() => expect(mockPublishProofEvent).toHaveBeenCalled());
    expectReceiveStoredBeforeSigning();
    await waitFor(() =>
      expect(Storage.prototype.setItem).toHaveBeenCalledWith(
        "tokens",
        JSON.stringify([mockFreshProof])
      )
    );
    expect(Storage.prototype.setItem).not.toHaveBeenCalledWith(
      "tokens",
      JSON.stringify([mockP2PKProof])
    );
  });

  test("publishes freshProofs (not locked proofs) to Nostr after refund", async () => {
    await renderExpiredRefundScenario();
    fireEvent.click(screen.getByRole("button", { name: /^Refund:/i }));

    await waitFor(() =>
      expect(mockPublishProofEvent).toHaveBeenCalledWith(
        mockNostr,
        mockSigner,
        "https://testmint.com",
        [mockFreshProof],
        "in",
        "100"
      )
    );
  });

  test("shows 'Refund successful!' modal after successful refund", async () => {
    await renderExpiredRefundScenario();
    fireEvent.click(screen.getByRole("button", { name: /^Refund:/i }));

    expect(await screen.findByText("Refund successful!")).toBeInTheDocument();
    expect(screen.getByText(/funds have been returned/i)).toBeInTheDocument();
  });

  test("refund button shows 'Refunded' text and is disabled after success", async () => {
    await renderExpiredRefundScenario();
    fireEvent.click(screen.getByRole("button", { name: /^Refund:/i }));

    await screen.findByText("Refund successful!");

    // The modal opens and the background becomes aria-hidden; query with
    // hidden:true to confirm the button state regardless of focus trap.
    const refundBtn = screen.getByRole("button", {
      name: /^Refunded:/i,
      hidden: true,
    });
    expect(refundBtn).toBeDisabled();
  });

  test("refund does not open the claim-type modal", async () => {
    await renderExpiredRefundScenario();
    fireEvent.click(screen.getByRole("button", { name: /^Refund:/i }));

    await screen.findByText("Refund successful!");
    expect(
      screen.queryByText(/claim the token directly/i)
    ).not.toBeInTheDocument();
  });

  test("shows error when mint rejects refund (wallet.receive throws)", async () => {
    MockCashuWallet.mockImplementation(() =>
      makeMockWallet({
        checkProofsStates: jest.fn().mockResolvedValue([]),
        receive: jest
          .fn()
          .mockRejectedValue(new Error("Locktime not yet expired")),
        createMeltQuoteBolt11: jest.fn(),
      })
    );

    await renderExpiredRefundScenario();
    fireEvent.click(screen.getByRole("button", { name: /^Refund:/i }));

    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: /Invalid Token/i })
      ).toBeInTheDocument()
    );
  });

  test("blocks refund when the mint does not advertise P2PK support", async () => {
    mockCheckMintP2pkSupport.mockResolvedValue({
      supported: false,
      reason: "Unsupported P2PK mint",
    });

    await renderExpiredRefundScenario();
    fireEvent.click(screen.getByRole("button", { name: /^Refund:/i }));

    const walletInstance = MockCashuWallet.mock.results[0]!.value;
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: /Invalid Token/i })
      ).toBeInTheDocument()
    );
    expect(mockCheckMintP2pkSupport).toHaveBeenCalledWith(
      "https://testmint.com"
    );
    expect(walletInstance.receive).not.toHaveBeenCalled();
  });

  test("non-P2PK tokens do not show a Refund button", async () => {
    mockParseP2PKProofSet.mockReturnValue({ p2pk: null });
    mockGetDecodedToken.mockReturnValue({
      mint: "https://testmint.com",
      proofs: [mockProof],
    });
    renderClaimButton();
    await screen.findByRole("button", { name: /^Claim:/i });
    expect(
      screen.queryByRole("button", { name: /^Refund:/i })
    ).not.toBeInTheDocument();
  });
});

describe("ClaimButton — dispute escrow", () => {
  beforeEach(() => {
    mockGetDecodedToken.mockReturnValue({
      mint: "https://testmint.com",
      proofs: [mockP2PKProof],
    });
    MockCashuWallet.mockImplementation(() => makeMockWallet());
  });

  test("opens a buyer dispute only after arbiter details and discovery event are durable", async () => {
    const originalArbiterPubkey = process.env.NEXT_PUBLIC_ARBITER_NOSTR_PUBKEY;
    process.env.NEXT_PUBLIC_ARBITER_NOSTR_PUBKEY = "arbiter-nostr-pubkey";
    mockParseP2PKProofSet.mockReturnValue({ p2pk: mockBuyerMultisigP2PK });

    try {
      renderClaimButton("cashuAtoken", {
        orderId: "order-1",
        buyerPubkey: "buyer-nostr-pubkey",
        sellerPubkey: "seller-nostr-pubkey",
      });

      fireEvent.click(
        await screen.findByRole("button", { name: /Open Dispute/i })
      );

      expect(
        await screen.findByRole("button", { name: /Dispute in Progress/i })
      ).toBeDisabled();
      expect(mockUpdateDisputeStatusWithSigner).toHaveBeenCalledWith(
        "order-1",
        "open",
        mockSigner,
        mockNostr
      );
      await waitFor(() =>
        expect(mockPublishDisputeEvent).toHaveBeenCalledWith(
          expect.objectContaining({
            orderId: hashEscrowToken("cashuAtoken"),
            buyerPubkey: "user-pubkey",
            sellerPubkey: "seller-nostr-pubkey",
            arbiterPubkey: "arbiter-nostr-pubkey",
          })
        )
      );
    } finally {
      process.env.NEXT_PUBLIC_ARBITER_NOSTR_PUBKEY = originalArbiterPubkey;
    }
  });

  test("does not mark a dispute open when arbiter details cannot be durably cached", async () => {
    const originalArbiterPubkey = process.env.NEXT_PUBLIC_ARBITER_NOSTR_PUBKEY;
    process.env.NEXT_PUBLIC_ARBITER_NOSTR_PUBKEY = "arbiter-nostr-pubkey";
    mockParseP2PKProofSet.mockReturnValue({ p2pk: mockBuyerMultisigP2PK });
    mockSendGiftWrappedMessageEvent.mockRejectedValue(
      new Error("database unavailable")
    );

    try {
      renderClaimButton("cashuAtoken", {
        orderId: "order-1",
        buyerPubkey: "buyer-nostr-pubkey",
        sellerPubkey: "seller-nostr-pubkey",
      });

      fireEvent.click(
        await screen.findByRole("button", { name: /Open Dispute/i })
      );

      expect(
        await screen.findByText("database unavailable")
      ).toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: /Dispute in Progress/i })
      ).not.toBeInTheDocument();
      expect(mockUpdateDisputeStatusWithSigner).not.toHaveBeenCalled();
    } finally {
      process.env.NEXT_PUBLIC_ARBITER_NOSTR_PUBKEY = originalArbiterPubkey;
    }
  });

  test("seller escalation durably notifies the arbiter and publishes the seller-authored dispute", async () => {
    const originalArbiterPubkey = process.env.NEXT_PUBLIC_ARBITER_NOSTR_PUBKEY;
    process.env.NEXT_PUBLIC_ARBITER_NOSTR_PUBKEY = "arbiter-nostr-pubkey";
    const requestSentAtMs = Date.now() - 60_000;
    const getItemSpy = jest
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation((key: string) =>
        key.includes("paymentRequestSentAt") ? String(requestSentAtMs) : null
      );
    mockGetSellerEscalationAtMs.mockReturnValue(Date.now() - 1);
    mockParseP2PKProofSet.mockReturnValue({ p2pk: mockSellerMultisigP2PK });

    try {
      renderClaimButton("cashuAtoken", {
        cashuPubkey: SELLER_CASHU_PUBKEY,
        userPubkey: "seller-nostr-pubkey",
        orderId: "order-1",
        buyerPubkey: "buyer-nostr-pubkey",
        sellerPubkey: "seller-nostr-pubkey",
      });

      fireEvent.click(
        await screen.findByRole("button", { name: /Escalate to Arbiter/i })
      );

      expect(
        await screen.findByRole("button", { name: /Dispute in Progress/i })
      ).toBeDisabled();
      expect(mockPublishDisputeEvent).toHaveBeenCalledWith({
        orderId: hashEscrowToken("cashuAtoken"),
        reason: "Seller escalation: buyer unresponsive after payment request.",
        nostr: mockNostr,
        signer: mockSigner,
        buyerPubkey: "buyer-nostr-pubkey",
        sellerPubkey: "seller-nostr-pubkey",
        arbiterPubkey: "arbiter-nostr-pubkey",
      });
      expect(mockConstructGiftWrappedEvent).toHaveBeenCalledWith(
        "seller-nostr-pubkey",
        "arbiter-nostr-pubkey",
        JSON.stringify({
          type: "escrow-dispute",
          orderId: hashEscrowToken("cashuAtoken"),
          reason:
            "Seller escalation: buyer unresponsive after payment request.",
          token: "cashuAtoken",
          amount: 100,
        }),
        "escrow-dispute"
      );
    } finally {
      getItemSpy.mockRestore();
      process.env.NEXT_PUBLIC_ARBITER_NOSTR_PUBKEY = originalArbiterPubkey;
    }
  });

  test("winner claim combines the arbiter signature with the winner's own signature", async () => {
    mockParseP2PKProofSet.mockReturnValue({ p2pk: mockBuyerMultisigP2PK });
    mockFindIncomingEscrowPayload.mockImplementation(
      async (
        _nostr: unknown,
        _signer: unknown,
        _userPubkey: string,
        _orderId: string,
        type: string
      ) =>
        type === "escrow-arbiter-sig"
          ? {
              type: "escrow-arbiter-sig",
              orderId: "order-1",
              proofs: [mockP2PKProof],
              arbiterSigs: ["arbiter-sig"],
            }
          : null
    );
    mockCreatePartialRedemption.mockResolvedValue({
      proofs: [mockP2PKProof],
      partialSigs: ["buyer-own-sig"],
    });

    renderClaimButton("cashuAtoken", {
      orderId: "order-1",
      buyerPubkey: "buyer-nostr-pubkey",
      sellerPubkey: "seller-nostr-pubkey",
    });

    await screen.findByTestId("p2pk-detected");
    fireEvent.click(
      await screen.findByRole("button", { name: /Claim Refund/i })
    );

    await waitFor(() =>
      expect(mockCombineAndRedeem).toHaveBeenCalledWith(
        expect.objectContaining({
          proofs: [mockP2PKProof],
          sig1: ["arbiter-sig"],
          sig2: ["buyer-own-sig"],
          tokenMint: "https://testmint.com",
          tokenAmount: 100,
          nostr: mockNostr,
          signer: mockSigner,
        })
      )
    );
    expect(mockCreatePartialRedemption).toHaveBeenCalledWith(
      "cashuAtoken",
      CASHU_PRIVKEY
    );
    expect(
      await screen.findByText("Token successfully claimed!")
    ).toBeInTheDocument();
  });

  test("marks seller escrow disputed from the public dispute event when the direct DM is unavailable", async () => {
    const originalArbiterPubkey = process.env.NEXT_PUBLIC_ARBITER_NOSTR_PUBKEY;
    process.env.NEXT_PUBLIC_ARBITER_NOSTR_PUBKEY = "arbiter-nostr-pubkey";
    mockParseP2PKProofSet.mockReturnValue({ p2pk: mockSellerMultisigP2PK });
    mockFindIncomingEscrowPayload.mockResolvedValue(null);
    mockFetchDisputeEvent.mockResolvedValue({ id: "dispute-event" });
    mockParseDisputeEvent.mockReturnValue({
      orderId: "order-1",
      reason: "buyer opened dispute",
      buyerPubkey: "buyer-nostr-pubkey",
      sellerPubkey: "seller-nostr-pubkey",
      arbiterPubkey: "arbiter-nostr-pubkey",
      status: "open",
      createdAt: 100,
    });

    try {
      renderClaimButton("cashuAtoken", {
        cashuPubkey: SELLER_CASHU_PUBKEY,
        userPubkey: "seller-nostr-pubkey",
        orderId: "order-1",
        buyerPubkey: "buyer-nostr-pubkey",
        sellerPubkey: "seller-nostr-pubkey",
      });

      await screen.findByTestId("p2pk-detected");
      const disputeButton = await screen.findByRole("button", {
        name: /Dispute in Progress/i,
      });
      expect(disputeButton).toBeDisabled();
      expect(screen.queryByText(/Request Payment/i)).not.toBeInTheDocument();
      expect(mockFetchDisputeEvent).toHaveBeenCalledWith({
        nostr: mockNostr,
        orderId: hashEscrowToken("cashuAtoken"),
        orderParticipants: {
          buyerPubkey: "buyer-nostr-pubkey",
          sellerPubkey: "seller-nostr-pubkey",
        },
        arbiterPubkey: "arbiter-nostr-pubkey",
      });
    } finally {
      process.env.NEXT_PUBLIC_ARBITER_NOSTR_PUBKEY = originalArbiterPubkey;
    }
  });
});

describe("ClaimButton — redeem melt failure recovery", () => {
  const existingProof = {
    id: "keyset1",
    amount: 50,
    secret: "existing-secret",
    C: "C_existing",
  };
  const keepProof = {
    id: "keyset1",
    amount: 2,
    secret: "new-keep-secret",
    C: "C_keep",
  };
  const sendProof = {
    id: "keyset1",
    amount: 98,
    secret: "new-send-secret",
    C: "C_send",
  };
  const meltChangeProof = {
    id: "keyset1",
    amount: 3,
    secret: "melt-change-secret",
    C: "C_melt_change",
  };

  let memoryStorage: Record<string, string>;
  const originalGetItem = Storage.prototype.getItem;

  beforeEach(() => {
    memoryStorage = {
      [STORAGE_KEYS.TOKENS]: JSON.stringify([existingProof]),
      [STORAGE_KEYS.MINTS]: JSON.stringify([]),
      [STORAGE_KEYS.HISTORY]: JSON.stringify([]),
    };
    Storage.prototype.getItem = jest.fn(
      (key: string) => memoryStorage[key] ?? null
    );
    Storage.prototype.setItem = jest.fn((key: string, value: string) => {
      memoryStorage[key] = value;
    });
    mockGetLocalStorageData.mockImplementation(() => ({
      mints: JSON.parse(memoryStorage[STORAGE_KEYS.MINTS] ?? "[]"),
      tokens: JSON.parse(memoryStorage[STORAGE_KEYS.TOKENS] ?? "[]"),
      history: JSON.parse(memoryStorage[STORAGE_KEYS.HISTORY] ?? "[]"),
    }));
    MockCashuWallet.mockImplementation(() =>
      makeMockWallet({
        createMeltQuoteBolt11: jest.fn().mockResolvedValue({
          quote: "melt-quote-1",
          amount: { toNumber: () => 95 },
          fee_reserve: { toNumber: () => 3 },
        }),
      })
    );
    mockSafeSwap.mockResolvedValue({
      status: "swapped",
      keep: [keepProof],
      send: [sendProof],
    });
  });

  afterEach(() => {
    Storage.prototype.getItem = originalGetItem;
  });

  test("persists keep and send proofs to wallet, clears pending record, and shows unpaid wallet modal text when melt is unpaid", async () => {
    mockSafeMeltProofs.mockResolvedValue({
      status: "unpaid",
      meltQuote: { quote: "melt-quote-1" },
      changeProofs: [],
      errorMessage: "No route found",
    });

    renderClaimButton("cashuAtoken", { profileLud16: "seller@getalby.com" });

    fireEvent.click(await screen.findByRole("button", { name: /Claim/i }));
    fireEvent.click(await screen.findByRole("button", { name: /^Redeem$/i }));

    expect(
      await screen.findByText("Token redemption failed!")
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Lightning payout failed, but your sats were saved to your Shopstr wallet."
      )
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/already been redeemed/i)
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(/no payment routes found/i)
    ).not.toBeInTheDocument();

    expect(JSON.parse(memoryStorage[STORAGE_KEYS.TOKENS]!)).toEqual([
      existingProof,
      keepProof,
      sendProof,
    ]);
    expect(
      JSON.parse(memoryStorage[STORAGE_KEYS.PENDING_WALLET_MELTS] ?? "[]")
    ).toEqual([]);
    expect(JSON.parse(memoryStorage[STORAGE_KEYS.MINTS]!)).toEqual([
      "https://testmint.com",
    ]);
    expect(mockPublishWalletEvent).toHaveBeenCalledWith(
      mockNostr,
      mockSigner,
      { cashuPubkey: CASHU_PUBKEY, cashuPrivkey: CASHU_PRIVKEY },
      { mints: ["https://testmint.com"] }
    );
    expect(JSON.parse(memoryStorage[STORAGE_KEYS.HISTORY]!)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: TRANSACTION_TYPES.RECEIVE,
          amount: 98,
        }),
        expect.objectContaining({
          type: TRANSACTION_TYPES.RECEIVE,
          amount: 2,
        }),
      ])
    );
    expect(mockPublishProofEvent).toHaveBeenCalledWith(
      mockNostr,
      mockSigner,
      "https://testmint.com",
      [keepProof],
      "in",
      "2"
    );
    expect(mockPublishProofEvent).toHaveBeenCalledWith(
      mockNostr,
      mockSigner,
      "https://testmint.com",
      [sendProof],
      "in",
      "98"
    );
    expect(screen.getByRole("button", { name: /Claimed:/i })).toBeDisabled();
  });

  test("records pending melt and saves keep before safeMeltProofs, then updates record when melt is pending", async () => {
    let tokensAtMeltStart: unknown = null;
    let pendingAtMeltStart: unknown = null;
    mockSafeMeltProofs.mockImplementation(async () => {
      tokensAtMeltStart = JSON.parse(memoryStorage[STORAGE_KEYS.TOKENS]!);
      pendingAtMeltStart = JSON.parse(
        memoryStorage[STORAGE_KEYS.PENDING_WALLET_MELTS]!
      );
      return {
        status: "pending",
        meltQuote: { quote: "melt-quote-1" },
        changeProofs: [],
        errorMessage: "Melt pending",
      };
    });

    renderClaimButton("cashuAtoken", { profileLud16: "seller@getalby.com" });

    fireEvent.click(await screen.findByRole("button", { name: /Claim/i }));
    fireEvent.click(await screen.findByRole("button", { name: /^Redeem$/i }));

    expect(
      await screen.findByText("Token redemption failed!")
    ).toBeInTheDocument();

    expect(tokensAtMeltStart).toEqual([existingProof, keepProof]);
    expect(pendingAtMeltStart).toEqual([
      expect.objectContaining({
        meltQuoteId: "melt-quote-1",
        status: "pending",
        recoverableProofs: [keepProof],
        quarantinedProofs: [sendProof],
      }),
    ]);

    const setItemCalls = (Storage.prototype.setItem as jest.Mock).mock.calls;
    const tokenWrites = setItemCalls
      .filter(([key]) => key === STORAGE_KEYS.TOKENS)
      .map(([, value]) => JSON.parse(value));
    const firstPendingIndex = setItemCalls.findIndex(
      ([key]) => key === STORAGE_KEYS.PENDING_WALLET_MELTS
    );
    const firstTokenIndex = setItemCalls.findIndex(
      ([key]) => key === STORAGE_KEYS.TOKENS
    );
    const secondTokenIndex = setItemCalls
      .map(([key]) => key)
      .lastIndexOf(STORAGE_KEYS.TOKENS);

    expect(tokenWrites).toEqual([
      [existingProof, keepProof, sendProof],
      [existingProof, keepProof],
    ]);
    expect(firstTokenIndex).toBeLessThan(firstPendingIndex);
    expect(firstPendingIndex).toBeLessThan(secondTokenIndex);

    const pendingRecords = JSON.parse(
      memoryStorage[STORAGE_KEYS.PENDING_WALLET_MELTS]!
    );
    expect(pendingRecords).toHaveLength(1);
    expect(pendingRecords[0]).toMatchObject({
      meltQuoteId: "melt-quote-1",
      mintUrl: "https://testmint.com",
      invoice: "lnbc1test",
      ownerPubkey: "user-pubkey",
      status: "pending",
      recoverableProofs: [keepProof],
      quarantinedProofs: [sendProof],
      errorMessage: "Melt pending",
    });

    expect(mockPublishProofEvent).toHaveBeenCalledWith(
      mockNostr,
      mockSigner,
      "https://testmint.com",
      [keepProof],
      "in",
      "2"
    );
    expect(screen.getByRole("button", { name: /Claimed:/i })).toBeDisabled();
  });

  test("quarantines send, skips proof event when keep is empty, and updates record to unknown", async () => {
    mockSafeSwap.mockResolvedValue({
      status: "swapped",
      keep: [],
      send: [sendProof],
    });
    mockSafeMeltProofs.mockResolvedValue({
      status: "unknown",
      meltQuote: { quote: "melt-quote-1" },
      changeProofs: [],
      errorMessage: "Melt outcome unknown",
    });

    renderClaimButton("cashuAtoken", { profileLud16: "seller@getalby.com" });

    fireEvent.click(await screen.findByRole("button", { name: /Claim/i }));
    fireEvent.click(await screen.findByRole("button", { name: /^Redeem$/i }));

    expect(
      await screen.findByText("Token redemption failed!")
    ).toBeInTheDocument();

    const tokenWrites = (Storage.prototype.setItem as jest.Mock).mock.calls
      .filter(([key]) => key === STORAGE_KEYS.TOKENS)
      .map(([, value]) => JSON.parse(value));
    expect(tokenWrites).toEqual([[existingProof, sendProof], [existingProof]]);
    expect(mockPublishProofEvent).not.toHaveBeenCalled();

    const pendingRecords = JSON.parse(
      memoryStorage[STORAGE_KEYS.PENDING_WALLET_MELTS]!
    );
    expect(pendingRecords).toHaveLength(1);
    expect(pendingRecords[0]).toMatchObject({
      meltQuoteId: "melt-quote-1",
      status: "unknown",
      recoverableProofs: [],
      quarantinedProofs: [sendProof],
      errorMessage: "Melt outcome unknown",
    });
  });

  test("retains keep and send in tokens and skips melt if recording pending melt fails", async () => {
    (Storage.prototype.setItem as jest.Mock).mockImplementation(
      (key: string, value: string) => {
        if (key === STORAGE_KEYS.PENDING_WALLET_MELTS) {
          throw new Error("QuotaExceededError");
        }
        memoryStorage[key] = value;
      }
    );

    renderClaimButton("cashuAtoken", { profileLud16: "seller@getalby.com" });

    fireEvent.click(await screen.findByRole("button", { name: /Claim/i }));
    fireEvent.click(await screen.findByRole("button", { name: /^Redeem$/i }));

    expect(
      await screen.findByText("Token redemption failed!")
    ).toBeInTheDocument();

    expect(mockSafeMeltProofs).not.toHaveBeenCalled();
    expect(JSON.parse(memoryStorage[STORAGE_KEYS.TOKENS]!)).toEqual([
      existingProof,
      keepProof,
      sendProof,
    ]);
  });

  test("aborts before safeSwap when signer returns no owner pubkey", async () => {
    mockSigner.getPubKey.mockResolvedValueOnce("");
    renderClaimButton("cashuAtoken", {
      profileLud16: "seller@getalby.com",
      userPubkey: "",
    });

    fireEvent.click(await screen.findByRole("button", { name: /Claim/i }));
    fireEvent.click(await screen.findByRole("button", { name: /^Redeem$/i }));

    expect(
      await screen.findByText("Token redemption failed!")
    ).toBeInTheDocument();
    expect(mockSafeSwap).not.toHaveBeenCalled();
  });

  test("paid melt saves change to wallet and succeeds even when sending a change DM would fail", async () => {
    mockSendGiftWrappedMessageEvent.mockRejectedValue(
      new Error("Relay publish failed")
    );
    mockSafeMeltProofs.mockResolvedValue({
      status: "paid",
      meltQuote: { quote: "melt-quote-1" },
      changeProofs: [meltChangeProof],
    });

    renderClaimButton("cashuAtoken", { profileLud16: "seller@getalby.com" });

    fireEvent.click(await screen.findByRole("button", { name: /Claim/i }));
    fireEvent.click(await screen.findByRole("button", { name: /^Redeem$/i }));

    expect(
      await screen.findByText("Token successfully redeemed!")
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Token redemption failed!")
    ).not.toBeInTheDocument();
    expect(mockSendGiftWrappedMessageEvent).not.toHaveBeenCalled();
    expect(JSON.parse(memoryStorage[STORAGE_KEYS.TOKENS]!)).toEqual([
      existingProof,
      keepProof,
      meltChangeProof,
    ]);
    expect(
      JSON.parse(memoryStorage[STORAGE_KEYS.PENDING_WALLET_MELTS] ?? "[]")
    ).toEqual([]);
  });

  test("paid melt keeps pending record if saving changeProofs fails", async () => {
    mockSafeMeltProofs.mockResolvedValue({
      status: "paid",
      meltQuote: { quote: "melt-quote-1" },
      changeProofs: [meltChangeProof],
    });
    mockPublishWalletEvent
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("Wallet publish failed"));
    mockGetLocalStorageData.mockImplementation(() => ({
      mints: [],
      tokens: JSON.parse(memoryStorage[STORAGE_KEYS.TOKENS] ?? "[]"),
      history: JSON.parse(memoryStorage[STORAGE_KEYS.HISTORY] ?? "[]"),
    }));

    renderClaimButton("cashuAtoken", { profileLud16: "seller@getalby.com" });

    fireEvent.click(await screen.findByRole("button", { name: /Claim/i }));
    fireEvent.click(await screen.findByRole("button", { name: /^Redeem$/i }));

    expect(
      await screen.findByText("Token redemption failed!")
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Lightning payout succeeded, but overpaid fee change could not be saved to your Shopstr wallet."
      )
    ).toBeInTheDocument();
    const pendingRecords = JSON.parse(
      memoryStorage[STORAGE_KEYS.PENDING_WALLET_MELTS] ?? "[]"
    );
    expect(pendingRecords).toHaveLength(1);
    expect(pendingRecords[0]).toMatchObject({
      meltQuoteId: "melt-quote-1",
      status: "unknown",
      recoverableProofs: [keepProof, meltChangeProof],
      quarantinedProofs: [],
    });
  });

  test("persists pending melt record and saves keep immediately even if melt never returns", async () => {
    mockSafeMeltProofs.mockImplementation(() => new Promise(() => {}));

    renderClaimButton("cashuAtoken", { profileLud16: "seller@getalby.com" });

    fireEvent.click(await screen.findByRole("button", { name: /Claim/i }));
    fireEvent.click(await screen.findByRole("button", { name: /^Redeem$/i }));

    await waitFor(() => expect(mockSafeMeltProofs).toHaveBeenCalled());

    expect(JSON.parse(memoryStorage[STORAGE_KEYS.TOKENS]!)).toEqual([
      existingProof,
      keepProof,
    ]);
    expect(mockPublishProofEvent).toHaveBeenCalledWith(
      mockNostr,
      mockSigner,
      "https://testmint.com",
      [keepProof],
      "in",
      "2"
    );
    const pendingRecords = JSON.parse(
      memoryStorage[STORAGE_KEYS.PENDING_WALLET_MELTS] ?? "[]"
    );
    expect(pendingRecords).toHaveLength(1);
    expect(pendingRecords[0]).toMatchObject({
      meltQuoteId: "melt-quote-1",
      status: "pending",
      recoverableProofs: [keepProof],
      quarantinedProofs: [sendProof],
    });
  });

  test("paid melt still shows success modal when clearing pending record throws after saving change", async () => {
    mockSafeMeltProofs.mockResolvedValue({
      status: "paid",
      meltQuote: { quote: "melt-quote-1" },
      changeProofs: [meltChangeProof],
    });
    let pendingWrites = 0;
    (Storage.prototype.setItem as jest.Mock).mockImplementation(
      (key: string, value: string) => {
        if (key === STORAGE_KEYS.PENDING_WALLET_MELTS) {
          pendingWrites += 1;
          if (pendingWrites > 1) {
            throw new Error("QuotaExceededError");
          }
        }
        memoryStorage[key] = value;
      }
    );

    renderClaimButton("cashuAtoken", { profileLud16: "seller@getalby.com" });

    fireEvent.click(await screen.findByRole("button", { name: /Claim/i }));
    fireEvent.click(await screen.findByRole("button", { name: /^Redeem$/i }));

    expect(
      await screen.findByText("Token successfully redeemed!")
    ).toBeInTheDocument();
    expect(JSON.parse(memoryStorage[STORAGE_KEYS.TOKENS]!)).toEqual([
      existingProof,
      keepProof,
      meltChangeProof,
    ]);
  });

  test("unpaid melt still shows wallet-saved modal when clearing pending record throws after saving send", async () => {
    mockSafeMeltProofs.mockResolvedValue({
      status: "unpaid",
      meltQuote: { quote: "melt-quote-1" },
      changeProofs: [],
      errorMessage: "No route found",
    });
    let pendingWrites = 0;
    (Storage.prototype.setItem as jest.Mock).mockImplementation(
      (key: string, value: string) => {
        if (key === STORAGE_KEYS.PENDING_WALLET_MELTS) {
          pendingWrites += 1;
          if (pendingWrites > 1) {
            throw new Error("QuotaExceededError");
          }
        }
        memoryStorage[key] = value;
      }
    );

    renderClaimButton("cashuAtoken", { profileLud16: "seller@getalby.com" });

    fireEvent.click(await screen.findByRole("button", { name: /Claim/i }));
    fireEvent.click(await screen.findByRole("button", { name: /^Redeem$/i }));

    expect(
      await screen.findByText("Token redemption failed!")
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Lightning payout failed, but your sats were saved to your Shopstr wallet."
      )
    ).toBeInTheDocument();
    expect(JSON.parse(memoryStorage[STORAGE_KEYS.TOKENS]!)).toEqual([
      existingProof,
      keepProof,
      sendProof,
    ]);
  });

  test("unpaid melt keeps pending record with send and does not claim sats saved when third tokens write throws QuotaExceededError", async () => {
    mockSafeMeltProofs.mockResolvedValue({
      status: "unpaid",
      meltQuote: { quote: "melt-quote-1" },
      changeProofs: [],
      errorMessage: "No route found",
    });
    let tokenWrites = 0;
    (Storage.prototype.setItem as jest.Mock).mockImplementation(
      (key: string, value: string) => {
        if (key === STORAGE_KEYS.TOKENS && ++tokenWrites === 3) {
          throw new DOMException("Quota exceeded", "QuotaExceededError");
        }
        memoryStorage[key] = value;
      }
    );

    renderClaimButton("cashuAtoken", { profileLud16: "seller@getalby.com" });

    fireEvent.click(await screen.findByRole("button", { name: /Claim/i }));
    fireEvent.click(await screen.findByRole("button", { name: /^Redeem$/i }));

    expect(
      await screen.findByText("Token redemption failed!")
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/your sats were saved to your Shopstr wallet/i)
    ).not.toBeInTheDocument();
    expect(JSON.parse(memoryStorage[STORAGE_KEYS.TOKENS]!)).toEqual([
      existingProof,
      keepProof,
    ]);
    expect(JSON.parse(memoryStorage[STORAGE_KEYS.HISTORY]!)).toEqual([
      expect.objectContaining({
        type: TRANSACTION_TYPES.RECEIVE,
        amount: 2,
      }),
    ]);
    expect(mockPublishProofEvent).not.toHaveBeenCalledWith(
      mockNostr,
      mockSigner,
      "https://testmint.com",
      [sendProof],
      "in",
      "98"
    );

    const pendingRecords = JSON.parse(
      memoryStorage[STORAGE_KEYS.PENDING_WALLET_MELTS] ?? "[]"
    );
    expect(pendingRecords).toHaveLength(1);
    expect(pendingRecords[0]).toMatchObject({
      meltQuoteId: "melt-quote-1",
      status: "unknown",
      recoverableProofs: [keepProof],
      quarantinedProofs: [sendProof],
    });
  });

  test("paid melt keeps actual changeProofs recoverable and does not clear record when third tokens write throws QuotaExceededError", async () => {
    mockSafeMeltProofs.mockResolvedValue({
      status: "paid",
      meltQuote: { quote: "melt-quote-1" },
      changeProofs: [meltChangeProof],
    });
    let tokenWrites = 0;
    (Storage.prototype.setItem as jest.Mock).mockImplementation(
      (key: string, value: string) => {
        if (key === STORAGE_KEYS.TOKENS && ++tokenWrites === 3) {
          throw new DOMException("Quota exceeded", "QuotaExceededError");
        }
        memoryStorage[key] = value;
      }
    );

    renderClaimButton("cashuAtoken", { profileLud16: "seller@getalby.com" });

    fireEvent.click(await screen.findByRole("button", { name: /Claim/i }));
    fireEvent.click(await screen.findByRole("button", { name: /^Redeem$/i }));

    expect(
      await screen.findByText("Token redemption failed!")
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Lightning payout succeeded, but overpaid fee change could not be saved to your Shopstr wallet."
      )
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Token successfully redeemed!")
    ).not.toBeInTheDocument();
    expect(JSON.parse(memoryStorage[STORAGE_KEYS.TOKENS]!)).toEqual([
      existingProof,
      keepProof,
    ]);
    expect(JSON.parse(memoryStorage[STORAGE_KEYS.HISTORY]!)).toEqual([
      expect.objectContaining({
        type: TRANSACTION_TYPES.RECEIVE,
        amount: 2,
      }),
    ]);
    expect(mockPublishProofEvent).not.toHaveBeenCalledWith(
      mockNostr,
      mockSigner,
      "https://testmint.com",
      [meltChangeProof],
      "in",
      "3"
    );

    const pendingRecords = JSON.parse(
      memoryStorage[STORAGE_KEYS.PENDING_WALLET_MELTS] ?? "[]"
    );
    expect(pendingRecords).toHaveLength(1);
    expect(pendingRecords[0]).toMatchObject({
      meltQuoteId: "melt-quote-1",
      status: "unknown",
      recoverableProofs: [keepProof, meltChangeProof],
      quarantinedProofs: [],
    });
  });

  test("aborts before melting and keeps pending record when narrowing tokens write throws QuotaExceededError", async () => {
    let tokenWrites = 0;
    (Storage.prototype.setItem as jest.Mock).mockImplementation(
      (key: string, value: string) => {
        if (key === STORAGE_KEYS.TOKENS && ++tokenWrites === 2) {
          throw new DOMException("Quota exceeded", "QuotaExceededError");
        }
        memoryStorage[key] = value;
      }
    );

    renderClaimButton("cashuAtoken", { profileLud16: "seller@getalby.com" });

    fireEvent.click(await screen.findByRole("button", { name: /Claim/i }));
    fireEvent.click(await screen.findByRole("button", { name: /^Redeem$/i }));

    expect(
      await screen.findByText("Token redemption failed!")
    ).toBeInTheDocument();
    expect(mockSafeMeltProofs).not.toHaveBeenCalled();

    const pendingRecords = JSON.parse(
      memoryStorage[STORAGE_KEYS.PENDING_WALLET_MELTS] ?? "[]"
    );
    expect(pendingRecords).toHaveLength(1);
    expect(pendingRecords[0]).toMatchObject({
      meltQuoteId: "melt-quote-1",
      status: "pending",
      recoverableProofs: [keepProof],
      quarantinedProofs: [sendProof],
    });
  });

  test("paid melt never clears pre-melt record when both third tokens write and pending-record update throw QuotaExceededError", async () => {
    mockSafeMeltProofs.mockResolvedValue({
      status: "paid",
      meltQuote: { quote: "melt-quote-1" },
      changeProofs: [meltChangeProof],
    });
    let tokenWrites = 0;
    let pendingWrites = 0;
    (Storage.prototype.setItem as jest.Mock).mockImplementation(
      (key: string, value: string) => {
        if (key === STORAGE_KEYS.TOKENS && ++tokenWrites === 3) {
          throw new DOMException("Quota exceeded", "QuotaExceededError");
        }
        if (key === STORAGE_KEYS.PENDING_WALLET_MELTS && ++pendingWrites > 1) {
          throw new DOMException("Quota exceeded", "QuotaExceededError");
        }
        memoryStorage[key] = value;
      }
    );

    renderClaimButton("cashuAtoken", { profileLud16: "seller@getalby.com" });

    fireEvent.click(await screen.findByRole("button", { name: /Claim/i }));
    fireEvent.click(await screen.findByRole("button", { name: /^Redeem$/i }));

    expect(
      await screen.findByText("Token redemption failed!")
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Lightning payout succeeded, but overpaid fee change could not be saved to your Shopstr wallet."
      )
    ).toBeInTheDocument();

    const pendingRecords = JSON.parse(
      memoryStorage[STORAGE_KEYS.PENDING_WALLET_MELTS] ?? "[]"
    );
    expect(pendingRecords).toHaveLength(1);
  });

  test("unpaid melt clears record and avoids duplicate tokens when sendProof is already present in wallet", async () => {
    memoryStorage[STORAGE_KEYS.TOKENS] = JSON.stringify([
      existingProof,
      sendProof,
    ]);
    mockSafeMeltProofs.mockResolvedValue({
      status: "unpaid",
      meltQuote: { quote: "melt-quote-1" },
      changeProofs: [],
      errorMessage: "No route found",
    });

    renderClaimButton("cashuAtoken", { profileLud16: "seller@getalby.com" });

    fireEvent.click(await screen.findByRole("button", { name: /Claim/i }));
    fireEvent.click(await screen.findByRole("button", { name: /^Redeem$/i }));

    expect(
      await screen.findByText("Token redemption failed!")
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Lightning payout failed, but your sats were saved to your Shopstr wallet."
      )
    ).toBeInTheDocument();
    expect(JSON.parse(memoryStorage[STORAGE_KEYS.TOKENS]!)).toEqual([
      existingProof,
      sendProof,
      keepProof,
    ]);
    expect(
      JSON.parse(memoryStorage[STORAGE_KEYS.PENDING_WALLET_MELTS] ?? "[]")
    ).toEqual([]);
  });
});
