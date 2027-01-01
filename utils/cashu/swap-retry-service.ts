import {
  Wallet as CashuWallet,
  Proof,
  CheckStateEnum,
  AmountLike,
  SendConfig,
  OutputConfig,
  OutputData,
  OutputType,
  SerializedOutputData,
  SwapPreview,
} from "@cashu/cashu-ts";
import { withMintRetry, MintRetryOptions } from "./mint-retry-service";
import { cashuAmountToNumber, sumProofAmounts } from "./proof-amount";

/**
 * Outcome of a `safeSwap` call. The `status` field reflects the **mint's
 * view of the input proofs** after the call resolves, so callers can never
 * accidentally re-spend or silently lose funds when the network drops a
 * `wallet.send` response:
 *
 * - `"swapped"`     — the swap completed; `keep`/`send` are the new outputs
 *                     and the original input proofs are SPENT on the mint.
 * - `"unswapped"`   — the swap never happened; the original input proofs
 *                     are UNSPENT on the mint and may be reused.
 * - `"unknown"`     — the swap call failed and the post-failure state check
 *                     could not give a definitive answer (mint unreachable,
 *                     mixed states, etc.). The caller MUST quarantine the
 *                     input proofs and reconcile out-of-band; in particular
 *                     they must not be passed to a follow-up melt.
 */
export type SwapOutcomeStatus = "swapped" | "unswapped" | "unknown";

export interface SerializedSwapOutputs {
  keysetId: string;
  keepOutputs: SerializedOutputData[];
  sendOutputs: SerializedOutputData[];
}

export interface SwapOutcome {
  status: SwapOutcomeStatus;
  /** Present when `status === "swapped"`. */
  keep: Proof[];
  /** Present when `status === "swapped"`. */
  send: Proof[];
  /** Exact subset of inputProofs consumed or targeted by this swap attempt. */
  selectedInputs?: Proof[];
  /** Serialized swap outputs saved before completeSwap so NUT-09 can recover spent swaps. */
  pendingOutputs?: SerializedSwapOutputs;
  /** Diagnostic message describing the outcome path. */
  errorMessage?: string;
}

function getLocalProofKey(proof: Partial<Proof>): string | undefined {
  return proof.secret || proof.C;
}

function isDefaultRandomOutput(cfg?: OutputType): boolean {
  return (
    !cfg ||
    (cfg.type === "random" &&
      (!cfg.denominations || cfg.denominations.length === 0))
  );
}

function serializeSwapOutputs(
  swap: SwapPreview
): SerializedSwapOutputs | undefined {
  if (typeof OutputData?.serialize !== "function") return undefined;
  return {
    keysetId: swap.keysetId,
    keepOutputs: (swap.keepOutputs ?? []).map((od) => OutputData.serialize(od)),
    sendOutputs: (swap.sendOutputs ?? []).map((od) => OutputData.serialize(od)),
  };
}

const DEFAULT_SWAP_OPTS: Required<
  Pick<
    MintRetryOptions,
    "maxAttempts" | "perAttemptTimeoutMs" | "totalTimeoutMs"
  >
> = {
  maxAttempts: 3,
  perAttemptTimeoutMs: 30000,
  totalTimeoutMs: 90000,
};

const DEFAULT_CHECK_OPTS: Required<
  Pick<
    MintRetryOptions,
    "maxAttempts" | "perAttemptTimeoutMs" | "totalTimeoutMs"
  >
> = {
  maxAttempts: 4,
  perAttemptTimeoutMs: 10000,
  totalTimeoutMs: 60000,
};

/**
 * Execute `wallet.send` (a mint-side swap) with bounded retry, then — on
 * ambiguous failure — interrogate the mint via `checkProofsStates` so the
 * caller can determine whether the inputs are still spendable, definitely
 * spent (with the new outputs lost), or in an unknown state.
 *
 * This is the only safe way to invoke `wallet.send` from a flow that goes
 * on to spend the resulting `send` proofs (e.g. immediately feeding them
 * into `safeMeltProofs` or encoding them into a token to share). A naive
 * single-shot `wallet.send` can leave the original proofs spent on the
 * mint while the new outputs never reach the client, silently destroying
 * the user's funds.
 */
export async function safeSwap(
  wallet: CashuWallet,
  amount: AmountLike,
  inputProofs: Proof[],
  options: {
    sendConfig?: SendConfig;
    outputConfig?: OutputConfig;
    swapRetry?: MintRetryOptions;
    checkRetry?: MintRetryOptions;
  } = {}
): Promise<SwapOutcome> {
  const swapOpts = { ...DEFAULT_SWAP_OPTS, ...options.swapRetry };
  const checkOpts = { ...DEFAULT_CHECK_OPTS, ...options.checkRetry };

  if (!inputProofs || inputProofs.length === 0) {
    return {
      status: "unswapped",
      keep: [],
      send: [],
      selectedInputs: [],
      errorMessage: "No proofs available for swap",
    };
  }

  let swapInputs: Proof[] = inputProofs;
  let pendingOutputs: SerializedSwapOutputs | undefined;

  let originalError: unknown;
  try {
    // Replicate cashu-ts Wallet.send() exactMatch offline guards before attempting sendOffline.
    const defaultType =
      typeof (wallet as { defaultOutputType?: () => OutputType })
        .defaultOutputType === "function"
        ? (
            wallet as { defaultOutputType: () => OutputType }
          ).defaultOutputType()
        : undefined;
    const canTryOffline =
      typeof (wallet as { sendOffline?: unknown }).sendOffline === "function" &&
      !options.sendConfig?.keysetId &&
      defaultType?.type !== "deterministic" &&
      isDefaultRandomOutput(options.outputConfig?.send) &&
      isDefaultRandomOutput(options.outputConfig?.keep);

    if (canTryOffline) {
      try {
        const includeFees = Boolean(options.sendConfig?.includeFees);
        const offline = wallet.sendOffline(amount, inputProofs, {
          ...options.sendConfig,
          includeFees,
          exactMatch: true,
          requireDleq: false,
        });
        const sendSum = sumProofAmounts(offline.send ?? []);
        const expectedAmount = cashuAmountToNumber(amount);
        const canVerifyFee =
          !includeFees ||
          typeof (wallet as { getFeesForProofs?: unknown }).getFeesForProofs ===
            "function";
        if (canVerifyFee) {
          const fee = includeFees
            ? cashuAmountToNumber(wallet.getFeesForProofs(offline.send ?? []))
            : 0;
          if (sendSum === expectedAmount + fee) {
            const keepProofs = offline.keep ?? [];
            const keepKeys = new Set(
              keepProofs
                .map((p) => getLocalProofKey(p))
                .filter((k): k is string => Boolean(k))
            );
            const keepSet = new Set(keepProofs);
            const selected = inputProofs.filter((p) => {
              const key = getLocalProofKey(p);
              return key ? !keepKeys.has(key) : !keepSet.has(p);
            });
            return {
              status: "swapped",
              keep: keepProofs,
              send: offline.send ?? [],
              selectedInputs: selected,
            };
          }
        }
      } catch {
        // Offline exact match unavailable or insufficient; continue to prepared online swap.
      }
    }

    if (
      typeof (wallet as { prepareSwapToSend?: unknown }).prepareSwapToSend ===
        "function" &&
      typeof (wallet as { completeSwap?: unknown }).completeSwap === "function"
    ) {
      const prepared = await wallet.prepareSwapToSend(
        amount,
        inputProofs,
        options.sendConfig,
        options.outputConfig
      );
      swapInputs = prepared.inputs;
      pendingOutputs = serializeSwapOutputs(prepared);

      const response = await withMintRetry(
        () => wallet.completeSwap(prepared, options.sendConfig?.privkey),
        swapOpts
      );
      return {
        status: "swapped",
        keep: response.keep ?? [],
        send: response.send ?? [],
        selectedInputs: swapInputs,
      };
    }

    const response = await withMintRetry(
      () =>
        wallet.send(
          amount,
          inputProofs,
          options.sendConfig,
          options.outputConfig
        ),
      swapOpts
    );
    return {
      status: "swapped",
      keep: response.keep ?? [],
      send: response.send ?? [],
      selectedInputs: swapInputs,
    };
  } catch (error) {
    originalError = error;
  }

  const originalMessage =
    originalError instanceof Error
      ? originalError.message
      : String(originalError);

  // Terminal errors: the swap definitively did not happen.
  const lowered = originalMessage.toLowerCase();
  if (
    lowered.includes("insufficient") ||
    lowered.includes("not enough") ||
    lowered.includes("no proofs") ||
    lowered.includes("invalid proof") ||
    lowered.includes("invalid amount") ||
    lowered.includes("amount too") ||
    lowered.includes("expired")
  ) {
    return {
      status: "unswapped",
      keep: [],
      send: [],
      selectedInputs: swapInputs,
      errorMessage: originalMessage,
    };
  }

  // Ambiguous: ask the mint whether the selected swap inputs are still spendable.
  let states: { state: CheckStateEnum }[];
  try {
    states = await withMintRetry(
      () => wallet.checkProofsStates(swapInputs),
      checkOpts
    );
  } catch (checkError) {
    const checkMsg =
      checkError instanceof Error ? checkError.message : String(checkError);
    return {
      status: "unknown",
      keep: [],
      send: [],
      selectedInputs: swapInputs,
      pendingOutputs,
      errorMessage: `Swap failed and follow-up state check also failed. Inputs may be spent. Original: ${originalMessage}; Check: ${checkMsg}`,
    };
  }

  const hasSpent = states.some((s) => s.state === "SPENT");
  const hasPending = states.some((s) => s.state === "PENDING");
  const allUnspent = states.every((s) => s.state === "UNSPENT");

  if (allUnspent) {
    return {
      status: "unswapped",
      keep: [],
      send: [],
      selectedInputs: swapInputs,
      errorMessage: `Swap failed; inputs confirmed UNSPENT on mint. Original: ${originalMessage}`,
    };
  }

  // If any input is SPENT (or PENDING), the swap may have partially or
  // fully succeeded and new outputs may have been lost on the wire.
  // Surface `unknown` with selectedInputs & pendingOutputs so the caller
  // quarantines only the swap inputs and can try NUT-09 recovery later.
  return {
    status: "unknown",
    keep: [],
    send: [],
    selectedInputs: swapInputs,
    pendingOutputs,
    errorMessage: `Swap failed but mint reports input proofs as ${
      hasSpent ? "SPENT" : "PENDING"
    }${
      hasPending && hasSpent ? "/PENDING" : ""
    }; new outputs were not received by client. Original: ${originalMessage}`,
  };
}
