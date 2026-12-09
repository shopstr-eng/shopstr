import { fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";

import StorefrontHero from "../storefront-hero";

describe("StorefrontHero Component", () => {
  const defaultProps = {
    shopName: "Bitcoin Goods",
    shopAbout: "Quality goods for sats",
    bannerUrl: "https://example.com/banner.jpg",
    pictureUrl: "https://example.com/logo.png",
    colors: {
      primary: "#f7931a",
      secondary: "#111827",
      accent: "#ffffff",
      background: "#ffffff",
      text: "#111827",
    },
    productCount: 12,
    reviewCount: 4,
  };

  it("renders banner and picture images when URLs are valid", () => {
    const { container } = render(<StorefrontHero {...defaultProps} />);

    const bannerImg = container.querySelector(
      'img[src="https://example.com/banner.jpg"]'
    );
    expect(bannerImg).toBeInTheDocument();

    const pictureImg = screen.getByAltText("Bitcoin Goods");
    expect(pictureImg).toHaveAttribute("src", "https://example.com/logo.png");
  });

  it("hides the banner when the banner image fails to load", () => {
    const { container } = render(<StorefrontHero {...defaultProps} />);

    const bannerImg = container.querySelector(
      'img[src="https://example.com/banner.jpg"]'
    );
    expect(bannerImg).toBeInTheDocument();

    fireEvent.error(bannerImg!);

    expect(
      container.querySelector('img[src="https://example.com/banner.jpg"]')
    ).not.toBeInTheDocument();
  });

  it("renders a monogram fallback when the picture image fails to load", () => {
    render(<StorefrontHero {...defaultProps} />);

    const pictureImg = screen.getByAltText("Bitcoin Goods");
    fireEvent.error(pictureImg);

    expect(pictureImg).not.toBeInTheDocument();
    const fallback = screen.getByRole("img", { name: "Bitcoin Goods" });
    expect(fallback).toHaveTextContent("B");
  });

  it("resets error state when bannerUrl or pictureUrl props change", () => {
    const { container, rerender } = render(
      <StorefrontHero {...defaultProps} />
    );

    const bannerImg = container.querySelector(
      'img[src="https://example.com/banner.jpg"]'
    );
    const pictureImg = screen.getByAltText("Bitcoin Goods");
    fireEvent.error(bannerImg!);
    fireEvent.error(pictureImg);

    expect(
      container.querySelector('img[src="https://example.com/banner.jpg"]')
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("img", { name: "Bitcoin Goods" })
    ).toHaveTextContent("B");

    rerender(
      <StorefrontHero
        {...defaultProps}
        bannerUrl="https://example.com/new-banner.jpg"
        pictureUrl="https://example.com/new-logo.png"
      />
    );

    expect(
      container.querySelector('img[src="https://example.com/new-banner.jpg"]')
    ).toBeInTheDocument();
    expect(screen.getByAltText("Bitcoin Goods")).toHaveAttribute(
      "src",
      "https://example.com/new-logo.png"
    );
  });

  it("treats about:blank URLs as failed/non-renderable", () => {
    const { container } = render(
      <StorefrontHero
        {...defaultProps}
        bannerUrl="about:blank"
        pictureUrl="about:blank"
      />
    );

    expect(container.querySelector("img")).not.toBeInTheDocument();
    expect(
      screen.getByRole("img", { name: "Bitcoin Goods" })
    ).toHaveTextContent("B");
  });

  it("renders a full emoji in the monogram fallback when shopName starts with an emoji", () => {
    render(
      <StorefrontHero
        {...defaultProps}
        shopName="🛒 Cart Co"
        pictureUrl="about:blank"
      />
    );

    const fallback = screen.getByRole("img", { name: "🛒 Cart Co" });
    expect(fallback).toHaveTextContent("🛒");
  });
});
