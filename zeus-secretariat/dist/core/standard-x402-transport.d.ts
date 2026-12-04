/**
 * R9-A1 — Standard x402 v2 client transport (third-party sellers).
 *
 * Decision memo: docs/payment-protocol-a1-decision.md (Option B, implemented
 * as a transport adapter — the "прослойка"). Audit origin: secretariat-audit.md
 * finding A1 — the Secretariat was a pay-then-prove client that could only buy
 * from Zeus-approved sellers, because a standard x402 seller insists on
 * receiving the PAYMENT-SIGNATURE itself and letting ITS OWN facilitator
 * verify + settle before the route executes.
 *
 * What this module does (canonical x402 v2 client flow):
 *   1. Sends the REAL request with the signed PaymentPayload in the
 *      `PAYMENT-SIGNATURE` header (base64 JSON, canonical v2 shape — the same
 *      encoding the Zeus flow already uses for facilitator wires).
 *   2. The seller's middleware verifies + settles via ITS facilitator and
 *      executes the route; the SAME response carries `PAYMENT-RESPONSE`
 *      (base64 JSON: {success, transaction, errorReason?}) and the route body.
 *   3. Classifies honestly:
 *        2xx + valid receipt(success=true, transaction) → SUBMITTED(txHash)
 *        2xx without/invalid receipt                    → UNKNOWN (reconciler owns)
 *        402 (middleware re-challenge / verify refused)  → REJECTED (nothing settled)
 *        408/409/429/5xx/network/timeout                → UNKNOWN (reconciler owns)
 *        other 4xx                                      → REJECTED (definitive refusal)
 *
 * Money-safety invariants (mirrors X402FacilitatorClient discipline):
 *   - NEVER throws on network errors — returns UNKNOWN so the
 *     ReconciliationEngine stays the single truth owner.
 *   - One submit per intent: durable CAS (transitionToSubmitting) BEFORE the
 *     network call; ambiguous outcomes land in durable RECONCILING.
 *   - The seller's claimed tx is NOT trusted: it is persisted as the intent's
 *     txHash and verified by the normal reconciliation machinery
 *     (multi-RPC receipt consensus + AuthorizationUsed nonce-scan fallback).
 *   - The seller's response body (the paid result) is durably captured in the
 *     intent's facilitatorResponseBody under the STANDARD_PAID_CALL marker so
 *     a crash right after the paid call cannot lose the result — the
 *     SettlementFeedbackService completes the operation from this marker.
 *
 * Claim boundary (full text: docs/standard-x402-transport.md):
 *   - EVM "exact" scheme only; networks whose USDC EIP-712 domain is pinned
 *     (D1: eip155:196 "USD Coin"/"2"; base-sepolia test coverage).
 *   - A 200 WITHOUT a settlement receipt is treated as UNKNOWN, never as
 *     delivery — we do not accept unpaywalled results.
 *   - Settlement truth comes ONLY from on-chain reconciliation.
 */
import type { DurablePaymentIntent, DurableEvidenceStore } from "./types.js";
import type { PaymentPayload, SubmitResult } from "../adapters/x402-facilitator-client.js";
/** Marker `kind` value — the scanner and feedback service key on this. */
export declare const STANDARD_PAID_CALL_MARKER: "STANDARD_PAID_CALL";
/**
 * Durable record of the atomic paid call. Persisted as
 * intent.facilitatorResponseBody (the seller's middleware acted as the
 * verifying facilitator — the field is semantically exact).
 */
export interface StandardPaidCallRecord {
    readonly kind: typeof STANDARD_PAID_CALL_MARKER;
    readonly sellerHttpStatus: number;
    /** Parsed PAYMENT-RESPONSE receipt when present and well-formed. */
    readonly paymentResponse: StandardPaymentReceipt | null;
    /** The route result body (the paid "document"), when a body was received. */
    readonly sellerBody: unknown;
    readonly capturedAt: number;
    readonly note?: string;
}
export declare function isStandardPaidCallRecord(value: unknown): value is StandardPaidCallRecord;
export interface StandardPaymentReceipt {
    readonly success: true;
    readonly transaction: string;
    readonly errorReason?: string;
}
/**
 * Strictly parse the PAYMENT-RESPONSE header. Returns null for anything that
 * is not an explicit success receipt with a well-formed transaction hash —
 * ambiguity is owned by the reconciler, never by optimistic parsing.
 */
export declare function parsePaymentResponseHeader(header: string | null): StandardPaymentReceipt | null;
export interface StandardTransportConfig {
    /** Paid-call timeout in milliseconds (default: 30000). */
    readonly timeoutMs?: number;
}
/** Target of the paid call — the EXACT discovered request (F-19 discipline). */
export interface StandardTransportTarget {
    readonly url: string;
    readonly method: string;
    /** Pre-serialized JSON body for body-bearing methods (undefined for GET/HEAD). */
    readonly body?: string;
}
export declare class StandardX402Transport {
    private readonly config;
    private readonly store;
    constructor(config: StandardTransportConfig, store: DurableEvidenceStore);
    /**
     * Durable CAS bookkeeping on any non-definitive outcome — mirrors
     * X402FacilitatorClient.reconcileAmbiguous (F-112/H-7): CAS-guarded ONLY;
     * a lost CAS means a concurrent writer owns the state and we do nothing.
     */
    private reconcileAmbiguous;
    /**
     * Execute the atomic paid call against a standard x402 v2 seller.
     *
     * Invariants:
     *   - durable SUBMITTING CAS before the network call (one submit per intent)
     *   - network errors → UNKNOWN (never throw)
     *   - 2xx + strict receipt → SUBMITTED with the seller's tx claim persisted
     *     (verified later by reconciliation — never trusted inline)
     *   - the seller body is durably captured under the STANDARD_PAID_CALL marker
     */
    submit(intent: DurablePaymentIntent, payload: PaymentPayload, target: StandardTransportTarget): Promise<SubmitResult>;
}
//# sourceMappingURL=standard-x402-transport.d.ts.map