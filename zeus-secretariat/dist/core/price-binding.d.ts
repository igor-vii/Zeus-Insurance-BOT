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
export declare function comparePriceStrings(left: string, right: string): PriceComparison;
export interface PriceBindingInput {
    readonly policy: PaymentPolicy;
    readonly requirement: PaymentRequirement;
    /** Last observed quote for the same route (null = no prior observation). */
    readonly ledgerEntry: QuoteLedgerEntry | null;
    /** Whether the durable store supports the quote ledger at all. */
    readonly ledgerSupported: boolean;
}
export type PriceBindingVerdict = {
    readonly allowed: true;
    /** The price that must be bound into the signed authorization. */
    readonly boundAmount: string;
    readonly boundBy: "expectedPrice" | "quoteLedger" | "maxPriceOnly";
} | {
    readonly allowed: false;
    /** POLICY_REJECTED evidence payload — recorded verbatim by the caller. */
    readonly evidence: Record<string, unknown>;
};
export declare function evaluatePriceBinding(input: PriceBindingInput): PriceBindingVerdict;
//# sourceMappingURL=price-binding.d.ts.map