import { OutputData, Proof } from "@cashu/cashu-ts";
import { safeSwap } from "../swap-retry-service";

const mkProof = (secret: string, amount = 10): Proof =>
  ({
    id: "00d0a1b24d1c1a53",
    amount,
    secret,
    C: "C",
  }) as unknown as Proof;

describe("safeSwap", () => {
  it("returns swapped on success", async () => {
    const wallet = {
      send: jest.fn().mockResolvedValue({
        keep: [mkProof("k1", 5)],
        send: [mkProof("s1", 10)],
      }),
      checkProofsStates: jest.fn(),
    } as any;
    const out = await safeSwap(wallet, 10, [mkProof("a"), mkProof("b")], {
      swapRetry: {
        maxAttempts: 1,
        perAttemptTimeoutMs: 1000,
        totalTimeoutMs: 2000,
      },
    });
    expect(out.status).toBe("swapped");
    expect(out.keep.map((p) => p.secret)).toEqual(["k1"]);
    expect(out.send.map((p) => p.secret)).toEqual(["s1"]);
    expect(wallet.checkProofsStates).not.toHaveBeenCalled();
  });

  it("returns unswapped on terminal client errors without contacting mint", async () => {
    const wallet = {
      send: jest.fn().mockRejectedValue(new Error("insufficient funds")),
      checkProofsStates: jest.fn(),
    } as any;
    const out = await safeSwap(wallet, 100, [mkProof("a")], {
      swapRetry: {
        maxAttempts: 1,
        perAttemptTimeoutMs: 500,
        totalTimeoutMs: 1000,
      },
    });
    expect(out.status).toBe("unswapped");
    expect(wallet.checkProofsStates).not.toHaveBeenCalled();
  });

  it("returns unswapped when mint confirms inputs all UNSPENT after ambiguous failure", async () => {
    const wallet = {
      send: jest.fn().mockRejectedValue(new Error("network blip")),
      checkProofsStates: jest
        .fn()
        .mockResolvedValue([{ state: "UNSPENT" }, { state: "UNSPENT" }]),
    } as any;
    const out = await safeSwap(wallet, 10, [mkProof("a"), mkProof("b")], {
      swapRetry: {
        maxAttempts: 1,
        perAttemptTimeoutMs: 500,
        totalTimeoutMs: 1000,
      },
      checkRetry: {
        maxAttempts: 1,
        perAttemptTimeoutMs: 500,
        totalTimeoutMs: 1000,
      },
    });
    expect(out.status).toBe("unswapped");
    expect(wallet.checkProofsStates).toHaveBeenCalledTimes(1);
  });

  it("returns unknown when inputs are SPENT but outputs were lost", async () => {
    const wallet = {
      send: jest.fn().mockRejectedValue(new Error("network blip")),
      checkProofsStates: jest
        .fn()
        .mockResolvedValue([{ state: "SPENT" }, { state: "SPENT" }]),
    } as any;
    const out = await safeSwap(wallet, 10, [mkProof("a"), mkProof("b")], {
      swapRetry: {
        maxAttempts: 1,
        perAttemptTimeoutMs: 500,
        totalTimeoutMs: 1000,
      },
      checkRetry: {
        maxAttempts: 1,
        perAttemptTimeoutMs: 500,
        totalTimeoutMs: 1000,
      },
    });
    expect(out.status).toBe("unknown");
    expect(out.errorMessage).toMatch(/SPENT/);
  });

  it("returns unknown when state check itself fails", async () => {
    const wallet = {
      send: jest.fn().mockRejectedValue(new Error("network blip")),
      checkProofsStates: jest
        .fn()
        .mockRejectedValue(new Error("network blip 2")),
    } as any;
    const out = await safeSwap(wallet, 10, [mkProof("a")], {
      swapRetry: {
        maxAttempts: 1,
        perAttemptTimeoutMs: 500,
        totalTimeoutMs: 1000,
      },
      checkRetry: {
        maxAttempts: 1,
        perAttemptTimeoutMs: 500,
        totalTimeoutMs: 1000,
      },
    });
    expect(out.status).toBe("unknown");
    expect(out.errorMessage).toMatch(/follow-up state check also failed/);
  });

  it("returns unknown when inputs are mixed (some SPENT, some UNSPENT)", async () => {
    const wallet = {
      send: jest.fn().mockRejectedValue(new Error("network blip")),
      checkProofsStates: jest
        .fn()
        .mockResolvedValue([{ state: "SPENT" }, { state: "UNSPENT" }]),
    } as any;
    const out = await safeSwap(wallet, 10, [mkProof("a"), mkProof("b")], {
      swapRetry: {
        maxAttempts: 1,
        perAttemptTimeoutMs: 500,
        totalTimeoutMs: 1000,
      },
      checkRetry: {
        maxAttempts: 1,
        perAttemptTimeoutMs: 500,
        totalTimeoutMs: 1000,
      },
    });
    expect(out.status).toBe("unknown");
  });

  it("forwards sendConfig and outputConfig positionally", async () => {
    const wallet = {
      send: jest.fn().mockResolvedValue({ keep: [], send: [] }),
      checkProofsStates: jest.fn(),
    } as any;
    const sendConfig = { includeFees: true };
    const outputConfig = { keysetId: "abc" };
    await safeSwap(wallet, 10, [mkProof("a")], {
      sendConfig: sendConfig as any,
      outputConfig: outputConfig as any,
      swapRetry: {
        maxAttempts: 1,
        perAttemptTimeoutMs: 500,
        totalTimeoutMs: 1000,
      },
    });
    expect(wallet.send).toHaveBeenCalledWith(
      10,
      [mkProof("a")],
      sendConfig,
      outputConfig
    );
  });

  it("returns unswapped immediately on empty inputs without contacting the mint", async () => {
    const wallet = {
      send: jest.fn(),
      prepareSwapToSend: jest.fn(),
      checkProofsStates: jest.fn(),
    } as any;
    const out = await safeSwap(wallet, 10, [], {
      swapRetry: { maxAttempts: 1 },
    });
    expect(out.status).toBe("unswapped");
    expect(out.selectedInputs).toEqual([]);
    expect(wallet.send).not.toHaveBeenCalled();
    expect(wallet.prepareSwapToSend).not.toHaveBeenCalled();
    expect(wallet.checkProofsStates).not.toHaveBeenCalled();
  });

  it.each([
    "Not enough funds available to send",
    "Not enough funds available for swap",
  ])(
    "treats '%s' as terminal unswapped without calling checkProofsStates",
    async (msg) => {
      const wallet = {
        prepareSwapToSend: jest.fn().mockRejectedValue(new Error(msg)),
        completeSwap: jest.fn(),
        checkProofsStates: jest
          .fn()
          .mockRejectedValue(new Error("mint offline")),
      } as any;
      const out = await safeSwap(wallet, 99999, [mkProof("a", 10)], {
        swapRetry: { maxAttempts: 1 },
        checkRetry: { maxAttempts: 1 },
      });
      expect(out.status).toBe("unswapped");
      expect(out.errorMessage).toBe(msg);
      expect(wallet.completeSwap).not.toHaveBeenCalled();
      expect(wallet.checkProofsStates).not.toHaveBeenCalled();
    }
  );

  it("uses prepareSwapToSend so only selected inputs and serialized outputs are quarantined on unknown failure", async () => {
    const bigProof = mkProof("big-1000", 1000);
    const smallProof = mkProof("small-10", 10);
    const serializedKeep = {
      blindedMessage: { amount: "5", B_: "02keep", id: "keyset-1" },
      blindingFactor: "1",
      secret: "ksec",
    };
    const serializedSend = {
      blindedMessage: { amount: "5", B_: "02send", id: "keyset-1" },
      blindingFactor: "2",
      secret: "ssec",
    };
    const serializeSpy = jest
      .spyOn(OutputData, "serialize")
      .mockImplementation((od: any) =>
        od.tag === "keep" ? (serializedKeep as any) : (serializedSend as any)
      );

    const wallet = {
      prepareSwapToSend: jest.fn().mockResolvedValue({
        amount: 5,
        fees: 0,
        keysetId: "keyset-1",
        inputs: [smallProof],
        keepOutputs: [{ tag: "keep" }],
        sendOutputs: [{ tag: "send" }],
        unselectedProofs: [bigProof],
      }),
      completeSwap: jest.fn().mockRejectedValue(new Error("gateway timeout")),
      checkProofsStates: jest.fn().mockRejectedValue(new Error("mint offline")),
    } as any;

    const out = await safeSwap(wallet, 5, [bigProof, smallProof], {
      swapRetry: {
        maxAttempts: 1,
        perAttemptTimeoutMs: 500,
        totalTimeoutMs: 1000,
      },
      checkRetry: {
        maxAttempts: 1,
        perAttemptTimeoutMs: 500,
        totalTimeoutMs: 1000,
      },
    });

    expect(out.status).toBe("unknown");
    expect(out.selectedInputs).toEqual([smallProof]);
    expect(wallet.checkProofsStates).toHaveBeenCalledWith([smallProof]);
    expect(out.pendingOutputs).toEqual({
      keysetId: "keyset-1",
      keepOutputs: [serializedKeep],
      sendOutputs: [serializedSend],
    });
    serializeSpy.mockRestore();
  });

  it("skips sendOffline fast path when keysetId or custom outputConfig is set", async () => {
    const proof = mkProof("p1", 10);
    const wallet = {
      defaultOutputType: jest.fn(() => ({ type: "random" })),
      sendOffline: jest.fn(),
      prepareSwapToSend: jest.fn().mockResolvedValue({
        amount: 10,
        fees: 0,
        keysetId: "custom-ks",
        inputs: [proof],
        keepOutputs: [],
        sendOutputs: [],
        unselectedProofs: [],
      }),
      completeSwap: jest.fn().mockResolvedValue({
        keep: [],
        send: [mkProof("out", 10)],
      }),
      checkProofsStates: jest.fn(),
    } as any;

    const out = await safeSwap(wallet, 10, [proof], {
      sendConfig: { keysetId: "custom-ks" },
      swapRetry: { maxAttempts: 1 },
    });

    expect(out.status).toBe("swapped");
    expect(wallet.sendOffline).not.toHaveBeenCalled();
    expect(wallet.prepareSwapToSend).toHaveBeenCalled();
  });
});
