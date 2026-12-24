import { render, screen, fireEvent } from "@testing-library/react";
import "@testing-library/jest-dom";
import ImageCarousel from "../image-carousel";

jest.mock("next/router", () => ({
  useRouter: () => ({ pathname: "/marketplace" }),
}));

// Render every slide, so a test can reach each image. HeroUI's Image is the
// real one: it does not hand onError to the img element when `as` is set.
jest.mock("react-responsive-carousel", () => ({
  Carousel: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
}));

const PLACEHOLDER = "/no-image-placeholder.png";

describe("ImageCarousel with a broken image", () => {
  it("shows the placeholder when an image fails to load", () => {
    render(
      <ImageCarousel
        images={["https://relay.example/broken.jpg"]}
        productTitle="Mug"
      />
    );
    const image = screen.getByRole("img", { name: /Mug/ });
    expect(image).toHaveAttribute("src", "https://relay.example/broken.jpg");

    fireEvent.error(image);

    expect(image).toHaveAttribute("src", PLACEHOLDER);
    // A srcset would make the browser ask for the broken image again.
    expect(image).not.toHaveAttribute("srcset");
  });

  it("replaces only the image that failed", () => {
    render(
      <ImageCarousel
        images={["https://relay.example/a.jpg", "https://relay.example/b.jpg"]}
        productTitle="Mug"
      />
    );
    const [first, second] = screen.getAllByRole("img");

    fireEvent.error(first!);

    expect(first).toHaveAttribute("src", PLACEHOLDER);
    expect(second).toHaveAttribute("src", "https://relay.example/b.jpg");
  });

  it("settles on the placeholder if the placeholder fails too", () => {
    render(<ImageCarousel images={["https://relay.example/broken.jpg"]} />);
    const image = screen.getByRole("img");

    fireEvent.error(image);
    fireEvent.error(image);

    expect(image).toHaveAttribute("src", PLACEHOLDER);
  });

  it("tries a new image after the listing's image changes", () => {
    const { rerender } = render(
      <ImageCarousel images={["https://relay.example/broken.jpg"]} />
    );
    fireEvent.error(screen.getByRole("img"));

    rerender(<ImageCarousel images={["https://relay.example/fixed.jpg"]} />);

    expect(screen.getByRole("img")).toHaveAttribute(
      "src",
      "https://relay.example/fixed.jpg"
    );
  });

  describe("when the browser already gave up before the page was ready", () => {
    const stubImage = (currentSrc: string) => {
      jest
        .spyOn(HTMLImageElement.prototype, "complete", "get")
        .mockReturnValue(true);
      jest
        .spyOn(HTMLImageElement.prototype, "naturalWidth", "get")
        .mockReturnValue(0);
      jest
        .spyOn(HTMLImageElement.prototype, "currentSrc", "get")
        .mockReturnValue(currentSrc);
    };

    afterEach(() => jest.restoreAllMocks());

    it("shows the placeholder for a finished image with no pixels", () => {
      stubImage("https://relay.example/broken.jpg");
      render(<ImageCarousel images={["https://relay.example/broken.jpg"]} />);

      expect(screen.getByRole("img")).toHaveAttribute("src", PLACEHOLDER);
    });

    it("leaves an SVG alone, as it can report no width", () => {
      stubImage("https://relay.example/logo.svg");
      render(<ImageCarousel images={["https://relay.example/logo.svg"]} />);

      expect(screen.getByRole("img")).toHaveAttribute(
        "src",
        "https://relay.example/logo.svg"
      );
    });
  });

  it("leaves a working image alone", () => {
    render(<ImageCarousel images={["https://relay.example/ok.jpg"]} />);
    const image = screen.getByRole("img");

    fireEvent.load(image);

    expect(image).toHaveAttribute("src", "https://relay.example/ok.jpg");
  });
});
