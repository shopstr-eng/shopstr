import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import VerifiedPurchaseBadge from "../verified-purchase-badge";
import ProductReviewCard from "../product-review-card";

jest.mock("@heroui/react", () => {
  const React = require("react");
  return {
    Chip: ({ children, startContent }: any) =>
      React.createElement(
        "span",
        { "data-testid": "chip" },
        startContent,
        children
      ),
    Tooltip: ({ children, content }: any) =>
      React.createElement(
        React.Fragment,
        null,
        children,
        React.createElement("div", { role: "tooltip" }, content)
      ),
  };
});

jest.mock("@/components/utility-components/profile/profile-dropdown", () => ({
  ProfileWithDropdown: () => <div data-testid="reviewer" />,
}));

const TOOLTIP =
  "This reviewer ordered this item on Shopstr, and the seller marked the order as shipped.";

describe("VerifiedPurchaseBadge", () => {
  it("shows the label, the tooltip and an accessible description", () => {
    render(<VerifiedPurchaseBadge />);

    expect(screen.getByText("Verified purchase")).toBeInTheDocument();
    expect(screen.getByRole("tooltip")).toHaveTextContent(TOOLTIP);

    const focusable = screen.getByLabelText(`Verified purchase. ${TOOLTIP}`);
    expect(focusable).toHaveAttribute("tabIndex", "0");
    expect(focusable).toContainElement(screen.getByText("Verified purchase"));
  });

  it("hides the icon from assistive technology", () => {
    const { container } = render(<VerifiedPurchaseBadge />);

    const icon = container.querySelector("svg");
    expect(icon).not.toBeNull();
    expect(icon).toHaveAttribute("aria-hidden", "true");
  });
});

describe("ProductReviewCard verified badge", () => {
  const review = {
    reviewerPubkey: "reviewer",
    comment: "",
    createdAt: 1700000000,
    ratings: new Map([["thumb", 1]]),
    score: 1,
  };

  it("shows the badge in the reviewer row when verified", () => {
    render(<ProductReviewCard review={review} isVerified />);

    const badge = screen.getByText("Verified purchase");
    expect(badge.closest("div")).toContainElement(
      screen.getByTestId("reviewer")
    );
  });

  it("shows no badge by default", () => {
    render(<ProductReviewCard review={review} />);

    expect(screen.queryByText("Verified purchase")).not.toBeInTheDocument();
  });

  it("gives the date a dark-mode colour", () => {
    render(<ProductReviewCard review={review} />);

    const date = screen.getByText(
      new Date(review.createdAt * 1000).toLocaleDateString()
    );
    expect(date).toHaveClass("text-gray-500", "dark:text-gray-400");
  });
});
