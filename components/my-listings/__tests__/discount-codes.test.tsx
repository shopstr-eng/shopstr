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

  it("filters active vs expired codes, supports editing, and copies codes", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => [
        {
          code: "ACTIVE20",
          discount_percentage: 20,
          expiration: nowSec + 3600,
        },
        { code: "OLD10", discount_percentage: 10, expiration: nowSec - 3600 },
      ],
    });

    const writeText = jest.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    render(
      <SignerContext.Provider value={{ pubkey: "seller-pubkey", signer }}>
        <DiscountCodes />
      </SignerContext.Provider>
    );

    expect(await screen.findByText("ACTIVE20")).toBeInTheDocument();
    expect(screen.getByText("OLD10")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Active (1)" }));
    expect(screen.getByText("ACTIVE20")).toBeInTheDocument();
    expect(screen.queryByText("OLD10")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Expired (1)" }));
    expect(screen.queryByText("ACTIVE20")).not.toBeInTheDocument();
    expect(screen.getByText("OLD10")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "All (2)" }));
    fireEvent.click(screen.getByRole("button", { name: "Copy ACTIVE20" }));
    expect(writeText).toHaveBeenCalledWith("ACTIVE20");

    fireEvent.click(screen.getByRole("button", { name: "Edit ACTIVE20" }));
    expect(screen.getByLabelText("Code")).toHaveValue("ACTIVE20");
    expect(screen.getByLabelText("Discount Percentage")).toHaveValue(20);
    expect(
      screen.getByRole("button", { name: "Update Code" })
    ).toBeInTheDocument();
  });

  it("rejects past expiration dates without calling the API", async () => {
    window.alert = jest.fn();

    render(
      <SignerContext.Provider value={{ pubkey: "seller-pubkey", signer }}>
        <DiscountCodes />
      </SignerContext.Provider>
    );

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());

    fireEvent.change(screen.getByLabelText("Code"), {
      target: { value: "PAST10" },
    });
    fireEvent.change(screen.getByLabelText("Discount Percentage"), {
      target: { value: "10" },
    });
    fireEvent.change(screen.getByLabelText("Expiration (Optional)"), {
      target: { value: "2020-01-01T00:00" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add Code" }));

    expect(window.alert).toHaveBeenCalledWith(
      "Expiration date must be in the future"
    );
    expect(
      fetchMock.mock.calls.some(([, init]) => init?.method === "POST")
    ).toBe(false);
  });

  it("surfaces server validation errors when saving fails", async () => {
    window.alert = jest.fn();
    fetchMock.mockImplementation(async (_url, init) => {
      if (init?.method === "POST") {
        return {
          ok: false,
          json: async () => ({
            error: "expiration must be a positive integer Unix timestamp",
          }),
        };
      }
      return { ok: true, json: async () => [] };
    });

    render(
      <SignerContext.Provider value={{ pubkey: "seller-pubkey", signer }}>
        <DiscountCodes />
      </SignerContext.Provider>
    );

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());

    fireEvent.change(screen.getByLabelText("Code"), {
      target: { value: "FAIL10" },
    });
    fireEvent.change(screen.getByLabelText("Discount Percentage"), {
      target: { value: "10" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add Code" }));

    await waitFor(() =>
      expect(window.alert).toHaveBeenCalledWith(
        "expiration must be a positive integer Unix timestamp"
      )
    );
  });
});
