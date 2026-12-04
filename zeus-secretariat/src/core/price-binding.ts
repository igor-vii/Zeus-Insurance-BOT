/**
 * P2 (ecosystem research 2026-11-10): price binding — pure decision logic.
 *
 * Extracted from state-machine.validatePolicy for testability. Two defenses
 * against the x402#3866 price-drift family (a seller quoting a HIGHER amount
 * on the next operation while staying under the maxPrice ceiling):
 *
 *   1. policy.expectedPrice — the exact price the client accepted (e.g. from
 *      an offer receipt, P6). Any mismatch (or incomparable unit conventions
 *      — the same fail-closed discipline as the F-08 maxPrice check) rejects.
 *   2. quote ledger — the last observed quote for the same (METHOD, target).
 *      A different amount on the next operation = QUOTE_DRIFT → rejected;
 *      a price change therefore requires an explicit operator decision, never
 *      a silent acceptance.
 *
 * Unit discipline (inherited from F-08): smallest-unit integers ("500000")
 * and human decimals ("1.25") are different conventions. int-vs-int and
 * decimal-vs-decimal compare exactly (BigInt / scaled BigInt, no floats);
 * mixed comparisons are INCOMPARABLE — fail closed.
 */
import type { PaymentPolicy, PaymentRequirement, QuoteLedgerEntry } from "./types.js";

export type PriceComparison = "equal" | "differ" | "incomparable";

const isInt = (s: string): boolean => /^\d+$/.test(s);
const hasDot = (s: string): boolean => s.includes(".");

export function comparePriceStrings(left: string, right: string): PriceComparison {
  const l = String(left).trim();
  const r = String(right).trim();
  if (isInt(l) && isInt(r)) {
    return BigInt(l) === BigInt(r) ? "equal" : "differ";
  }
  if (hasDot(l) && hasDot(r)) {
    const scale = Math.max(l.split(".")[1].length, r.split(".")[1].length);
    const scaled = (s: string): bigint => {
      const [intPart, fracPart = ""] = s.split(".");
      return BigInt(intPart + fracPart.padEnd(scale, "0"));
    };
    return scaled(l) === scaled(r) ? "equal" : "differ";
  }
  // Mixed units: without asset decimals the conversion is unknowable —
  // comparing them is a unit error, not arithmetic. Fail closed.
  return "incomparable";
}

export interface PriceBindingInput {
  readonly policy: PaymentPolicy;
  readonly requirement: PaymentRequirement;
  /** Last observed quote for the same route (null = no prior observation). */
  readonly ledgerEntry: QuoteLedgerEntry | null;
  /** Whether the durable store supports the quote ledger at all. */
  readonly ledgerSupported: boolean;
}

export type PriceBindingVerdict =
  | {
      readonly allowed: true;
      /** The price that must be bound into the signed authorization. */
      readonly boundAmount: string;
      readonly boundBy: "expectedPrice" | "quoteLedger" | "maxPriceOnly";
    }
  | {
      readonly allowed: false;
      /** POLICY_REJECTED evidence payload — recorded verbatim by the caller. */
      readonly evidence: Record<string, unknown>;
    };

export function evaluatePriceBinding(input: PriceBindingInput): PriceBindingVerdict {
  const { policy, requirement, ledgerEntry, ledgerSupported } = input;
  const reqAmount = String(requirement.amount).trim();

  // Defense 1: expectedPrice — exact binding.
  if (policy.expectedPrice !== undefined) {
    const comparison = comparePriceStrings(requirement.amount, policy.expectedPrice);
    if (comparison !== "equal") {
      return {
        allowed: false,
        evidence: {
          reason: comparison === "incomparable"
            ? "INCOMPARABLE_UNITS: expectedPrice and requirement.amount use different unit conventions"
            : "PRICE_DRIFT: requirement.amount != policy.expectedPrice (maxPrice is only a ceiling — bind the price explicitly)",
          required: reqAmount,
          expected: policy.expectedPrice,
        },
      };
    }
    return { allowed: true, boundAmount: reqAmount, boundBy: "expectedPrice" };
  }

  // Defense 2: quote ledger — cross-operation drift detection.
  if (ledgerEntry) {
    const comparison = comparePriceStrings(ledgerEntry.amount, reqAmount);
    if (comparison !== "equal") {
      return {
        allowed: false,
        evidence: {
          reason: comparison === "incomparable"
            ? "QUOTE_DRIFT_DETECTED (INCOMPARABLE_UNITS): seller quotes a different unit convention than the previous operation for the same route"
            : "QUOTE_DRIFT_DETECTED: seller quotes a different amount than the previous operation for the same route",
          quoteKey: ledgerEntry.quoteKey,
          previousAmount: ledgerEntry.amount,
          previousSeenAt: ledgerEntry.seenAt,
          currentAmount: reqAmount,
        },
      };
    }
    return { allowed: true, boundAmount: reqAmount, boundBy: "quoteLedger" };
  }

  // No binding available: maxPrice (checked by the caller) is only a ceiling.
  // This is the LEGACY behavior — allowed, but honestly labeled so evidence
  // distinguishes bound prices from ceiling-only prices.
  void ledgerSupported;
  return { allowed: true, boundAmount: reqAmount, boundBy: "maxPriceOnly" };
}
