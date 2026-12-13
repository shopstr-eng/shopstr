import type { ButtonHTMLAttributes, ReactNode } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import Custom404 from "@/pages/404";

const mockBack = jest.fn();
const mockPush = jest.fn();

jest.mock("next/router", () => ({
  useRouter: () => ({
    back: mockBack,
    push: mockPush,
  }),
}));

jest.mock("@heroui/react", () => {
  const React = require("react");

  return {
    Button: ({
      children,
      startContent: _startContent,
      ...props
    }: ButtonHTMLAttributes<HTMLButtonElement> & {
      startContent?: ReactNode;
    }) => React.createElement("button", props, children),
  };
});

describe("Custom404", () => {
  const originalHistoryLength = Object.getOwnPropertyDescriptor(
    window.history,
    "length"
  );

  const setHistoryLength = (length: number) => {
    Object.defineProperty(window.history, "length", {
      configurable: true,
      value: length,
    });
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(() => {
    if (originalHistoryLength) {
      Object.defineProperty(window.history, "length", originalHistoryLength);
    }
  });

  it("navigates back when browser history has a previous entry", () => {
    setHistoryLength(2);
    render(<Custom404 />);

    fireEvent.click(screen.getByRole("button", { name: /go back/i }));

    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(mockPush).not.toHaveBeenCalled();
  });

  it("redirects to /marketplace when browser history has no previous entry", () => {
    setHistoryLength(1);
    render(<Custom404 />);

    fireEvent.click(screen.getByRole("button", { name: /go back/i }));

    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith("/marketplace");
    expect(mockBack).not.toHaveBeenCalled();
  });
});
