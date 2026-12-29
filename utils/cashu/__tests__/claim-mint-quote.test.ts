/** @jest-environment jsdom */
import type { Proof, Wallet as CashuWallet } from "@cashu/cashu-ts";
import { claimMintQuote } from "@/utils/cashu/claim-mint-quote";
import {
  getPendingMintQuotes,
  recordPendingMintQuote,
} from "@/utils/cashu/pending-mint-operations";
import {
  deriveWalletSeed,
  getSeedId,
  StoredCounterSource,
} from "@/utils/cashu/wallet-seed";

const KEY = "11".repeat(32);
const OTHER_KEY = "22".repeat(32);
const QUOTE = "quote-1";
const RETRY = { maxAttempts: 2, baseDelayMs: 1, perAttemptTimeoutMs: 50 };

/**
 * A mint that signs each counter once and each quote once, like a real one.
 * `loseReply` drops the answer after signing.
 */
function createMint() {
  const signed = new Set<number>();
  const mint = {
    signed,
    spent: new Set<number>(),
    state: "PAID",
    loseReply: false,
    supportsRestore: true,
    activeKeyset: "ks1",
    wallet: (key: string) => {
      const counters = new StoredCounterSource(
        getSeedId(deriveWalletSeed(key))
      );
      const proof = (counter: number) =>
        ({ id: "ks1", amount: 1, secret: `s${counter}`, C: "02" }) as never;
      const restore = jest.fn(async (start: number, count: number) => {
        const found = [...signed].filter(
          (c) => c >= start && c < start + count
        );
        return {
          proofs: found.map(proof),
          lastCounterWithSignature: found.at(-1),
        };
      });
      const wallet = {
        counters,
        restore,
        batchRestore: jest.fn(async (_gap, _size, start: number) =>
          restore(start, 300)
        ),
        getKeyset: (id: string) => ({ isActive: id === mint.activeKeyset }),
        getMintInfo: () => ({
          isSupported: () => ({ supported: mint.supportsRestore }),
        }),
        checkMintQuoteBolt11: jest.fn(async () => ({ state: mint.state })),
        checkProofsStates: jest.fn(async (proofs: Proof[]) =>
          proofs.map((p) => ({
            state: mint.spent.has(Number(p.secret.slice(1)))
              ? "SPENT"
              : "UNSPENT",
          }))
        ),
        mintProofsBolt11: jest.fn(async () => [proof(999)]),
        prepareMint: jest.fn(
          async (_method, amount: number, _quote, config, type) => {
            let start = type.counter;
            if (start === 0) {
              ({ start } = await counters.reserve(mint.activeKeyset, amount));
              config.onCountersReserved({
                keysetId: mint.activeKeyset,
                start,
                count: amount,
              });
            }
            return Array.from({ length: amount }, (_, i) => start + i);
          }
        ),
        completeMint: jest.fn(async (outputs: number[]) => {
          if (mint.state === "ISSUED") throw new Error("Quote already issued");
          if (outputs.some((c) => signed.has(c)))
            throw new Error("outputs have already been signed before.");
          outputs.forEach((c) => signed.add(c));
          mint.state = "ISSUED";
          if (mint.loseReply) throw new TypeError("Failed to fetch");
          return outputs.map(proof);
        }),
      };
      return wallet as typeof wallet & CashuWallet;
    },
  };
  return mint;
}

const secrets = (proofs: Proof[]) => proofs.map((p) => p.secret);
const claim = (wallet: CashuWallet, key: string | undefined = KEY) =>
  claimMintQuote(wallet, QUOTE, 3, key, RETRY);

describe("claimMintQuote", () => {
  beforeEach(() => {
    localStorage.clear();
    recordPendingMintQuote({
      quoteId: QUOTE,
      mintUrl: "https://mint.example",
      amount: 3,
      invoice: "lnbc",
    });
  });

  it("saves the counters before the request is sent", async () => {
    const wallet = createMint().wallet(KEY);
    wallet.completeMint.mockImplementationOnce(async () => {
      expect(getPendingMintQuotes()[0]!.outputs).toMatchObject({
        keysetId: "ks1",
        start: 1,
        count: 3,
      });
      return [];
    });
    await claim(wallet);
    expect(wallet.completeMint).toHaveBeenCalledTimes(1);
  });

  it("restores the proofs when the mint's reply is lost and retried", async () => {
    const mint = createMint();
    mint.loseReply = true;
    const wallet = mint.wallet(KEY);
    expect(secrets(await claim(wallet))).toEqual(["s1", "s2", "s3"]);
    expect(wallet.prepareMint).toHaveBeenCalledTimes(1);
  });

  it("restores the proofs after a reload when the reply never arrived", async () => {
    const mint = createMint();
    mint.loseReply = true;
    await expect(
      claimMintQuote(mint.wallet(KEY), QUOTE, 3, KEY, { maxAttempts: 1 })
    ).rejects.toThrow("Failed to fetch");
    expect(secrets(await claim(mint.wallet(KEY)))).toEqual(["s1", "s2", "s3"]);
  });

  it("restores older outputs when the mint changed its keyset", async () => {
    const mint = createMint();
    mint.loseReply = true;
    await expect(
      claimMintQuote(mint.wallet(KEY), QUOTE, 3, KEY, { maxAttempts: 1 })
    ).rejects.toThrow();
    mint.activeKeyset = "ks2";
    await new StoredCounterSource(
      getSeedId(deriveWalletSeed(KEY))
    ).advanceToAtLeast("ks2", 50);
    const saved = getPendingMintQuotes()[0]!.outputs;
    const offline = mint.wallet(KEY);
    offline.restore.mockRejectedValue(new Error("bad gateway"));
    await expect(claim(offline)).rejects.toThrow();
    expect(getPendingMintQuotes()[0]!.outputs).toEqual(saved);
    expect(secrets(await claim(mint.wallet(KEY)))).toEqual(["s1", "s2", "s3"]);
  });

  it("does not bring back proofs that were spent", async () => {
    const mint = createMint();
    mint.loseReply = true;
    [1, 2, 3].forEach((c) => mint.spent.add(c));
    await expect(claim(mint.wallet(KEY))).rejects.toThrow(/already issued/);
  });

  it("moves past counters that another device already used", async () => {
    const mint = createMint();
    for (let c = 1; c <= 20; c++) mint.signed.add(c);
    expect(secrets(await claim(mint.wallet(KEY)))).toEqual([
      "s21",
      "s22",
      "s23",
    ]);
  });

  it("leaves outputs made by another account alone once they are issued", async () => {
    const mint = createMint();
    mint.loseReply = true;
    await expect(
      claimMintQuote(mint.wallet(KEY), QUOTE, 3, KEY, { maxAttempts: 1 })
    ).rejects.toThrow();
    const saved = getPendingMintQuotes()[0]!.outputs;
    await expect(claim(mint.wallet(OTHER_KEY), OTHER_KEY)).rejects.toThrow(
      "another Cashu wallet key"
    );
    expect(getPendingMintQuotes()[0]!.outputs).toEqual(saved);
    expect(secrets(await claim(mint.wallet(KEY)))).toEqual(["s1", "s2", "s3"]);
  });

  it("reports the mint's error when it can't restore", async () => {
    const mint = createMint();
    mint.loseReply = true;
    mint.supportsRestore = false;
    const wallet = mint.wallet(KEY);
    await expect(claim(wallet)).rejects.toThrow(/already issued/);
    expect(wallet.restore).not.toHaveBeenCalled();
  });

  it("uses random secrets without a wallet key, as before", async () => {
    const wallet = createMint().wallet(KEY);
    expect(
      secrets(await claimMintQuote(wallet, QUOTE, 3, undefined, RETRY))
    ).toEqual(["s999"]);
    expect(wallet.prepareMint).not.toHaveBeenCalled();
  });

  it("waits for the wallet key when outputs were saved before", async () => {
    const mint = createMint();
    mint.loseReply = true;
    await expect(
      claimMintQuote(mint.wallet(KEY), QUOTE, 3, KEY, { maxAttempts: 1 })
    ).rejects.toThrow();
    await expect(
      claimMintQuote(mint.wallet(KEY), QUOTE, 3, undefined, RETRY)
    ).rejects.toThrow("not available yet");
  });
});
