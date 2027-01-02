import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import UserProfilePage from "@/pages/settings/user-profile";
import { ProfileMapContext } from "@/utils/context/context";
import { NostrNSecSigner } from "@/utils/nostr/signers/nostr-nsec-signer";
import { SignerContext } from "@/components/utility-components/nostr-context-provider";

jest.mock("next/router", () => ({ useRouter: () => ({ push: jest.fn() }) }));

jest.mock("@heroicons/react/24/outline", () => {
  const icon = (name: string) => {
    const Icon = ({ onClick }: { onClick?: () => void }) => (
      <button type="button" onClick={onClick}>
        {name}
      </button>
    );
    return Icon;
  };
  return {
    CheckIcon: icon("copied"),
    ClipboardIcon: icon("copy"),
    EyeIcon: icon("show key"),
    EyeSlashIcon: icon("hide key"),
  };
});

jest.mock("@/utils/nostr/signers/nostr-nsec-signer", () => ({
  NostrNSecSigner: class {
    _getNSec = jest.fn();
  },
}));

jest.mock("@/components/utility-components/file-uploader", () => ({
  FileUploaderButton: () => null,
}));

jest.mock("@/components/utility-components/protected-route", () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => children,
}));

jest.mock("@/components/settings/settings-bread-crumbs", () => ({
  SettingsBreadCrumbs: () => null,
}));

const NSEC = "nsec1example";

function pageFor(signer: unknown, pubkey = "a".repeat(64)) {
  return (
    <SignerContext.Provider
      value={{ signer, pubkey, npub: "npub1example", isLoggedIn: true } as any}
    >
      <ProfileMapContext.Provider
        value={{
          profileData: new Map(),
          isLoading: false,
          updateProfileData: jest.fn(),
        }}
      >
        <UserProfilePage />
      </ProfileMapContext.Provider>
    </SignerContext.Provider>
  );
}

function makeNsecSigner() {
  const signer = new (
    NostrNSecSigner as unknown as new () => {
      _getNSec: jest.Mock;
    }
  )();
  signer._getNSec.mockResolvedValue(NSEC);
  return signer;
}

describe("UserProfile page private key", () => {
  const writeText = jest.fn().mockResolvedValue(undefined);

  beforeEach(() => {
    writeText.mockClear();
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
  });

  it("decrypts the key only when asked to show it, and hides it again", async () => {
    const signer = makeNsecSigner();
    render(pageFor(signer));
    expect(signer._getNSec).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText("show key"));
    expect(await screen.findByText(NSEC)).toBeInTheDocument();

    fireEvent.click(screen.getByText("hide key"));
    expect(screen.queryByText(NSEC)).not.toBeInTheDocument();
  });

  it("copies the key without showing it", async () => {
    render(pageFor(makeNsecSigner()));

    // The first copy icon belongs to the npub.
    fireEvent.click(screen.getAllByText("copy")[1]!);

    await waitFor(() => expect(writeText).toHaveBeenCalledWith(NSEC));
    expect(screen.queryByText(NSEC)).not.toBeInTheDocument();
  });

  it("stays hidden when the passphrase prompt is cancelled", async () => {
    const consoleError = jest.spyOn(console, "error").mockImplementation();
    const signer = makeNsecSigner();
    signer._getNSec.mockRejectedValue(new Error("Action cancelled by user"));
    render(pageFor(signer));

    fireEvent.click(screen.getByText("show key"));

    await waitFor(() => expect(consoleError).toHaveBeenCalled());
    expect(screen.getByText("show key")).toBeInTheDocument();
    consoleError.mockRestore();
  });

  it("drops the shown key when the account changes", async () => {
    const { rerender } = render(pageFor(makeNsecSigner()));
    fireEvent.click(screen.getByText("show key"));
    await screen.findByText(NSEC);

    rerender(pageFor(makeNsecSigner(), "b".repeat(64)));

    expect(screen.queryByText(NSEC)).not.toBeInTheDocument();
  });

  it("offers no key for a signer that does not hold one", () => {
    render(pageFor({}));
    expect(screen.queryByText("show key")).not.toBeInTheDocument();
  });
});
