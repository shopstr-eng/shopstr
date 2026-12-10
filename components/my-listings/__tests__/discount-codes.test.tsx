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
});
