import React from "react";
import { render, screen, fireEvent, within } from "@testing-library/react";
import "@testing-library/jest-dom";
import CompactCategories from "../compact-categories";

jest.mock("@/utils/STATIC-VARIABLES", () => ({
  CATEGORIES: ["Electronics", "Books", "Home & Kitchen", "Art"],
}));

jest.mock("@heroui/react", () => ({
  Chip: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="chip">{children}</div>
  ),
  Tooltip: ({
    children,
    content,
    isDisabled,
  }: {
    children: React.ReactNode;
    content?: React.ReactNode;
    isDisabled?: boolean;
  }) => (
    <div data-testid="tooltip" data-disabled={isDisabled}>
      <div data-testid="tooltip-trigger">{children}</div>
      <div data-testid="tooltip-content">{content}</div>
    </div>
  ),
}));

describe("CompactCategories", () => {
  it("renders null if no categories are provided", () => {
    const { container } = render(<CompactCategories categories={[]} />);
    expect(container.firstChild).toBeNull();
  });

  it("renders null if all provided categories are invalid", () => {
    const { container } = render(
      <CompactCategories categories={["invalid1", "invalid2"]} />
    );
    expect(container.firstChild).toBeNull();
  });

  it("renders only a single chip if one valid category is provided", () => {
    render(<CompactCategories categories={["Books"]} />);
    const chip = within(screen.getByTestId("tooltip-trigger")).getByTestId(
      "chip"
    );
    expect(chip).toHaveTextContent("Books");
    expect(screen.queryByText(/,\s*\.\.\./)).not.toBeInTheDocument();
  });

  it("disables the tooltip when only one category is present", () => {
    render(<CompactCategories categories={["Books"]} />);
    const tooltip = screen.getByTestId("tooltip");
    expect(tooltip).toHaveAttribute("data-disabled", "true");
  });

  it("renders the longest category first with ellipsis for multiple categories", () => {
    render(<CompactCategories categories={["Art", "Electronics"]} />);
    const chip = within(screen.getByTestId("tooltip-trigger")).getByTestId(
      "chip"
    );
    expect(chip).toHaveTextContent("Electronics, ...");
  });

  it("enables the tooltip when multiple categories are present", () => {
    render(<CompactCategories categories={["Art", "Electronics"]} />);
    const tooltip = screen.getByTestId("tooltip");
    expect(tooltip).toHaveAttribute("data-disabled", "false");
  });

  it("filters out invalid categories and renders only the valid ones", () => {
    render(<CompactCategories categories={["Books", "invalid", "Art"]} />);
    const chip = within(screen.getByTestId("tooltip-trigger")).getByTestId(
      "chip"
    );
    expect(chip).toHaveTextContent("Books, ...");
  });

  it("updates the display on click to show only the primary category", () => {
    render(<CompactCategories categories={["Art", "Books"]} />);

    expect(screen.getByText(/,\s*\.\.\./)).toBeInTheDocument();

    const trigger = within(screen.getByTestId("tooltip-trigger")).getByTestId(
      "chip"
    ).parentElement;
    expect(trigger).toBeInTheDocument();

    fireEvent.click(trigger!);

    expect(screen.queryByText(/,\s*\.\.\./)).not.toBeInTheDocument();
  });

  it("sorts all tooltip category chips from longest to shortest", () => {
    render(
      <CompactCategories
        categories={["Art", "Home & Kitchen", "Books", "Electronics"]}
      />
    );

    const tooltipChips = within(
      screen.getByTestId("tooltip-content")
    ).getAllByTestId("chip");

    expect(tooltipChips.map((chip) => chip.textContent)).toEqual([
      "Home & Kitchen",
      "Electronics",
      "Books",
      "Art",
    ]);
  });

  it("renders the expected tooltip chip count after filtering invalid categories", () => {
    render(
      <CompactCategories
        categories={[
          "Art",
          "invalid-one",
          "Books",
          "invalid-two",
          "Electronics",
        ]}
      />
    );

    const tooltipChips = within(
      screen.getByTestId("tooltip-content")
    ).getAllByTestId("chip");

    expect(tooltipChips).toHaveLength(3);
    expect(tooltipChips.map((chip) => chip.textContent)).toEqual([
      "Electronics",
      "Books",
      "Art",
    ]);
  });
});
