import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { SignerContext } from "@/components/utility-components/nostr-context-provider";
import type { NostrSigner } from "@/utils/nostr/signers/nostr-signer";
import { DISCOUNT_PERCENTAGE_ERROR } from "@/utils/cart-discounts";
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

  it.each(["0", "-5", "0.001", "10.123", "100.01", "150"])(
    "shows an inline validation error instead of alert for invalid discount percentage %s",
    async (invalidPercentage) => {
      render(
        <SignerContext.Provider value={{ pubkey: "seller-pubkey", signer }}>
          <DiscountCodes />
        </SignerContext.Provider>
      );

      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

      fireEvent.change(screen.getByLabelText("Code"), {
        target: { value: "BADCODE" },
      });
      fireEvent.change(screen.getByLabelText("Discount Percentage"), {
        target: { value: invalidPercentage },
      });
      fireEvent.click(screen.getByRole("button", { name: "Add Code" }));

      expect(screen.getByText(DISCOUNT_PERCENTAGE_ERROR)).toBeInTheDocument();
      expect(window.alert).not.toHaveBeenCalled();
      expect(fetchMock).toHaveBeenCalledTimes(1);

      fireEvent.change(screen.getByLabelText("Discount Percentage"), {
        target: { value: "20" },
      });
      expect(
        screen.queryByText(DISCOUNT_PERCENTAGE_ERROR)
      ).not.toBeInTheDocument();
    }
  );

  it.each([
    ["0.01", 0.01],
    ["100", 100],
  ])(
    "accepts valid boundary discount percentage %s",
    async (inputValue, expectedNumeric) => {
      render(
        <SignerContext.Provider value={{ pubkey: "seller-pubkey", signer }}>
          <DiscountCodes />
        </SignerContext.Provider>
      );

      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

      fireEvent.change(screen.getByLabelText("Code"), {
        target: { value: "BOUNDARY" },
      });
      fireEvent.change(screen.getByLabelText("Discount Percentage"), {
        target: { value: inputValue },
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
      expect(JSON.parse(request.body as string).discountPercentage).toBe(
        expectedNumeric
      );
      expect(
        screen.queryByText(DISCOUNT_PERCENTAGE_ERROR)
      ).not.toBeInTheDocument();
    }
  );

  it("keeps Add Code disabled and does not submit for whitespace-only discount codes", async () => {
    render(
      <SignerContext.Provider value={{ pubkey: "seller-pubkey", signer }}>
        <DiscountCodes />
      </SignerContext.Provider>
    );

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    fireEvent.change(screen.getByLabelText("Code"), {
      target: { value: "   " },
    });
    fireEvent.change(screen.getByLabelText("Discount Percentage"), {
      target: { value: "10" },
    });

    const addButton = screen.getByRole("button", { name: "Add Code" });
    expect(addButton).toBeDisabled();
    fireEvent.click(addButton);

    expect(window.alert).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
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
