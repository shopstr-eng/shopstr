/** @jest-environment jsdom */
import {
  createBlindSignature,
  deriveKeysetId,
  getPubKeyFromPrivKey,
  pointFromHex,
  type Proof,
} from "@cashu/cashu-ts";
import { bytesToHex } from "@noble/hashes/utils.js";
import {
  claimPendingMintQuote,
  getPendingMintQuotes,
  recordPendingMintQuote,
  recoverPendingMintQuotes,
  updatePendingMintQuote,
} from "@/utils/cashu/pending-mint-operations";
import { sumProofAmounts } from "@/utils/cashu/proof-amount";
import {
  createCashuWallet,
  deriveWalletSeed,
  getSeedId,
  StoredCounterSource,
} from "@/utils/cashu/wallet-seed";

// These tests run the real cashu-ts wallet against a mint that really signs.

const MINT = "https://mint.example";
const KEY = "11".repeat(32);
const OTHER_KEY = "22".repeat(32);
const QUOTE = "quote-1";
const AMOUNT = 13; // 1 + 4 + 8
const RETRY = { maxAttempts: 2, baseDelayMs: 1, perAttemptTimeoutMs: 2000 };

type Output = { amount: number; id: string; B_: string };
type Reply = { status?: number; body: unknown };

const LOST = "lost" as const;
const rejected = (code: number, detail: string): Reply => ({
  status: 400,
  body: { code, detail },
});

function createKeyset(seed: number) {
  const privateKeys: Record<string, Uint8Array> = {};
  const keys: Record<string, string> = {};
  for (let i = 0; i < 6; i++) {
    const key = new Uint8Array(32).fill(seed);
    key[31] = i + 1;
    privateKeys[2 ** i] = key;
    keys[2 ** i] = bytesToHex(getPubKeyFromPrivKey(key));
  }
  return { id: deriveKeysetId(keys), keys, privateKeys, active: true };
}

class FakeMint {
  keysets = [createKeyset(1)];
  quotes: Record<string, "UNPAID" | "PAID" | "PENDING" | "ISSUED"> = {
    [QUOTE]: "PAID",
  };
  signed = new Map<string, unknown>();
  nut09 = true;
  mintRequests: string[][] = [];
  restoreRequests = 0;
  /** Runs before a mint request is handled. A reply here replaces it. */
  beforeMint?: (attempt: number) => Reply | void;
  /** Drops the reply of this many mint requests after signing. */
  loseReplies = 0;
  down = false;
  /** The connection drops as soon as the next mint request was signed. */
  dropAfterSigning = false;
  /** These paths get no reply. */
  lostPaths: string[] = [];
  proofState = "UNSPENT";

  rotate() {
    this.keysets.forEach((keyset) => (keyset.active = false));
    this.keysets.push(createKeyset(this.keysets.length + 1));
  }

  sign({ id, amount, B_ }: Output) {
    const keyset = this.keysets.find((k) => k.id === id)!;
    const { C_ } = createBlindSignature(
      pointFromHex(B_),
      keyset.privateKeys[String(amount)]!,
      id
    );
    const signature = { id, amount, C_: C_.toHex(true) };
    this.signed.set(B_, signature);
    return signature;
  }

  mint({ quote, outputs }: { quote: string; outputs: Output[] }) {
    this.mintRequests.push(outputs.map((output) => output.B_));
    const early = this.beforeMint?.(this.mintRequests.length);
    if (early) return early;
    if (this.quotes[quote] === "ISSUED")
      return rejected(20002, "quote already issued");
    if (this.quotes[quote] !== "PAID") return rejected(20001, "not paid");
    if (!this.keysets.find((k) => k.id === outputs[0]!.id)?.active)
      return rejected(12002, "keyset is inactive");
    if (outputs.some((output) => this.signed.has(output.B_)))
      return rejected(10002, "outputs have already been signed before.");
    const signatures = outputs.map((output) => this.sign(output));
    this.quotes[quote] = "ISSUED";
    if (this.dropAfterSigning) {
      this.dropAfterSigning = false;
      this.down = true;
      return LOST;
    }
    if (this.loseReplies > 0) {
      this.loseReplies--;
      return LOST;
    }
    return { body: { signatures } };
  }

  handle(path: string, body: any): Reply | typeof LOST {
    const show = (k: (typeof this.keysets)[number]) => ({
      id: k.id,
      unit: "sat",
      active: k.active,
      input_fee_ppk: 0,
      keys: k.keys,
    });
    if (this.lostPaths.includes(path)) return LOST;
    if (path === "/v1/info")
      return {
        body: {
          name: "fake",
          pubkey: "02",
          version: "fake/1",
          contact: [],
          nuts: {
            4: {
              methods: [{ method: "bolt11", unit: "sat" }],
              disabled: false,
            },
            5: {
              methods: [{ method: "bolt11", unit: "sat" }],
              disabled: false,
            },
            7: { supported: true },
            9: { supported: this.nut09 },
          },
        },
      };
    if (path === "/v1/keysets")
      return {
        body: { keysets: this.keysets.map(show).map(({ keys: _, ...k }) => k) },
      };
    // Like real mints, only active keysets are listed with their keys.
    if (path === "/v1/keys")
      return {
        body: { keysets: this.keysets.filter((k) => k.active).map(show) },
      };
    if (path.startsWith("/v1/keys/"))
      return {
        body: {
          keysets: this.keysets.filter((k) => path.endsWith(k.id)).map(show),
        },
      };
    if (path.startsWith("/v1/mint/quote/bolt11/")) {
      const quote = path.split("/").at(-1)!;
      return {
        body: {
          quote,
          request: "lnbc",
          amount: AMOUNT,
          unit: "sat",
          state: this.quotes[quote],
          expiry: null,
        },
      };
    }
    if (path === "/v1/mint/bolt11") return this.mint(body);
    if (path === "/v1/restore") {
      this.restoreRequests++;
      if (!this.nut09) return rejected(0, "not supported");
      const outputs = body.outputs.filter((o: Output) => this.signed.has(o.B_));
      return {
        body: {
          outputs,
          signatures: outputs.map((o: Output) => this.signed.get(o.B_)),
        },
      };
    }
    if (path === "/v1/checkstate")
      return {
        body: {
          states: body.Ys.map((Y: string) => ({
            Y,
            state: this.proofState,
            witness: null,
          })),
        },
      };
    throw new Error(`unexpected request ${path}`);
  }

  fetch = async (input: unknown, init?: { body?: string }) => {
    const reply = this.down
      ? LOST
      : this.handle(
          new URL(String(input)).pathname,
          init?.body ? JSON.parse(init.body) : undefined
        );
    if (reply === LOST) throw new TypeError("Failed to fetch");
    const { status = 200, body } = reply;
    const text = JSON.stringify(body);
    return {
      ok: status < 400,
      status,
      headers: new Headers({ "content-type": "application/json" }),
      text: async () => text,
      json: async () => JSON.parse(text),
    };
  };
}

let mint: FakeMint;
let received: Proof[];
const realFetch = global.fetch;

const record = () =>
  getPendingMintQuotes().find((quote) => quote.quoteId === QUOTE);
const addProofs = async (proofs: Proof[]) => {
  received.push(...proofs);
};

/** What the mint button does once the invoice is paid. */
async function claim(key: string | undefined = KEY) {
  const wallet = createCashuWallet(MINT, key);
  await wallet.loadMint();
  await claimPendingMintQuote({
    wallet,
    quoteId: QUOTE,
    amount: AMOUNT,
    cashuPrivkey: key,
    retry: RETRY,
    persist: addProofs,
  });
}

/** What happens when the page is opened again. */
const reload = (key: string | undefined = KEY) =>
  recoverPendingMintQuotes({
    buildWallet: async (mintUrl) => {
      const wallet = createCashuWallet(mintUrl, key);
      await wallet.loadMint();
      return wallet;
    },
    cashuPrivkey: key,
    onProofsClaimed: async (_quote, proofs) => addProofs(proofs),
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
  });

/** The mint signs, the connection drops and the page is closed. */
async function loseTheReply(key: string | undefined = KEY) {
  mint.dropAfterSigning = true;
  await expect(claim(key)).rejects.toThrow();
  expect(mint.quotes[QUOTE]).toBe("ISSUED");
  expect(received).toEqual([]);
  mint.down = false;
}
/** The connection drops before the mint sees the request. */
async function loseTheRequest() {
  mint.beforeMint = () => {
    mint.down = true;
    return rejected(0, "never seen");
  };
  await expect(claim()).rejects.toThrow();
  mint.beforeMint = undefined;
  mint.down = false;
  expect(mint.quotes[QUOTE]).toBe("PAID");
}

function expectAllSats() {
  expect(sumProofAmounts(received)).toBe(AMOUNT);
  expect(new Set(received.map((proof) => proof.secret)).size).toBe(
    received.length
  );
  expect(record()).toBeUndefined();
}

describe("claiming a paid mint quote", () => {
  beforeEach(() => {
    localStorage.clear();
    mint = new FakeMint();
    received = [];
    // Only the waits between tries get shorter, not the timeouts.
    const realSetTimeout = global.setTimeout;
    jest
      .spyOn(global, "setTimeout")
      .mockImplementation(((fn: () => void, ms = 0) =>
        realSetTimeout(fn, ms < 5000 ? ms / 100 : ms)) as never);
    global.fetch = mint.fetch as unknown as typeof fetch;
    recordPendingMintQuote({
      quoteId: QUOTE,
      mintUrl: MINT,
      amount: AMOUNT,
      invoice: "lnbc",
    });
  });
  afterEach(() => {
    global.fetch = realFetch;
    jest.restoreAllMocks();
  });

  it("claims the sats", async () => {
    await claim();
    expectAllSats();
    expect(mint.restoreRequests).toBe(0);
  });

  it("saves the outputs and marks the quote paid before asking the mint", async () => {
    let seen: ReturnType<typeof record>;
    mint.beforeMint = () => void (seen = record());
    await claim();
    expect(seen).toMatchObject({
      status: "paid_unclaimed",
      outputs: [{ keysetId: mint.keysets[0]!.id, start: 1, count: 3 }],
    });
  });

  it("asks for the same proofs when it retries", async () => {
    mint.beforeMint = (attempt) =>
      attempt === 1 ? { status: 503, body: {} } : undefined;
    await claim();
    expect(mint.mintRequests).toHaveLength(2);
    expect(mint.mintRequests[1]).toEqual(mint.mintRequests[0]);
    expectAllSats();
  });

  it("restores the sats in the same session when the reply is lost", async () => {
    mint.loseReplies = 1;
    await claim();
    expectAllSats();
  });

  it("restores the sats after a reload when the reply is lost", async () => {
    await loseTheReply();
    expect(await reload()).toMatchObject({ recovered: 1, abandoned: 0 });
    expectAllSats();
  });

  it("restores sats that recovery itself claimed but never received", async () => {
    // Paid after the tab was closed, so the record still says awaiting_payment.
    expect(record()!.status).toBe("awaiting_payment");
    mint.dropAfterSigning = true;
    expect(await reload()).toMatchObject({ failed: 1, abandoned: 0 });
    expect(received).toEqual([]);
    mint.down = false;
    expect(await reload()).toMatchObject({ recovered: 1 });
    expectAllSats();
  });

  it("restores the sats even weeks later", async () => {
    await loseTheReply();
    updatePendingMintQuote(QUOTE, {
      createdAt: Date.now() - 30 * 24 * 60 * 60 * 1000,
    });
    expect(await reload()).toMatchObject({ recovered: 1, abandoned: 0 });
    expectAllSats();
  });

  it("keeps the quote when the restore fails", async () => {
    await loseTheReply();
    mint.lostPaths = ["/v1/restore"];
    expect(await reload()).toMatchObject({ failed: 1, abandoned: 0 });
    mint.lostPaths = [];
    expect(await reload()).toMatchObject({ recovered: 1 });
    expectAllSats();
  });

  describe("when the mint changed its keyset", () => {
    it("claims a quote that is still paid with the new keyset", async () => {
      await loseTheRequest();
      mint.rotate();
      expect(await reload()).toMatchObject({ recovered: 1 });
      expectAllSats();
      expect(received[0]!.id).toBe(mint.keysets[1]!.id);
    });

    it("restores proofs that were signed with the old keyset", async () => {
      await loseTheReply();
      mint.rotate();
      expect(await reload()).toMatchObject({ recovered: 1 });
      expectAllSats();
      expect(received[0]!.id).toBe(mint.keysets[0]!.id);
    });

    it("keeps the old outputs when it has to make new ones", async () => {
      await loseTheRequest();
      mint.rotate();
      await loseTheReply();
      expect(record()!.outputs).toHaveLength(2);
      await reload();
      expectAllSats();
    });
  });

  describe("when another device already used the counters", () => {
    const useCounters = async (from: number, amounts: number[]) => {
      const wallet = createCashuWallet(MINT, KEY);
      await wallet.loadMint();
      const { payload } = await wallet.prepareMint(
        "bolt11",
        amounts.reduce((a, b) => a + b, 0),
        { quote: "other" },
        {},
        { type: "deterministic", counter: from, denominations: amounts }
      );
      payload.outputs.forEach((o) =>
        mint.sign({ ...o, amount: Number(o.amount) } as unknown as Output)
      );
      localStorage.removeItem(
        `shopstr.cashuCounters.${getSeedId(deriveWalletSeed(KEY))}`
      );
    };

    it("moves past them and claims", async () => {
      await useCounters(1, Array(30).fill(1));
      await claim();
      expectAllSats();
    });

    it("moves past a long run with gaps", async () => {
      await useCounters(1, Array(120).fill(1));
      await useCounters(260, Array(20).fill(1));
      await claim();
      expectAllSats();
      const { start } = await new StoredCounterSource(
        getSeedId(deriveWalletSeed(KEY))
      ).reserve(mint.keysets[0]!.id, 0);
      expect(start).toBeGreaterThanOrEqual(283);
    });

    it("claims on a mint that can't restore", async () => {
      await useCounters(1, Array(30).fill(1));
      mint.nut09 = false;
      await claim();
      expectAllSats();
    });

    it("never takes their proofs when the restore fails halfway", async () => {
      // Same amount as the quote, so only the order tells them apart.
      await useCounters(1, [1, 4, 8]);
      await loseTheReply();
      const { outputs } = record()!;
      expect(outputs!.map(({ start }) => start)).toEqual([1, 4]);
      const handle = jest.spyOn(mint, "handle");
      let restores = 0;
      handle.mockImplementation((path, body) =>
        path === "/v1/restore" && ++restores <= 3
          ? "lost"
          : FakeMint.prototype.handle.call(mint, path, body)
      );
      expect(await reload()).toMatchObject({ failed: 1 });
      expect(received).toEqual([]);
      handle.mockRestore();
      await reload();
      expectAllSats();
      const wallet = createCashuWallet(MINT, KEY);
      await wallet.loadMint();
      const { proofs } = await wallet.restore(4, 3);
      expect(received.map((p) => p.secret).sort()).toEqual(
        proofs.map((p) => p.secret).sort()
      );
    });

    it("does not mix up their proofs with the lost ones", async () => {
      await useCounters(1, [1, 1, 1]);
      await loseTheReply();
      await reload();
      expectAllSats();
    });
  });

  describe("when the mint is still signing an earlier request", () => {
    const pending = rejected(20005, "Mint quote already pending");

    it("keeps the same outputs and claims once it is done", async () => {
      mint.beforeMint = (attempt) => (attempt <= 2 ? pending : undefined);
      await claim();
      expect(new Set(mint.mintRequests.map(String)).size).toBe(1);
      expect(mint.restoreRequests).toBeGreaterThan(0);
      expectAllSats();
    });

    it("waits when the mint shows the quote itself as pending", async () => {
      mint.beforeMint = (attempt) => {
        mint.quotes[QUOTE] = attempt <= 2 ? "PENDING" : "PAID";
        return attempt <= 2 ? pending : undefined;
      };
      await claim();
      expect(new Set(mint.mintRequests.map(String)).size).toBe(1);
      expectAllSats();
    });

    it("restores when the earlier request goes through", async () => {
      mint.beforeMint = (attempt) => {
        if (attempt > 1) return;
        // Signed right after this request was turned away.
        setTimeout(() => {
          const outputs = mint.mintRequests[0]!;
          const amounts = [1, 4, 8];
          outputs.forEach((B_, i) =>
            mint.sign({ B_, amount: amounts[i]!, id: mint.keysets[0]!.id })
          );
          mint.quotes[QUOTE] = "ISSUED";
        }, 0);
        return pending;
      };
      await claim();
      expectAllSats();
    });

    it("keeps the quote when it takes too long", async () => {
      mint.beforeMint = () => pending;
      await expect(claim()).rejects.toThrow("already pending");
      expect(record()).toMatchObject({ status: "paid_unclaimed" });
      expect(record()!.outputs).toHaveLength(1);
      mint.beforeMint = undefined;
      await reload();
      expectAllSats();
    });
  });

  it("gives up only when the restored proofs are spent", async () => {
    await loseTheReply();
    mint.proofState = "SPENT";
    expect(await reload()).toMatchObject({ abandoned: 1 });
    expect(received).toEqual([]);
    expect(record()!.status).toBe("failed_terminal");
  });

  it("keeps the quote while the restored proofs are being spent", async () => {
    await loseTheReply();
    mint.proofState = "PENDING";
    expect(await reload()).toMatchObject({ failed: 1, abandoned: 0 });
    mint.proofState = "UNSPENT";
    expect(await reload()).toMatchObject({ recovered: 1 });
    expectAllSats();
  });

  it("keeps the quote while the mint can't be reached", async () => {
    await loseTheReply();
    mint.down = true;
    expect(await reload()).toMatchObject({ failed: 1, abandoned: 0 });
    mint.down = false;
    await reload();
    expectAllSats();
  });

  describe("wallet keys", () => {
    it("works as before without one", async () => {
      await claim("");
      expectAllSats();
    });

    it("reports a lost reply without one, as before", async () => {
      mint.loseReplies = 1;
      await expect(claim("")).rejects.toThrow("already issued");
    });

    it("keeps the outputs until the key is back", async () => {
      await loseTheReply();
      expect(await reload("")).toMatchObject({ failed: 1, abandoned: 0 });
      expect(await reload(OTHER_KEY)).toMatchObject({ failed: 1 });
      expect(received).toEqual([]);
      expect(await reload(KEY)).toMatchObject({ recovered: 1 });
      expectAllSats();
    });

    it("lets another account claim a quote that is still paid", async () => {
      await loseTheRequest();
      expect(await reload(OTHER_KEY)).toMatchObject({ recovered: 1 });
      expectAllSats();
    });
  });

  it("still claims when the browser can't save counters", async () => {
    const setItem = Storage.prototype.setItem;
    jest.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      key,
      value
    ) {
      if (key.includes("cashuCounters")) throw new Error("full");
      setItem.call(this, key, value);
    });
    jest.spyOn(console, "error").mockImplementation(() => {});
    await claim();
    expect(sumProofAmounts(received)).toBe(AMOUNT);
  });

  it("adds the sats once when the button and recovery claim together", async () => {
    updatePendingMintQuote(QUOTE, { status: "paid_unclaimed" });
    await Promise.all([claim(), reload()]);
    expect(mint.mintRequests).toHaveLength(1);
    expectAllSats();
  });
});
