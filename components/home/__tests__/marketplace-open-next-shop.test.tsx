import { useState } from "react";
import { act, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import MarketplacePage from "../marketplace";
import { ProfileMapContext } from "@/utils/context/context";
import { nip19 } from "nostr-tools";

const FIRST = "a1".repeat(32);
const SECOND = "b2".repeat(32);
const UNNAMED = "c3".repeat(32);

let query: { npub?: string[] };
const pendingUrls: string[] = [];
const replace = jest.fn((url: string) => {
  pendingUrls.push(url);
});

jest.mock("next/router", () => ({
  __esModule: true,
  useRouter: () => ({
    push: jest.fn(),
    replace,
    query,
    pathname: "/marketplace/[[...npub]]",
    asPath: "/marketplace",
  }),
}));
jest.mock("@heroui/react", () => ({
  ...jest.requireActual("@heroui/react"),
  useDisclosure: () => ({
    isOpen: false,
    onOpen: jest.fn(),
    onClose: jest.fn(),
  }),
}));
jest.mock("../../display-products", () => () => null);
jest.mock("../side-shop-nav", () => () => null);
jest.mock("../../sign-in/SignInModal", () => () => null);

const profileValue: any = {
  profileData: new Map([
    [FIRST, { pubkey: FIRST, content: { name: "First" } }],
    [SECOND, { pubkey: SECOND, content: { name: "Second" } }],
  ]),
  isLoading: false,
  updateProfileData: jest.fn(),
};

// The focused shop lives in _app, so it is still the last shop on arrival.
function App({ startAt }: { startAt: string }) {
  const [focusedPubkey, setFocusedPubkey] = useState(startAt);
  const [selectedSection, setSelectedSection] = useState("");
  return (
    <ProfileMapContext.Provider value={profileValue}>
      <div data-testid="focused">{focusedPubkey}</div>
      <MarketplacePage
        focusedPubkey={focusedPubkey}
        setFocusedPubkey={setFocusedPubkey}
        selectedSection={selectedSection}
        setSelectedSection={setSelectedSection}
      />
    </ProfileMapContext.Provider>
  );
}

function openShop(startAt: string, pubkey: string) {
  query = { npub: [nip19.npubEncode(pubkey)] };
  pendingUrls.length = 0;
  const { rerender } = render(<App startAt={startAt} />);
  for (let i = 0; i < 10 && pendingUrls.length > 0; i++) {
    // Like the real router, only the latest navigation takes effect.
    const url = pendingUrls.at(-1)!;
    pendingUrls.length = 0;
    query = { npub: [url.replace("/marketplace/", "")] };
    act(() => rerender(<App startAt={startAt} />));
  }
}

describe("Opening a shop right after another shop", () => {
  beforeEach(() => replace.mockClear());

  it("stays on a seller who has no profile name", () => {
    openShop(FIRST, UNNAMED);

    expect(replace).not.toHaveBeenCalled();
    expect(screen.getByTestId("focused")).toHaveTextContent(UNNAMED);
  });

  it("goes to the named URL of the new seller only", () => {
    openShop(FIRST, SECOND);

    expect(replace.mock.calls.map(([url]) => url)).toEqual([
      "/marketplace/Second",
    ]);
    expect(screen.getByTestId("focused")).toHaveTextContent(SECOND);
  });

  it("closes the shop when going back to the marketplace", () => {
    query = {};
    render(<App startAt={FIRST} />);

    expect(screen.getByTestId("focused")).toBeEmptyDOMElement();
  });
});
