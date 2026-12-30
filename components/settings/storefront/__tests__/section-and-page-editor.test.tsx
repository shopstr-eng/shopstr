import React, { useState } from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";

import SectionEditor from "../section-editor";
import PageEditor from "../page-editor";
import SectionComparison from "@/components/storefront/sections/section-comparison";
import { StorefrontPage, StorefrontSection } from "@/utils/types/types";

jest.mock("@/components/utility-components/file-uploader", () => ({
  FileUploaderButton: ({ children }: { children?: React.ReactNode }) => (
    <button type="button">{children || "Upload Image"}</button>
  ),
}));

const COLORS = {
  primary: "#111111",
  secondary: "#eeeeee",
  accent: "#f59e0b",
  background: "#ffffff",
  text: "#111111",
};

describe("SectionEditor", () => {
  it("renders a single image uploader for image sections", () => {
    const section: StorefrontSection = {
      id: "img-1",
      type: "image",
      enabled: true,
    };

    render(
      <SectionEditor
        section={section}
        onChange={jest.fn()}
        onRemove={jest.fn()}
        onMoveUp={jest.fn()}
        onMoveDown={jest.fn()}
        isFirst
        isLast
      />
    );

    fireEvent.click(screen.getByText("Image"));
    expect(
      screen.getAllByRole("button", { name: "Upload Image" })
    ).toHaveLength(1);
    expect(screen.getByLabelText("Caption (optional)")).toBeInTheDocument();
  });

  it("edits comparison features and columns so SectionComparison renders the table", async () => {
    const user = userEvent.setup();
    let latestSection: StorefrontSection = {
      id: "cmp-1",
      type: "comparison",
      heading: "Compare Plans",
      enabled: true,
    };

    const StatefulSectionEditor = () => {
      const [section, setSection] = useState<StorefrontSection>(latestSection);
      return (
        <SectionEditor
          section={section}
          onChange={(next) => {
            latestSection = next;
            setSection(next);
          }}
          onRemove={jest.fn()}
          onMoveUp={jest.fn()}
          onMoveDown={jest.fn()}
          isFirst
          isLast
        />
      );
    };

    const { unmount } = render(<StatefulSectionEditor />);
    fireEvent.click(screen.getByText("Comparison"));

    fireEvent.click(screen.getByRole("button", { name: "+ Add Feature" }));
    fireEvent.click(screen.getByRole("button", { name: "+ Add Feature" }));
    await user.type(screen.getByLabelText("Feature 1"), "Lightning Ready");
    await user.type(screen.getByLabelText("Feature 2"), "Cashu Support");

    fireEvent.click(screen.getByRole("button", { name: "+ Add Column" }));
    await user.type(screen.getByLabelText("Column 1 Heading"), "Our Shop");
    await user.type(screen.getByLabelText("Lightning Ready"), "Yes");
    await user.type(screen.getByLabelText("Cashu Support"), "Native");

    // Removing feature 1 keeps feature 2 and its column value aligned
    fireEvent.click(screen.getByRole("button", { name: "Remove feature 1" }));

    expect(latestSection.comparisonFeatures).toEqual(["Cashu Support"]);
    expect(latestSection.comparisonColumns).toEqual([
      { heading: "Our Shop", values: ["Native"] },
    ]);

    unmount();

    render(<SectionComparison section={latestSection} colors={COLORS} />);
    expect(screen.getByText("Compare Plans")).toBeInTheDocument();
    expect(screen.getByText("Our Shop")).toBeInTheDocument();
    expect(screen.getByText("Cashu Support")).toBeInTheDocument();
    expect(screen.getByText("Native")).toBeInTheDocument();
  });
});

describe("PageEditor", () => {
  it("auto-updates URL slug while typing Page Title and respects manual slug edits", async () => {
    const user = userEvent.setup();
    const StatefulPageEditor = () => {
      const [pages, setPages] = useState<StorefrontPage[]>([]);
      return <PageEditor pages={pages} onChange={setPages} />;
    };

    render(<StatefulPageEditor />);
    fireEvent.click(
      screen.getByRole("button", { name: /\+ add custom page/i })
    );

    const titleInput = screen.getByLabelText("Page Title");
    const slugInput = screen.getByLabelText("URL Slug") as HTMLInputElement;

    await user.type(titleInput, "About Us");
    expect(slugInput.value).toBe("about-us");

    await user.clear(slugInput);
    await user.type(slugInput, "our-story");
    await user.type(titleInput, " Today");
    expect(slugInput.value).toBe("our-story");
  });

  it("keeps the currently expanded page open when an earlier page is removed", () => {
    const initialPages: StorefrontPage[] = [
      { id: "p1", title: "First Page", slug: "first", sections: [] },
      { id: "p2", title: "Second Page", slug: "second", sections: [] },
    ];
    const StatefulPageEditor = () => {
      const [pages, setPages] = useState<StorefrontPage[]>(initialPages);
      return <PageEditor pages={pages} onChange={setPages} />;
    };

    const { container } = render(<StatefulPageEditor />);
    fireEvent.click(screen.getByText("Second Page"));
    expect(screen.getByDisplayValue("Second Page")).toBeInTheDocument();

    // Remove the first page (above the expanded second page)
    const removeButtons = container.querySelectorAll("button.text-red-500");
    fireEvent.click(removeButtons[0]!);

    expect(screen.queryByText("First Page")).not.toBeInTheDocument();
    expect(screen.getByDisplayValue("Second Page")).toBeInTheDocument();
  });
});
