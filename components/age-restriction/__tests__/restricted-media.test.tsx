import { render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import RestrictedMedia from "../restricted-media";
import { AgeRestrictionProvider } from "../age-restriction-context";
import { SignerContext } from "@/components/utility-components/nostr-context-provider";
import { writeAgeConfirmation } from "@/utils/age-restriction";

function renderMedia({
  pubkey = "buyer",
  seller = "seller",
}: {
  pubkey?: string;
  seller?: string;
} = {}) {
  return render(
    <SignerContext.Provider value={{ pubkey } as any}>
      <AgeRestrictionProvider>
        <RestrictedMedia
          product={{
            pubkey: seller,
            ageRestriction: 21,
            contentWarning: true,
          }}
        >
          <img src="https://example.com/restricted.jpg" alt="Restricted item" />
        </RestrictedMedia>
      </AgeRestrictionProvider>
    </SignerContext.Provider>
  );
}

describe("RestrictedMedia", () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.documentElement.removeAttribute("data-age-confirmed");
  });

  it("blurs restricted images and shows the age badge", () => {
    renderMedia();
    expect(screen.getByTestId("restricted-media")).toHaveAttribute(
      "data-blurred",
      "true"
    );
    expect(screen.getByTestId("age-restriction-badge")).toHaveTextContent(
      "21+"
    );
  });

  it("shows the seller their own listing unblurred with the badge", () => {
    renderMedia({ pubkey: "seller", seller: "seller" });
    expect(screen.getByTestId("restricted-media")).toHaveAttribute(
      "data-blurred",
      "false"
    );
    expect(screen.getByTestId("age-restriction-badge")).toHaveTextContent(
      "21+"
    );
  });

  it("unblurs after a remembered 21+ confirmation", async () => {
    writeAgeConfirmation(21);
    renderMedia();
    await waitFor(() =>
      expect(screen.getByTestId("restricted-media")).toHaveAttribute(
        "data-blurred",
        "false"
      )
    );
  });
});
