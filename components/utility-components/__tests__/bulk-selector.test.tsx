import { fireEvent, render, screen } from "@testing-library/react";
import BulkSelector from "@/components/utility-components/bulk-selector";

function openBundles(availableStock?: number) {
  render(
    <BulkSelector
      bulkPrices={
        new Map([
          [3, 250],
          [10, 800],
        ])
      }
      basePrice={100}
      currency="sats"
      selectedBulkOption="1"
      onBulkChange={jest.fn()}
      availableStock={availableStock}
    />
  );
  fireEvent.click(screen.getByRole("button"));
  return (units: string) =>
    screen.getByRole("option", { name: new RegExp(`^${units} units?`) });
}

it("disables bundles with more units than the stock", () => {
  const bundle = openBundles(5);

  expect(bundle("3")).not.toHaveAttribute("aria-disabled");
  expect(bundle("10")).toHaveAttribute("aria-disabled", "true");
  expect(bundle("10")).toHaveTextContent("Not enough stock");
});

it("offers every bundle when the stock is not limited", () => {
  const bundle = openBundles();

  expect(bundle("10")).not.toHaveAttribute("aria-disabled");
  expect(screen.queryByText("Not enough stock")).not.toBeInTheDocument();
});
