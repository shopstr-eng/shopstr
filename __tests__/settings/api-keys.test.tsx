import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import ApiKeysPage from "@/pages/settings/api-keys";
import { SignerContext } from "@/components/utility-components/nostr-context-provider";
import {
  buildApiKeysListProof,
  buildMcpRequestProofTemplate,
  MCP_SIGNED_EVENT_HEADER,
} from "@/utils/mcp/request-proof";

jest.mock("next/router", () => ({
  useRouter: () => ({
    replace: jest.fn(),
    push: jest.fn(),
  }),
}));

jest.mock("@/components/settings/settings-bread-crumbs", () => ({
  SettingsBreadCrumbs: () => <div data-testid="breadcrumbs" />,
}));

jest.mock("@/components/utility-components/confirmation-modal", () => ({
  __esModule: true,
  default: ({
    isOpen,
    title,
    message,
    confirmText,
    onConfirm,
    onCancel,
  }: any) =>
    isOpen ? (
      <div data-testid="confirmation-modal">
        <span>{title}</span>
        <span>{message}</span>
        <button type="button" onClick={onConfirm}>
          {confirmText}
        </button>
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    ) : null,
}));

jest.mock("@heroui/react", () => ({
  useDisclosure: () => ({
    isOpen: false,
    onOpen: jest.fn(),
    onClose: jest.fn(),
  }),
  Button: ({ children, onClick, isDisabled, isLoading, type }: any) => (
    <button
      disabled={Boolean(isDisabled || isLoading)}
      onClick={onClick}
      type={type || "button"}
    >
      {children}
    </button>
  ),
  Input: ({ value, onValueChange, label }: any) => (
    <label>
      {label}
      <input
        aria-label={label}
        value={value}
        onChange={(event) => onValueChange?.(event.target.value)}
      />
    </label>
  ),
  Select: ({ children, label, selectedKeys, onChange }: any) => {
    const selectedValue = String(Array.from(selectedKeys || [])[0] || "read");
    return (
      <label>
        {label}
        <select aria-label={label} value={selectedValue} onChange={onChange}>
          {children}
        </select>
      </label>
    );
  },
  SelectItem: ({ children, value }: any) => (
    <option value={value}>{children}</option>
  ),
  Spinner: () => <div>Loading...</div>,
}));

describe("ApiKeysPage", () => {
  const sign = jest.fn();
  const fetchMock = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    (global as any).fetch = fetchMock;
    Object.assign(navigator, {
      clipboard: {
        writeText: jest.fn().mockResolvedValue(undefined),
      },
    });
    sign.mockResolvedValue({
      id: "signed-proof-id",
      pubkey: "f".repeat(64),
      kind: 27235,
      created_at: 1710000000,
      tags: [],
      content: "",
      sig: "signature",
    });
  });

  function renderPage() {
    return render(
      <SignerContext.Provider
        value={{
          pubkey: "f".repeat(64),
          isLoggedIn: true,
          signer: { sign } as any,
        }}
      >
        <ApiKeysPage />
      </SignerContext.Provider>
    );
  }

  it("signs the list-keys request and sends the signed proof header", async () => {
    fetchMock.mockResolvedValueOnce({
      json: async () => ({ keys: [] }),
    });

    renderPage();

    await waitFor(() => expect(sign).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    const [url, options] = fetchMock.mock.calls[0]!;
    expect(url).toContain("/api/mcp/api-keys?pubkey=");
    expect(options.headers[MCP_SIGNED_EVENT_HEADER]).toBe(
      JSON.stringify(await sign.mock.results[0]!.value)
    );

    const proofTemplate = sign.mock.calls[0]![0];
    expect(proofTemplate.tags).toEqual(
      buildMcpRequestProofTemplate(buildApiKeysListProof("f".repeat(64))).tags
    );
  });

  it("sends a signed proof when creating a new API key", async () => {
    fetchMock
      .mockResolvedValueOnce({
        json: async () => ({ keys: [] }),
      })
      .mockResolvedValueOnce({
        json: async () => ({
          success: true,
          key: "sk_created",
        }),
      })
      .mockResolvedValueOnce({
        json: async () => ({ keys: [] }),
      });

    renderPage();

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    fireEvent.change(screen.getByLabelText("Key Name"), {
      target: { value: "My Agent" },
    });
    fireEvent.click(screen.getByRole("button", { name: /generate api key/i }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));

    const createCall = fetchMock.mock.calls[1]!;
    const requestBody = JSON.parse(createCall[1].body);
    expect(requestBody).toEqual(
      expect.objectContaining({
        name: "My Agent",
        permissions: "read",
        pubkey: "f".repeat(64),
        signedEvent: expect.objectContaining({
          id: "signed-proof-id",
        }),
      })
    );
  });

  it("uses independent copy feedback and accessible labels for endpoint URL and created API key buttons", async () => {
    fetchMock
      .mockResolvedValueOnce({ json: async () => ({ keys: [] }) })
      .mockResolvedValueOnce({
        json: async () => ({ success: true, key: "sk_secret" }),
      })
      .mockResolvedValueOnce({ json: async () => ({ keys: [] }) });

    renderPage();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    const endpointBtn = screen.getByRole("button", {
      name: "Copy MCP endpoint URL",
    });
    expect(endpointBtn.getAttribute("type")).toBe("button");

    fireEvent.change(screen.getByLabelText("Key Name"), {
      target: { value: "Agent Key" },
    });
    fireEvent.click(screen.getByRole("button", { name: /generate api key/i }));

    await screen.findByText(/API key created!/);
    const keyBtn = screen.getByRole("button", { name: "Copy API key" });
    expect(keyBtn.getAttribute("type")).toBe("button");

    fireEvent.click(endpointBtn);
    await waitFor(() =>
      expect(endpointBtn.querySelector("svg")?.getAttribute("class")).toContain(
        "text-green-600"
      )
    );
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(
      expect.stringContaining("/api/mcp")
    );
    expect(keyBtn.querySelector("svg")?.getAttribute("class")).not.toContain(
      "text-green-600"
    );

    fireEvent.click(keyBtn);
    await waitFor(() =>
      expect(keyBtn.querySelector("svg")?.getAttribute("class")).toContain(
        "text-green-600"
      )
    );
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith("sk_secret");
  });

  it("requires confirmation before revoking, disables revoke while pending, and prevents stale banner overlap", async () => {
    const activeKey = {
      id: 7,
      key_prefix: "sk_abc123",
      name: "Temp Key 1",
      permissions: "read",
      created_at: "2026-01-01T00:00:00.000Z",
      last_used_at: null,
      is_active: true,
    };
    let resolveRevoke!: (value: unknown) => void;
    const pendingRevoke = new Promise((resolve) => {
      resolveRevoke = resolve;
    });

    fetchMock
      .mockResolvedValueOnce({ json: async () => ({ keys: [activeKey] }) })
      .mockReturnValueOnce(pendingRevoke)
      .mockResolvedValueOnce({ json: async () => ({ keys: [] }) })
      .mockResolvedValueOnce({
        json: async () => ({ success: true, key: "sk_second" }),
      })
      .mockResolvedValueOnce({ json: async () => ({ keys: [] }) });

    renderPage();

    const revokeRowBtn = await screen.findByRole("button", { name: /revoke/i });
    fireEvent.click(revokeRowBtn);

    expect(screen.getByTestId("confirmation-modal")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByTestId("confirmation-modal")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fireEvent.click(revokeRowBtn);
    const modal = screen.getByTestId("confirmation-modal");
    const confirmBtn = Array.from(modal.querySelectorAll("button")).find(
      (btn) => btn.textContent === "Revoke"
    )!;
    fireEvent.click(confirmBtn);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect((revokeRowBtn as HTMLButtonElement).disabled).toBe(true);

    resolveRevoke({ json: async () => ({ success: true }) });
    expect(await screen.findByText("API key revoked.")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Key Name"), {
      target: { value: "Temp Key 2" },
    });
    fireEvent.click(screen.getByRole("button", { name: /generate api key/i }));

    await screen.findByText(/API key created!/);
    expect(screen.queryByText("API key revoked.")).toBeNull();
  });
});
