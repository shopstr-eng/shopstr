import { render, screen, act, fireEvent } from "@testing-library/react";
import "@testing-library/jest-dom";
import Transactions from "../transactions";
import { Transaction, TRANSACTION_TYPES } from "@/utils/types/types";
import { storage, STORAGE_KEYS } from "@/utils/storage";

jest.mock("@heroicons/react/24/outline", () => ({
  ArrowDownTrayIcon: () => <div data-testid="icon-deposit" />,
  ArrowUpTrayIcon: () => <div data-testid="icon-withdraw" />,
  BanknotesIcon: () => <div data-testid="icon-nutsack" />,
  BoltIcon: () => <div data-testid="icon-lightning" />,
  ShoppingBagIcon: () => <div data-testid="icon-purchase" />,
}));

// No more mocks needed for getLocalStorageData as we use StorageManager now

describe("Transactions", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    window.localStorage.clear();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  it("should render headers but no transactions when history is empty", () => {
    render(<Transactions />);
    expect(screen.getByText("Type")).toBeInTheDocument();
    expect(screen.getByText("Amount")).toBeInTheDocument();
    expect(screen.getByText("Date")).toBeInTheDocument();
    expect(screen.queryAllByRole("row")).toHaveLength(1);
  });

  it("should render transactions from localStorage on initial load", () => {
    const mockHistory: Transaction[] = [
      { type: TRANSACTION_TYPES.RECEIVE, amount: 1000, date: 1721915400 },
      { type: TRANSACTION_TYPES.SEND, amount: 500, date: 1721915500 },
    ];
    window.localStorage.setItem("history", JSON.stringify(mockHistory));

    render(<Transactions />);

    expect(screen.getByText("1000 sats")).toBeInTheDocument();
    expect(screen.getByText("500 sats")).toBeInTheDocument();
    expect(screen.getByTestId("icon-deposit")).toBeInTheDocument();
    expect(screen.getByTestId("icon-withdraw")).toBeInTheDocument();
  });

  it("should correctly render an icon for each transaction type", () => {
    const mockHistory: Transaction[] = [
      { type: TRANSACTION_TYPES.RECEIVE, amount: 100, date: 1721915400 },
      { type: TRANSACTION_TYPES.SEND, amount: 100, date: 1721915400 },
      { type: TRANSACTION_TYPES.MINT, amount: 100, date: 1721915400 },
      { type: TRANSACTION_TYPES.LIGHTNING_PAY, amount: 100, date: 1721915400 },
      { type: TRANSACTION_TYPES.PURCHASE, amount: 100, date: 1721915400 },
    ];
    window.localStorage.setItem("history", JSON.stringify(mockHistory));

    render(<Transactions />);

    expect(screen.getByTestId("icon-deposit")).toBeInTheDocument();
    expect(screen.getByTestId("icon-withdraw")).toBeInTheDocument();
    expect(screen.getByTestId("icon-nutsack")).toBeInTheDocument();
    expect(screen.getByTestId("icon-lightning")).toBeInTheDocument();
    expect(screen.getByTestId("icon-purchase")).toBeInTheDocument();
  });

  it("should update the view when new transactions are written to storage", () => {
    const initialHistory: Transaction[] = [
      { type: TRANSACTION_TYPES.RECEIVE, amount: 100, date: 1721915400 },
    ];
    storage.setJson(STORAGE_KEYS.HISTORY, initialHistory);
    render(<Transactions />);

    expect(screen.getByText("100 sats")).toBeInTheDocument();
    expect(screen.queryByText("200 sats")).not.toBeInTheDocument();

    const updatedHistory: Transaction[] = [
      ...initialHistory,
      { type: TRANSACTION_TYPES.SEND, amount: 200, date: 1721915500 },
    ];

    act(() => {
      storage.setJson(STORAGE_KEYS.HISTORY, updatedHistory);
    });

    expect(screen.getByText("200 sats")).toBeInTheDocument();
  });

  it("should clean up storage listeners on component unmount", () => {
    const removeEventListenerSpy = jest.spyOn(window, "removeEventListener");

    const { unmount } = render(<Transactions />);

    unmount();

    expect(removeEventListenerSpy).toHaveBeenCalledWith(
      "storage",
      expect.any(Function)
    );
  });

  it("shows distinct empty states for empty history vs no matching filters", () => {
    render(<Transactions />);
    expect(screen.getByText("No transactions yet.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Export CSV" })).toBeDisabled();

    const mockHistory: Transaction[] = [
      { type: TRANSACTION_TYPES.RECEIVE, amount: 1000, date: 1721915400 },
    ];
    act(() => {
      storage.setJson(STORAGE_KEYS.HISTORY, mockHistory);
    });

    fireEvent.click(screen.getByRole("button", { name: "Purchase" }));
    expect(
      screen.getByText("No transactions match your filter.")
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Clear Filters" }));
    expect(screen.getByText("1000 sats")).toBeInTheDocument();
  });

  it("filters transactions, updates summary totals, and exports CSV", () => {
    const mockHistory: Transaction[] = [
      { type: TRANSACTION_TYPES.RECEIVE, amount: 1000, date: 1721915400 },
      { type: TRANSACTION_TYPES.SEND, amount: 400, date: 1721915500 },
    ];
    storage.setJson(STORAGE_KEYS.HISTORY, mockHistory);

    const createObjectURLMock = jest.fn(() => "blob:mock-csv");
    const revokeObjectURLMock = jest.fn();
    Object.defineProperty(URL, "createObjectURL", {
      value: createObjectURLMock,
      writable: true,
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      value: revokeObjectURLMock,
      writable: true,
    });
    const clickSpy = jest
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});

    render(<Transactions />);
    expect(screen.getByText("Showing 2 transactions")).toBeInTheDocument();
    expect(screen.getByText("Net: +600 sats")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(screen.queryByText("1000 sats")).not.toBeInTheDocument();
    expect(screen.getByText("400 sats")).toBeInTheDocument();
    expect(screen.getByText("Showing 1 transaction of 2")).toBeInTheDocument();
    expect(screen.getByText("Net: -400 sats")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Export CSV" }));
    expect(createObjectURLMock).toHaveBeenCalledTimes(1);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectURLMock).toHaveBeenCalledWith("blob:mock-csv");

    clickSpy.mockRestore();
  });
});
