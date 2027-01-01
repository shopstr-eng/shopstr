import { useState } from "react";
import { render, screen, waitFor, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";

import ShopProfileForm from "../shop-profile-form";
import { ShopMapContext } from "@/utils/context/context";
import {
  SignerContext,
  NostrContext,
} from "@/components/utility-components/nostr-context-provider";
import { createNostrShopEvent } from "@/utils/nostr/nostr-helper-functions";
import { fetchNewerContent } from "@/utils/nostr/save-settings";

jest.mock("next/router", () => ({
  useRouter: jest.fn(() => ({ push: jest.fn() })),
}));
jest.mock("@/utils/nostr/nostr-helper-functions", () => ({
  createNostrShopEvent: jest.fn(),
}));
jest.mock("@/components/utility-components/shopstr-spinner", () => () => null);
jest.mock("@/components/utility-components/file-uploader", () => ({
  FileUploaderButton: () => null,
}));

const publish = createNostrShopEvent as jest.Mock;

jest.mock("@/utils/nostr/save-settings", () => ({
  ...jest.requireActual("@/utils/nostr/save-settings"),
  fetchNewerContent: jest.fn(),
}));
const mockFetchNewerContent = fetchNewerContent as jest.Mock;
const ME = "a".repeat(64);
const OTHER = "b".repeat(64);

type Route = (init?: RequestInit) => {
  status: number;
  body?: unknown;
};

let routes: Record<string, Route>;
let fetchMock: jest.Mock;
const calls: string[] = [];

function respond(status: number, body: unknown = {}) {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  });
}

function setupFetch() {
  fetchMock = jest.fn((url: string, init?: RequestInit) => {
    const key = Object.keys(routes).find((prefix) =>
      String(url).startsWith(prefix)
    );
    calls.push(`${init?.method ?? "GET"} ${url}`);
    if (!key) return respond(200, {});
    const result = routes[key]!(init);
    // status 0 stands for a network failure
    if (result.status === 0) return Promise.reject(new Error("network"));
    return respond(result.status, result.body);
  });
  global.fetch = fetchMock as unknown as typeof fetch;
}

const signer = {
  sign: jest.fn(async (event: object) => ({
    ...event,
    id: "id",
    pubkey: ME,
    sig: "sig",
  })),
};

function renderForm(existing?: string | Record<string, unknown>) {
  const shopData = new Map();
  if (existing) {
    shopData.set(ME, {
      pubkey: ME,
      content: {
        name: "Roastery",
        about: "",
        ui: { picture: "", banner: "" },
        storefront:
          typeof existing === "string" ? { shopSlug: existing } : existing,
      },
    });
  }
  render(
    <NostrContext.Provider value={{ nostr: {} as any }}>
      <SignerContext.Provider value={{ signer: signer as any, pubkey: ME }}>
        <ShopMapContext.Provider
          value={{ shopData, isLoading: false, updateShopData: jest.fn() }}
        >
          <ShopProfileForm />
        </ShopMapContext.Provider>
      </SignerContext.Provider>
    </NostrContext.Provider>
  );
}

async function openStorefront(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: "Storefront" }));
  return screen.getByRole("textbox", { name: "Shop URL" });
}

const status = () => document.getElementById("shop-url-status")!;
const saveButton = () =>
  screen.getByRole("button", { name: "Save Storefront Settings" });
const postCalls = () =>
  calls.filter((c) => c.startsWith("POST /api/storefront/register-slug"));

beforeEach(() => {
  jest.clearAllMocks();
  calls.length = 0;
  publish.mockResolvedValue({});
  routes = {
    "/api/storefront/lookup?slug=": () => ({ status: 404 }),
    "/api/storefront/register-slug": (init) => ({
      status: 200,
      body: { slug: JSON.parse(String(init?.body)).slug },
    }),
  };
  setupFetch();
});

describe("Storefront shop URL", () => {
  test("has no separate save button next to the URL field", async () => {
    const user = userEvent.setup();
    renderForm();
    await openStorefront(user);
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  });

  test("hyphenated names can be typed one key at a time", async () => {
    const user = userEvent.setup();
    renderForm();
    const input = await openStorefront(user);
    await user.type(input, "My Coffee-Shop");
    expect(input).toHaveValue("my-coffee-shop");
  });

  test("reports availability without saving anything", async () => {
    const user = userEvent.setup();
    renderForm();
    const input = await openStorefront(user);
    await user.type(input, "coffee");
    await waitFor(() => expect(status()).toHaveTextContent("Available"));
    expect(postCalls()).toHaveLength(0);
    expect(publish).not.toHaveBeenCalled();
  });

  test("taken by someone else disables save", async () => {
    routes["/api/storefront/lookup?slug="] = () => ({
      status: 200,
      body: { pubkey: OTHER },
    });
    const user = userEvent.setup();
    renderForm();
    const input = await openStorefront(user);
    await user.type(input, "coffee");
    await waitFor(() => expect(status()).toHaveTextContent("already taken"));
    expect(saveButton()).toBeDisabled();
  });

  test("a URL the seller already owns in the database reads as theirs", async () => {
    routes["/api/storefront/lookup?slug="] = () => ({
      status: 200,
      body: { pubkey: ME },
    });
    const user = userEvent.setup();
    renderForm();
    const input = await openStorefront(user);
    await user.type(input, "coffee");
    await waitFor(() => expect(status()).toHaveTextContent("already yours"));
    expect(saveButton()).toBeEnabled();
  });

  test("reserved and too-short names are rejected without a request", async () => {
    const user = userEvent.setup();
    renderForm();
    const input = await openStorefront(user);
    await user.type(input, "privacy");
    expect(status()).toHaveTextContent("reserved");
    await user.clear(input);
    await user.type(input, "a");
    expect(status()).toHaveTextContent("at least 2");
    await new Promise((r) => setTimeout(r, 450));
    expect(calls.some((c) => c.includes("lookup?slug="))).toBe(false);
    expect(saveButton()).toBeDisabled();
  });

  test("ignores a slow answer for an older value", async () => {
    let releaseFirst!: () => void;
    routes["/api/storefront/lookup?slug="] = () => ({ status: 404 });
    const user = userEvent.setup();
    renderForm();
    const input = await openStorefront(user);
    const original = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementationOnce(
      (url: string) =>
        new Promise((resolve) => {
          releaseFirst = () =>
            resolve({
              ok: true,
              status: 200,
              json: () => Promise.resolve({ pubkey: OTHER }),
            });
          calls.push(`GET ${url}`);
        })
    );
    await user.type(input, "coffee");
    await waitFor(() => expect(releaseFirst).toBeDefined());
    fetchMock.mockImplementation(original);
    await user.type(input, "x");
    await waitFor(() => expect(status()).toHaveTextContent("Available"));
    await act(async () => releaseFirst());
    expect(status()).toHaveTextContent("Available");
  });

  test("one save reserves the URL first, then publishes it", async () => {
    const user = userEvent.setup();
    renderForm();
    const input = await openStorefront(user);
    await user.type(input, "coffee");
    await user.click(saveButton());
    await waitFor(() => expect(publish).toHaveBeenCalledTimes(1));
    expect(postCalls()).toHaveLength(1);
    const published = JSON.parse(publish.mock.calls[0][2]);
    expect(published.storefront.shopSlug).toBe("coffee");
    const postIndex = calls.findIndex((c) => c.startsWith("POST"));
    expect(postIndex).toBeGreaterThan(-1);
    await waitFor(() =>
      expect(status()).toHaveTextContent("This is your shop URL")
    );
  });

  test("a name taken at save time publishes nothing", async () => {
    routes["/api/storefront/register-slug"] = () => ({
      status: 409,
      body: { error: "taken" },
    });
    const user = userEvent.setup();
    renderForm();
    const input = await openStorefront(user);
    await user.type(input, "coffee");
    await waitFor(() => expect(status()).toHaveTextContent("Available"));
    await user.click(saveButton());
    expect(await screen.findByRole("alert")).toHaveTextContent("was not saved");
    expect(status()).toHaveTextContent("already taken");
    expect(publish).not.toHaveBeenCalled();
  });

  test("a rejected signature publishes nothing", async () => {
    signer.sign.mockRejectedValueOnce(new Error("nip46 timeout"));
    const user = userEvent.setup();
    renderForm();
    const input = await openStorefront(user);
    await user.type(input, "coffee");
    await user.click(saveButton());
    expect(await screen.findByRole("alert")).toHaveTextContent("was not saved");
    expect(postCalls()).toHaveLength(0);
    expect(publish).not.toHaveBeenCalled();
  });

  test("a failed publish keeps the saved URL and the retry only republishes", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    publish.mockRejectedValueOnce(new Error("no relay"));
    const user = userEvent.setup();
    renderForm();
    const input = await openStorefront(user);
    await user.type(input, "coffee");
    await user.click(saveButton());
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Your shop URL is saved"
    );
    expect(saveButton()).toBeEnabled();
    await user.click(saveButton());
    await waitFor(() => expect(publish).toHaveBeenCalledTimes(2));
    expect(postCalls()).toHaveLength(1);
    expect(JSON.parse(publish.mock.calls[1][2]).storefront.shopSlug).toBe(
      "coffee"
    );
    error.mockRestore();
  });

  test("saving with an unchanged URL skips registration", async () => {
    const user = userEvent.setup();
    renderForm("roastery");
    await openStorefront(user);
    await user.click(saveButton());
    await waitFor(() => expect(publish).toHaveBeenCalledTimes(1));
    expect(postCalls()).toHaveLength(0);
    expect(JSON.parse(publish.mock.calls[0][2]).storefront.shopSlug).toBe(
      "roastery"
    );
  });

  test("clearing an existing URL asks for Remove Storefront instead", async () => {
    const user = userEvent.setup();
    renderForm("roastery");
    const input = await openStorefront(user);
    await user.clear(input);
    await user.click(saveButton());
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Remove Storefront"
    );
    expect(publish).not.toHaveBeenCalled();
  });

  test("double click saves once", async () => {
    let release!: () => void;
    publish.mockImplementationOnce(
      () => new Promise<void>((r) => (release = r))
    );
    const user = userEvent.setup();
    renderForm();
    const input = await openStorefront(user);
    await user.type(input, "coffee");
    const button = saveButton();
    await user.click(button);
    await user.click(button);
    await waitFor(() => expect(publish).toHaveBeenCalledTimes(1));
    await act(async () => release());
    expect(postCalls()).toHaveLength(1);
  });
});

describe("Save Shop on the Basic Info tab", () => {
  const design = {
    colorScheme: {
      primary: "#123456",
      secondary: "#ffffff",
      accent: "#654321",
      background: "#eeeeee",
      text: "#111111",
    },
    productLayout: "list",
    sections: [{ id: "s1", type: "about", heading: "Our beans" }],
  };

  async function saveShop(user: ReturnType<typeof userEvent.setup>) {
    await screen.findByDisplayValue("Roastery");
    await user.click(screen.getByRole("button", { name: /Save Shop/i }));
    await waitFor(() => expect(publish).toHaveBeenCalledTimes(1));
    return JSON.parse(publish.mock.calls[0][2]);
  }

  test("keeps the storefront when the event has no shopSlug and the lookup failed", async () => {
    routes["/api/storefront/lookup?pubkey="] = () => ({ status: 0 });
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    const user = userEvent.setup();
    renderForm(design);
    const published = await saveShop(user);
    expect(published.storefront).toMatchObject({
      colorScheme: design.colorScheme,
      productLayout: "list",
      sections: design.sections,
    });
    error.mockRestore();
  });

  test("keeps the slug and custom domain when the domain lookup failed", async () => {
    routes["/api/storefront/custom-domain"] = () => ({ status: 0 });
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    const user = userEvent.setup();
    renderForm({
      ...design,
      shopSlug: "roastery",
      customDomain: "shop.example.com",
    });
    const published = await saveShop(user);
    expect(published.storefront).toMatchObject({
      shopSlug: "roastery",
      customDomain: "shop.example.com",
      productLayout: "list",
    });
    error.mockRestore();
  });

  test("keeps storefront fields this form does not edit", async () => {
    const user = userEvent.setup();
    renderForm({ ...design, shopSlug: "roastery", futureField: "keep me" });
    const published = await saveShop(user);
    expect(published.storefront.futureField).toBe("keep me");
  });

  test("a shop without a storefront still saves without one", async () => {
    const user = userEvent.setup();
    const shopData = new Map([
      [
        ME,
        {
          pubkey: ME,
          created_at: 0,
          content: {
            name: "Roastery",
            about: "",
            ui: { picture: "", banner: "", theme: "", darkMode: false },
            merchants: [],
          },
        },
      ],
    ]);
    render(
      <NostrContext.Provider value={{ nostr: {} as any }}>
        <SignerContext.Provider value={{ signer: signer as any, pubkey: ME }}>
          <ShopMapContext.Provider
            value={{ shopData, isLoading: false, updateShopData: jest.fn() }}
          >
            <ShopProfileForm />
          </ShopMapContext.Provider>
        </SignerContext.Provider>
      </NostrContext.Provider>
    );
    const published = await saveShop(user);
    expect(published.storefront).toBeUndefined();
  });

  test("after Remove Storefront, Save Shop does not bring it back", async () => {
    const confirm = jest.spyOn(window, "confirm").mockReturnValue(true);
    routes["/api/storefront/register-slug"] = () => ({ status: 200, body: {} });
    const user = userEvent.setup();
    renderForm({ ...design, shopSlug: "roastery" });
    await screen.findByDisplayValue("Roastery");
    await user.click(screen.getByRole("button", { name: "Storefront" }));
    await user.click(screen.getByRole("button", { name: "Remove Storefront" }));
    await waitFor(() => expect(publish).toHaveBeenCalledTimes(1));
    expect(JSON.parse(publish.mock.calls[0][2]).storefront).toBeUndefined();
    await user.click(screen.getByRole("button", { name: "Basic Info" }));
    await user.click(screen.getByRole("button", { name: /Save Shop/i }));
    await waitFor(() => expect(publish).toHaveBeenCalledTimes(2));
    expect(JSON.parse(publish.mock.calls[1][2]).storefront).toBeUndefined();
    confirm.mockRestore();
  });
});

describe("a newer shop that page load missed", () => {
  const loaded = {
    name: "Roastery",
    about: "",
    ui: { picture: "", banner: "" },
    storefront: { shopSlug: "roastery", fontBody: "Inter" },
  };
  const newer = {
    ...loaded,
    about: "Changed elsewhere",
    paymentMethodDiscounts: { bitcoin: 10 },
    ui: { picture: "https://new.example/logo.png", banner: "" },
    storefront: {
      shopSlug: "roastery",
      fontBody: "Lato",
      productLayout: "list",
      contactEmail: "shop@new.example",
    },
  };
  const view = (content: unknown, created_at: number) => (
    <NostrContext.Provider value={{ nostr: {} as any }}>
      <SignerContext.Provider value={{ signer: signer as any, pubkey: ME }}>
        <ShopMapContext.Provider
          value={{
            shopData: new Map([
              [ME, { pubkey: ME, created_at, content: content as any }],
            ]),
            isLoading: false,
            updateShopData: jest.fn(),
          }}
        >
          <ShopProfileForm />
        </ShopMapContext.Provider>
      </SignerContext.Provider>
    </NostrContext.Provider>
  );
  const published = async () => {
    await waitFor(() => expect(publish).toHaveBeenCalledTimes(1));
    return JSON.parse(publish.mock.calls[0][2]);
  };
  async function rename(user: ReturnType<typeof userEvent.setup>) {
    const name = await screen.findByDisplayValue("Roastery");
    await user.clear(name);
    await user.type(name, "Edited");
  }

  test("Save Shop changes only the edited field", async () => {
    mockFetchNewerContent.mockResolvedValueOnce(newer);
    const user = userEvent.setup();
    render(view(loaded, 100));
    await rename(user);
    await user.click(screen.getByRole("button", { name: "Save Shop" }));

    expect(await published()).toEqual({
      ...newer,
      name: "Edited",
      merchants: [ME],
    });
    expect(mockFetchNewerContent.mock.calls[0].slice(1)).toEqual([
      ME,
      30019,
      100,
    ]);
  });

  test("Save Shop ignores a newer version that loads while it waits", async () => {
    let answer!: (content: unknown) => void;
    mockFetchNewerContent.mockReturnValueOnce(
      new Promise((resolve) => (answer = resolve))
    );
    const user = userEvent.setup();
    const { rerender } = render(view(loaded, 100));
    await rename(user);
    await user.click(screen.getByRole("button", { name: "Save Shop" }));
    rerender(view(newer, 200));
    await act(async () => answer(newer));

    expect(await published()).toMatchObject({
      name: "Edited",
      about: "Changed elsewhere",
      storefront: newer.storefront,
    });
  });

  test("the storefront save changes only the edited field", async () => {
    mockFetchNewerContent.mockResolvedValueOnce(newer);
    const user = userEvent.setup();
    render(view(loaded, 100));
    const input = await openStorefront(user);
    await user.clear(input);
    await user.type(input, "coffee");
    await user.click(saveButton());

    expect(await published()).toEqual({
      ...newer,
      merchants: [ME],
      storefront: { ...newer.storefront, shopSlug: "coffee" },
    });
  });

  test("Remove Storefront keeps the rest of the newer version", async () => {
    const confirm = jest.spyOn(window, "confirm").mockReturnValue(true);
    mockFetchNewerContent.mockResolvedValueOnce(newer);
    const user = userEvent.setup();
    render(view(loaded, 100));
    await openStorefront(user);
    await user.click(
      screen.getByRole("button", { name: /Remove Storefront/i })
    );

    const { storefront: _storefront, ...rest } = newer;
    expect(await published()).toEqual(rest);
    confirm.mockRestore();
  });

  test("saving twice doesn't bring back what the newer version removed", async () => {
    const removed = {
      ...loaded,
      freeShippingThreshold: 50,
      freeShippingCurrency: "EUR",
      storefront: {
        ...loaded.storefront,
        contactEmail: "old@shop.example",
        sections: [{ id: "s1", type: "about", heading: "Old" }],
        showWalletPage: true,
      },
    };
    const newest = { ...loaded, storefront: { shopSlug: "roastery" } };
    const Shop = () => {
      const [content, setContent] = useState<any>(removed);
      return (
        <NostrContext.Provider value={{ nostr: {} as any }}>
          <SignerContext.Provider value={{ signer: signer as any, pubkey: ME }}>
            <ShopMapContext.Provider
              value={{
                shopData: new Map([
                  [ME, { pubkey: ME, created_at: 0, content }],
                ]),
                isLoading: false,
                updateShopData: (shop) => setContent(shop.content),
              }}
            >
              <ShopProfileForm />
            </ShopMapContext.Provider>
          </SignerContext.Provider>
        </NostrContext.Provider>
      );
    };
    mockFetchNewerContent.mockResolvedValueOnce(newest);
    const user = userEvent.setup();
    render(<Shop />);
    await screen.findByDisplayValue("50");
    await user.click(screen.getByRole("button", { name: "Save Shop" }));
    const first = await published();
    expect(first).toEqual({ ...newest, merchants: [ME] });

    // The second read finds the version that was just saved.
    mockFetchNewerContent.mockResolvedValueOnce(first);
    await user.click(await screen.findByRole("button", { name: "Save Shop" }));
    await waitFor(() => expect(publish).toHaveBeenCalledTimes(2));
    expect(JSON.parse(publish.mock.calls[1][2])).toEqual(first);
  });

  test("the storefront save keeps a newer version that loads while the URL is registered", async () => {
    let approve!: () => void;
    signer.sign.mockImplementationOnce(
      (event: object) =>
        new Promise((resolve) => {
          approve = () =>
            resolve({ ...event, id: "id", pubkey: ME, sig: "sig" });
        })
    );
    mockFetchNewerContent.mockResolvedValueOnce(newer);
    const user = userEvent.setup();
    const { rerender } = render(view(loaded, 100));
    const input = await openStorefront(user);
    await user.clear(input);
    await user.type(input, "coffee");
    await user.click(saveButton());
    await waitFor(() => expect(approve).toBeDefined());
    rerender(view(newer, 200));
    await act(async () => approve());

    expect(await published()).toEqual({
      ...newer,
      merchants: [ME],
      storefront: { ...newer.storefront, shopSlug: "coffee" },
    });
  });

  test("keeps what was typed before a shop without a storefront loads", async () => {
    const user = userEvent.setup();
    const { storefront: _storefront, ...withoutStorefront } = loaded;
    const { rerender } = render(view(withoutStorefront, 100));
    await openStorefront(user);
    await user.type(screen.getByLabelText("Contact Email"), "me@shop.example");
    rerender(view(withoutStorefront, 200));

    expect(screen.getByLabelText("Contact Email")).toHaveValue(
      "me@shop.example"
    );
  });
});
