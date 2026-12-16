import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { SignerContext } from "@/components/utility-components/nostr-context-provider";
import type { NostrSigner } from "@/utils/nostr/signers/nostr-signer";
import DiscountCodes from "../discount-codes";

describe("DiscountCodes", () => {
  const fetchMock = jest.fn();
  const signer = {
    sign: jest.fn(async (template: object) => ({
      ...template,
      id: "event-id",
      sig: "signature",
      pubkey: "seller-pubkey",
    })),
  } as unknown as NostrSigner;

  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockResolvedValue({ ok: true, json: async () => [] });
    global.fetch = fetchMock as unknown as typeof fetch;
    jest.spyOn(window, "alert").mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("saves a new code without the spaces around it", async () => {
    render(
      <SignerContext.Provider value={{ pubkey: "seller-pubkey", signer }}>
        <DiscountCodes />
      </SignerContext.Provider>
    );

    fireEvent.change(screen.getByLabelText("Code"), {
      target: { value: " save10 " },
    });
    fireEvent.change(screen.getByLabelText("Discount Percentage"), {
      target: { value: "10" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add Code" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/db/discount-codes",
        expect.objectContaining({ method: "POST" })
      )
    );
    const [, request] = fetchMock.mock.calls.find(
      ([, init]) => init?.method === "POST"
    )!;
    expect(JSON.parse(request.body).code).toBe("SAVE10");
  });

  it("shows an inline validation error instead of alert for invalid discount percentages", async () => {
    render(
      <SignerContext.Provider value={{ pubkey: "seller-pubkey", signer }}>
        <DiscountCodes />
      </SignerContext.Provider>
    );

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    fireEvent.change(screen.getByLabelText("Code"), {
      target: { value: "BAD150" },
    });
    fireEvent.change(screen.getByLabelText("Discount Percentage"), {
      target: { value: "150" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add Code" }));

    expect(
      screen.getByText("Discount must be between 0 and 100")
    ).toBeInTheDocument();
    expect(window.alert).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fireEvent.change(screen.getByLabelText("Discount Percentage"), {
      target: { value: "20" },
    });
    expect(
      screen.queryByText("Discount must be between 0 and 100")
    ).not.toBeInTheDocument();
  });

  it("shows FailureModal instead of alert when adding a discount code fails", async () => {
    fetchMock
      .mockResolvedValueOnce({ ok: true, json: async () => [] })
      .mockResolvedValueOnce({ ok: false });

    render(
      <SignerContext.Provider value={{ pubkey: "seller-pubkey", signer }}>
        <DiscountCodes />
      </SignerContext.Provider>
    );

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    fireEvent.change(screen.getByLabelText("Code"), {
      target: { value: "FAIL10" },
    });
    fireEvent.change(screen.getByLabelText("Discount Percentage"), {
      target: { value: "10" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add Code" }));

    expect(
      await screen.findByText("Failed to add discount code")
    ).toBeInTheDocument();
    expect(window.alert).not.toHaveBeenCalled();
  });

  it("labels the delete button accessibly and shows FailureModal when deletion fails", async () => {
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        json: async () => [
          { code: "SAVE10", discount_percentage: 10, expiration: null },
        ],
      })
      .mockResolvedValueOnce({ ok: false });

    render(
      <SignerContext.Provider value={{ pubkey: "seller-pubkey", signer }}>
        <DiscountCodes />
      </SignerContext.Provider>
    );

    const deleteButton = await screen.findByRole("button", {
      name: "Delete discount code SAVE10",
    });
    fireEvent.click(deleteButton);

    const confirmButton = await screen.findByRole("button", {
      name: "Delete Code",
    });
    fireEvent.click(confirmButton);

    expect(
      await screen.findByText("Failed to delete discount code")
    ).toBeInTheDocument();
    expect(window.alert).not.toHaveBeenCalled();
  });
});
