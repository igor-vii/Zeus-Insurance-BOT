/**
 * R7-A7 (external audit 2026-10-26, Critical): Settlement feedback for the
 * Operation FSM from the async reconciliation path.
 *
 * GAP: the synchronous path (StateMachine.observeSettlement) maps a
 * ReconciliationOutcome onto the Operation, but when reconciliation completes
 * ASYNCHRONOUSLY (ReconciliationWorker probing a durable job — the common
 * case, because the first probe rarely has `requiredConfirmations`), only the
 * JOB lifecycle was closed: the durable Operation stayed in
 * SETTLEMENT_PENDING forever, the public API kept reporting PROCESSING, and
 * the seller call was reached only through the scanner back-stop.
 *
 * This module mirrors ExecutionFeedbackService (execution results) for
 * SETTLEMENT results. Same store contract (getOperation/saveOperation), same
 * evidence discipline (STATE_TRANSITION records with sequence), same
 * idempotency (already-applied states are skipped, terminal states are never
 * re-entered).
 *
 * Canonical mapping (R7-A7):
 *   SETTLED           → [* → SETTLED]                              (then execution handoff / scanner)
 *   NOT_SETTLED       → [* → SETTLEMENT_FAILED → FAILED]           (definitive: authorization provably unused)
 *   UNRESOLVED_MANUAL → [* → UNRESOLVABLE]                         (honest terminal, R7-A6 edges)
 *   INCIDENT          → [* → UNRESOLVABLE]                         (honest terminal, R7-A6 edges)
 *   RECONCILING       → no feedback (non-terminal; job rescheduled)
 */
import type { Operation, OperationStatus, DurablePaymentIntent } from "./types.js";
import type { ReconciliationOutcome } from "./reconciliation-engine.js";
export interface OperationPersistence {
    getOperation(operationId: string): Promise<Operation | null>;
    saveOperation(operation: Operation): Promise<void>;
}
/**
 * Returns the ordered FSM transitions to apply for a given reconciliation
 * outcome, or null when NO feedback must be applied (RECONCILING keeps the
 * operation in its current non-terminal state; the job reschedule is the
 * only effect).
 */
export declare function planSettlementTransitions(outcome: Pick<ReconciliationOutcome, "status">): OperationStatus[] | null;
export declare class SettlementFeedbackService {
    private readonly ops;
    /**
     * R9-A1: optional durable intent reader. When present, SETTLED outcomes
     * for STANDARD_PAID_CALL intents are completed inline (the paid call
     * discharged execution atomically — see docs/standard-x402-transport.md).
     */
    private readonly durable?;
    constructor(ops: OperationPersistence, 
    /**
     * R9-A1: optional durable intent reader. When present, SETTLED outcomes
     * for STANDARD_PAID_CALL intents are completed inline (the paid call
     * discharged execution atomically — see docs/standard-x402-transport.md).
     */
    durable?: {
        getPaymentIntentById(paymentIntentId: string): Promise<DurablePaymentIntent | null>;
    } | undefined);
    /**
     * Apply a reconciliation outcome to the Operation FSM.
     * Reads durable state via getOperation(), transitions via the authoritative
     * FSM (operation-fsm.ts), records STATE_TRANSITION evidence, persists via
     * saveOperation().
     *
     * Idempotent: if the operation already sits at (or beyond) the target state,
     * no duplicate transitions/evidence are produced and nothing is saved.
     */
    applyOutcome(operationId: string, outcome: ReconciliationOutcome, extra?: {
        paymentIntentId?: string;
    }): Promise<{
        applied: boolean;
        currentState: OperationStatus | null;
    }>;
    private applySideEffects;
    /**
     * R9-A1: read the durable STANDARD_PAID_CALL marker from the intent
     * (persisted by the standard transport right after the paid call).
     */
    private readStandardMarker;
    private pushEvidence;
}
//# sourceMappingURL=settlement-feedback-service.d.ts.map