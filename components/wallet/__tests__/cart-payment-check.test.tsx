import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { getEncodedToken, type Proof } from "@cashu/cashu-ts";
import { SignerContext } from "@/components/utility-components/nostr-context-provider";
import { STORAGE_KEY_PREFIXES, STORAGE_KEYS } from "@/utils/storage";
import UnconfirmedCartPayments from "../unconfirmed-cart-payments";

const buyer = "a".repeat(64);
const seller = "b".repeat(64);
const mint = "https://mint.example/Bitcoin";
const key = STORAGE_KEY_PREFIXES.QUARANTINED_CART_PAYMENT + "order-1";
const originalFetch = global.fetch;
const request = jest.fn();
const signer = {
  getPubKey: jest.fn(),
  decrypt: jest.fn(),
  encrypt: jest.fn(),
  connect: jest.fn(),
  sign: jest.fn(),
  close: jest.fn(),
  toJSON: jest.fn(),
};

function token(issuer = mint, id = "01" + "c".repeat(64)) {
  return getEncodedToken({
    mint: issuer,
    proofs: [8, 2].map((amount, i) => ({
      id,
      amount,
      secret: "test-secret-" + i,
      C: "02" + String(i + 1).repeat(64),
    })) as unknown as Proof[],
  });
}

function view(pubkey = buyer) {
  return (
    <SignerContext.Provider value={{ pubkey, signer, isLoggedIn: true }}>
      <UnconfirmedCartPayments />
    </SignerContext.Provider>
  );
}

function reply(...states: string[]) {
  request.mockImplementationOnce(async (_url: string, init: RequestInit) => {
    const { Ys } = JSON.parse(String(init.body));
    return {
      ok: true,
      json: async () => ({
        states: states.map((state, i) => ({ Y: Ys[i], state })).reverse(),
      }),
    };
  });
}

const check = () =>
  fireEvent.click(
    screen.getByRole("button", { name: /Check with mint|Check again/ })
  );

beforeEach(() => {
  jest.resetAllMocks();
  global.fetch = request;
  signer.getPubKey.mockResolvedValue(buyer);
  signer.decrypt.mockResolvedValue(token());
  localStorage.clear();
  localStorage.setItem(
    STORAGE_KEYS.MINTS,
    JSON.stringify(["https://other.example", mint + "/"])
  );
  localStorage.setItem(
    key,
    JSON.stringify({
      orderId: "order-1",
      productId: "coffee",
      sellerPubkey: seller,
      buyerPubkey: buyer,
      amountSats: 10,
      mintUrl: mint,
      encryptedToken: "sealed",
      createdAt: 1700000000000,
    })
  );
});
afterEach(() => {
  global.fetch = originalFetch;
  jest.useRealTimers();
});

it("checks only on request, sends just the identifiers to the original mint and never credits an unspent token", async () => {
  const before = JSON.stringify(localStorage);
  reply("UNSPENT", "UNSPENT");
  reply("SPENT", "SPENT");
  render(view());
  expect(signer.decrypt).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
  check();
  expect(await screen.findByText(/Token unspent/)).toBeInTheDocument();
  expect(screen.getByText(/Last check/)).toBeInTheDocument();
  expect(signer.decrypt).toHaveBeenCalledWith(buyer, "sealed");
  const [url, init] = request.mock.calls[0]!;
  expect(url).toBe(mint + "/v1/checkstate");
  expect(init).toMatchObject({
    method: "POST",
    redirect: "error",
    credentials: "omit",
    referrerPolicy: "no-referrer",
  });
  const pattern = expect.stringMatching(/^0[23][0-9a-f]{64}$/);
  expect(JSON.parse(init.body)).toEqual({ Ys: [pattern, pattern] });
  expect(document.body.innerHTML).not.toContain("test-secret");
  expect(document.body.innerHTML).not.toContain(token());
  check();
  expect(await screen.findByText(/Token spent/)).toBeInTheDocument();
  expect(request).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(localStorage)).toEqual(before);
  expect(signer.sign).not.toHaveBeenCalled();
});

it.each([
  ["PENDING", "PENDING", /processing this token/],
  ["SPENT", "UNSPENT", /single status/],
  ["PENDING", "SPENT", /single status/],
  ["unknown", "unknown", /single status/],
] as const)(
  "handles %s and %s without resolving the order",
  async (a, b, message) => {
    signer.decrypt.mockResolvedValue(token(mint, "00" + "c".repeat(14)));
    reply(a, b);
    render(view());
    check();
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(localStorage.getItem(key)).toBeTruthy();
  }
);

it("rejects incomplete and unrelated replies", async () => {
  reply("SPENT");
  request.mockResolvedValueOnce({
    ok: true,
    json: async () => ({
      states: [
        { Y: "wrong", state: "SPENT" },
        { Y: "wrong", state: "SPENT" },
      ],
    }),
  });
  render(view());
  check();
  await screen.findByText(/single status/);
  check();
  await screen.findByText(/single status/);
  expect(request).toHaveBeenCalledTimes(2);
  expect(localStorage.getItem(key)).toBeTruthy();
});

it("does not contact an unknown mint or one that differs from the encrypted token", async () => {
  localStorage.setItem(
    STORAGE_KEYS.MINTS,
    JSON.stringify(["https://mint.example/other"])
  );
  render(view());
  check();
  await screen.findByText(/known HTTPS mint/);
  expect(signer.decrypt).not.toHaveBeenCalled();
  localStorage.setItem(STORAGE_KEYS.MINTS, JSON.stringify([mint]));
  signer.decrypt.mockResolvedValue(token("https://mint.example/other"));
  check();
  await screen.findByText(/known HTTPS mint/);
  expect(signer.decrypt).toHaveBeenCalledTimes(1);
  expect(request).not.toHaveBeenCalled();
});

it("leaves the record intact when the mint is offline or refuses the check", async () => {
  request.mockRejectedValueOnce(new Error("offline"));
  request.mockResolvedValueOnce({ ok: false });
  render(view());
  for (let i = 0; i < 2; i++) {
    check();
    await screen.findByText(/Check unavailable/);
  }
  expect(request).toHaveBeenCalledTimes(2);
  expect(localStorage.getItem(key)).toBeTruthy();
});

it("rejects a different signer and keeps decryption errors private", async () => {
  signer.getPubKey.mockResolvedValueOnce(seller);
  signer.decrypt.mockRejectedValueOnce(new Error("sensitive details"));
  render(view());
  check();
  await screen.findByText(/Check your signer/);
  expect(signer.decrypt).not.toHaveBeenCalled();
  check();
  await screen.findByText(/Check your signer/);
  expect(document.body.innerHTML).not.toContain("sensitive details");
  expect(request).not.toHaveBeenCalled();
});

it("stops after a delayed signer prompt if the buyer switches accounts", async () => {
  const pending = Promise.withResolvers<string>();
  signer.decrypt.mockReturnValueOnce(pending.promise);
  const { rerender } = render(view());
  check();
  await waitFor(() => expect(signer.decrypt).toHaveBeenCalled());
  rerender(view(seller));
  await act(async () => pending.resolve(token()));
  expect(request).not.toHaveBeenCalled();
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
});

it("aborts an in-flight check if another tab removes the record", async () => {
  request.mockImplementationOnce(
    (_url, { signal }) =>
      new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject(new Error("cancelled")))
      )
  );
  render(view());
  check();
  await waitFor(() => expect(request).toHaveBeenCalled());
  localStorage.removeItem(key);
  fireEvent(window, new StorageEvent("storage", { key }));
  expect(request.mock.calls[0]![1].signal.aborted).toBe(true);
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
});

it("allows another check after a timeout without a background retry", async () => {
  jest.useFakeTimers();
  request.mockReturnValueOnce(new Promise(() => {}));
  render(view());
  check();
  await act(async () => {
    await jest.advanceTimersByTimeAsync(30000);
  });
  expect(request.mock.calls[0]![1].signal.aborted).toBe(true);
  expect(screen.getByText(/Check unavailable/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Check again" })).toBeEnabled();
  expect(request).toHaveBeenCalledTimes(1);
  expect(localStorage.getItem(key)).toBeTruthy();
});
