import { Proof } from "@cashu/cashu-ts";
import {
  recoverProofsToBuyerWallet,
  withDeadline,
  isTimeoutError,
  filterUnspentProofs,
  createCheckoutProofTracker,
} from "../wallet-recovery";

jest.mock("@/utils/nostr/nostr-helper-functions", () => ({
  publishProofEvent: jest.fn(),
}));

const helpers = jest.requireMock("@/utils/nostr/nostr-helper-functions") as {
  publishProofEvent: jest.Mock;
};

const mkProof = (secret: string, amount = 10): Proof =>
  ({
    id: "00d0a1b24d1c1a53",
    amount,
    secret,
    C: "C",
  }) as unknown as Proof;

describe("recoverProofsToBuyerWallet", () => {
  beforeEach(() => {
    window.localStorage.clear();
    helpers.publishProofEvent.mockReset();
    helpers.publishProofEvent.mockResolvedValue(undefined);
  });

  it("appends proofs to localStorage tokens and writes a history entry", async () => {
    const proofs = [mkProof("s1", 4), mkProof("s2", 6)];
    await recoverProofsToBuyerWallet(
      {} as never,
      {} as never,
      "https://mint.example",
      proofs,
      10
    );

    const tokens = JSON.parse(window.localStorage.getItem("tokens") ?? "[]");
    expect(tokens).toHaveLength(2);
    expect(tokens.map((p: Proof) => p.secret)).toEqual(["s1", "s2"]);

    const history = JSON.parse(window.localStorage.getItem("history") ?? "[]");
    expect(history[0]).toMatchObject({ type: 3, amount: 10 });
  });

  it("preserves existing wallet contents", async () => {
    window.localStorage.setItem(
      "tokens",
      JSON.stringify([mkProof("existing", 1)])
    );
    window.localStorage.setItem(
      "history",
      JSON.stringify([{ type: 3, amount: 1, date: 1 }])
    );
    await recoverProofsToBuyerWallet(
      {} as never,
      {} as never,
      "https://mint.example",
      [mkProof("new", 2)],
      2
    );
    const tokens = JSON.parse(window.localStorage.getItem("tokens") ?? "[]");
    expect(tokens.map((p: Proof) => p.secret)).toEqual(["existing", "new"]);
  });

  it("does not throw when proof event publish fails", async () => {
    helpers.publishProofEvent.mockRejectedValueOnce(new Error("relay down"));
    await expect(
      recoverProofsToBuyerWallet(
        {} as never,
        {} as never,
        "https://mint.example",
        [mkProof("s1", 5)],
        5
      )
    ).resolves.toBeUndefined();
    const tokens = JSON.parse(window.localStorage.getItem("tokens") ?? "[]");
    expect(tokens).toHaveLength(1);
  });

  it("no-ops on empty proof array", async () => {
    await recoverProofsToBuyerWallet(
      {} as never,
      {} as never,
      "https://mint.example",
      [],
      0
    );
    expect(window.localStorage.getItem("tokens")).toBeNull();
    expect(helpers.publishProofEvent).not.toHaveBeenCalled();
  });

  it("is idempotent when called twice with the same proofs", async () => {
    const proofs = [mkProof("dup-1", 4), mkProof("dup-2", 6)];

    await recoverProofsToBuyerWallet(
      {} as never,
      {} as never,
      "https://mint.example",
      proofs,
      10
    );
    await recoverProofsToBuyerWallet(
      {} as never,
      {} as never,
      "https://mint.example",
      proofs,
      10
    );

    const tokens = JSON.parse(window.localStorage.getItem("tokens") ?? "[]");
    expect(tokens.map((p: Proof) => p.secret)).toEqual(["dup-1", "dup-2"]);

    const history = JSON.parse(window.localStorage.getItem("history") ?? "[]");
    expect(history).toHaveLength(1);
    expect(helpers.publishProofEvent).toHaveBeenCalledTimes(1);
  });

  it("deduplicates partial overlaps and duplicate input proofs", async () => {
    window.localStorage.setItem(
      "tokens",
      JSON.stringify([mkProof("existing", 4)])
    );

    await recoverProofsToBuyerWallet(
      {} as never,
      {} as never,
      "https://mint.example",
      [mkProof("existing", 4), mkProof("fresh", 6), mkProof("fresh", 6)],
      10
    );

    const tokens = JSON.parse(window.localStorage.getItem("tokens") ?? "[]");
    expect(tokens.map((p: Proof) => p.secret)).toEqual(["existing", "fresh"]);

    const history = JSON.parse(window.localStorage.getItem("history") ?? "[]");
    expect(history[0]).toMatchObject({ type: 3, amount: 6 });
    expect(helpers.publishProofEvent).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      "https://mint.example",
      [expect.objectContaining({ secret: "fresh" })],
      "in",
      "6"
    );
  });
});

describe("withDeadline", () => {
  it("resolves when work finishes before the deadline", async () => {
    await expect(
      withDeadline(() => Promise.resolve("ok"), 100, "test")
    ).resolves.toBe("ok");
  });

  it("rejects with a tagged TimeoutError when work hangs past the deadline", async () => {
    const hang = new Promise<never>(() => {});
    let caught: unknown;
    try {
      await withDeadline(() => hang, 25, "hangwork");
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(Error);
    expect(isTimeoutError(caught)).toBe(true);
    expect((caught as Error).message).toContain("hangwork");
  });

  it("propagates non-timeout rejections unchanged", async () => {
    const boom = new Error("boom");
    await expect(
      withDeadline(() => Promise.reject(boom), 100, "test")
    ).rejects.toBe(boom);
  });

  it("aborts the AbortSignal passed to work when the deadline expires", async () => {
    let observedSignal: AbortSignal | undefined;
    await expect(
      withDeadline(
        (signal) => {
          observedSignal = signal;
          expect(signal.aborted).toBe(false);
          return new Promise<never>(() => {});
        },
        20,
        "abortable"
      )
    ).rejects.toThrow(/timed out/);
    expect(observedSignal?.aborted).toBe(true);
  });
});

describe("filterUnspentProofs", () => {
  it("keeps only proofs confirmed UNSPENT by checkProofsStates", async () => {
    const p1 = mkProof("s1", 10);
    const p2 = mkProof("s2", 20);
    const p3 = mkProof("s3", 30);
    const wallet = {
      checkProofsStates: jest
        .fn()
        .mockResolvedValue([
          { state: "SPENT" },
          { state: "UNSPENT" },
          { state: "PENDING" },
        ]),
    } as any;

    const result = await filterUnspentProofs(wallet, [p1, p2, p3, p2]);
    expect(wallet.checkProofsStates).toHaveBeenCalledWith([p1, p2, p3]);
    expect(result).toEqual([p2]);
  });

  it("respects fallbackOnCheckFailure when checkProofsStates throws", async () => {
    const p1 = mkProof("s1", 10);
    const wallet = {
      checkProofsStates: jest.fn().mockRejectedValue(new Error("mint down")),
    } as any;

    await expect(filterUnspentProofs(wallet, [p1], false)).resolves.toEqual([]);
    await expect(filterUnspentProofs(wallet, [p1], true)).resolves.toEqual([
      p1,
    ]);
  });
});

describe("createCheckoutProofTracker", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("tracks keep and unsent send proofs across swaps and clears on completion", () => {
    const orig = [mkProof("orig", 100)];
    const keep1 = [mkProof("keep1", 40)];
    const send1 = [mkProof("send1", 60)];
    const keep2 = [mkProof("keep2", 10)];
    const send2 = [mkProof("send2", 30)];

    const tracker = createCheckoutProofTracker(orig, "test_checkpoint");
    expect(tracker.getCandidateRecoverableProofs()).toEqual(orig);

    tracker.recordSellerSwap(keep1, send1);
    expect(tracker.getCandidateRecoverableProofs()).toEqual([
      ...keep1,
      ...send1,
    ]);
    expect(window.localStorage.getItem("test_checkpoint")).not.toBeNull();

    tracker.markSellerHandedOff();
    expect(tracker.getSellersPaidCount()).toBe(1);
    expect(tracker.getCandidateRecoverableProofs()).toEqual(keep1);

    tracker.recordDonationSwap(keep2, send2);
    expect(tracker.getCandidateRecoverableProofs()).toEqual([
      ...keep2,
      ...send2,
    ]);

    tracker.markDonationHandedOff();
    expect(tracker.getCandidateRecoverableProofs()).toEqual(keep2);

    tracker.clear();
    expect(window.localStorage.getItem("test_checkpoint")).toBeNull();
  });
});
