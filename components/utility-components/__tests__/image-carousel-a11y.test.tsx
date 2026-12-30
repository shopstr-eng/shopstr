import { render, screen, fireEvent } from "@testing-library/react";
import "@testing-library/jest-dom";
import ImageCarousel from "../image-carousel";

jest.mock("next/router", () => ({
  useRouter: () => ({ pathname: "/product-page" }),
}));

jest.mock("@heroui/react", () => ({
  Image: ({ _disableSkeleton, ...props }: Record<string, unknown>) => (
    <img {...props} />
  ),
}));

jest.mock("@heroicons/react/24/outline", () => ({
  ChevronLeftIcon: () => <span />,
  ChevronRightIcon: () => <span />,
}));

jest.mock("@/utils/images", () => ({
  buildSrcSet: (src: string) => `${src}-srcset`,
}));

jest.mock("@/utils/STATIC-VARIABLES", () => ({
  PREVNEXTBUTTONSTYLES: "mock-button-styles",
}));

describe("ImageCarousel real Carousel keyboard navigation", () => {
  it("moves aria-current when activating indicators with Space and Enter", () => {
    render(
      <ImageCarousel
        images={["1.jpg", "2.jpg", "3.jpg"]}
        productTitle="Test Product"
      />
    );

    const indicator1 = screen.getByRole("button", {
      name: "Test Product — image 1 of 3",
    });
    const indicator2 = screen.getByRole("button", {
      name: "Test Product — image 2 of 3",
    });
    const indicator3 = screen.getByRole("button", {
      name: "Test Product — image 3 of 3",
    });

    expect(indicator1).toHaveAttribute("aria-current", "true");
    expect(indicator2).not.toHaveAttribute("aria-current");
    expect(indicator3).not.toHaveAttribute("aria-current");

    fireEvent.keyDown(indicator2, { key: " " });
    expect(indicator1).not.toHaveAttribute("aria-current");
    expect(indicator2).toHaveAttribute("aria-current", "true");
    expect(indicator3).not.toHaveAttribute("aria-current");

    fireEvent.keyDown(indicator3, { key: "Enter" });
    expect(indicator1).not.toHaveAttribute("aria-current");
    expect(indicator2).not.toHaveAttribute("aria-current");
    expect(indicator3).toHaveAttribute("aria-current", "true");
  });
});
