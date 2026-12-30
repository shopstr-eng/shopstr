import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import SectionTestimonials from "../section-testimonials";
import { StorefrontColorScheme, StorefrontSection } from "@/utils/types/types";

const colors = {
  primary: "#111111",
  secondary: "#222222",
  accent: "#333333",
  background: "#ffffff",
  text: "#000000",
} as StorefrontColorScheme;

const renderTestimonial = (rating?: number) =>
  render(
    <SectionTestimonials
      section={
        {
          type: "testimonials",
          testimonials: [{ quote: "Great shop", author: "Alice", rating }],
        } as StorefrontSection
      }
      colors={colors}
    />
  );

const card = () => screen.getByText(/Great shop/).closest(".rounded-xl");

describe("SectionTestimonials", () => {
  it("shows five stars for a rated testimonial", () => {
    renderTestimonial(4);

    expect(screen.getAllByText("★")).toHaveLength(5);
  });

  it("shows no stars and no stray 0 for a rating of 0", () => {
    renderTestimonial(0);

    expect(screen.queryByText("★")).not.toBeInTheDocument();
    expect(card()).not.toHaveTextContent(/^0/);
  });

  it("shows no stars when the testimonial has no rating", () => {
    renderTestimonial();

    expect(screen.queryByText("★")).not.toBeInTheDocument();
    expect(card()).toHaveTextContent(/^“Great shop”/);
  });
});
