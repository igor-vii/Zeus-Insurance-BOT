/**
 * Zeus Secretariat V0 - Core Domain Types
 * 
 * Architectural Principle:
 * Build an independent Zeus Secretariat. Reuse proven x402 implementation patterns where useful,
 * but do not import Syra's architecture, dependencies, retry semantics, or economic assumptions.
 * The Secretariat owns the operation state machine, payment intent lifecycle, settlement observation,
 * execution observation, recovery policy, and durable evidence.
 */

// ============================================================================
// OPERATION STATE MACHINE
// ============================================================================

export type OperationStatus =
  | 'CREATED'
  | 'DISCOVERING'
  | 'PAYMENT_REQUIRED'
  | 'AWAITING_SIGNATURE'
  | 'AUTHORIZED'
  | 'PAYMENT_SUBMITTED'
  | 'SETTLEMENT_PENDING'
  | 'SETTLEMENT_UNKNOWN'
  | 'SETTLED'
  | 'EXECUTION_PENDING'
  | 'EXECUTION_CONFIRMED'
  | 'DELIVERED'
  | 'SUCCESS'
  | 'FAILED'
  | 'POLICY_REJECTED'
  | 'SETTLEMENT_FAILED'
  | 'EXECUTION_UNKNOWN'
  | 'RECOVERY_PENDING'
  | 'RECOVERED'
  | 'UNRESOLVABLE';

export type PaymentStatus =
  | 'NOT_STARTED'
  | 'AUTHORIZED'
  | 'SUBMITTED'
  | 'SETTLED'
  | 'FAILED'
  | 'UNKNOWN';

export type ExecutionStatus =
  | 'NOT_STARTED'
  | 'PENDING'
  | 'CONFIRMED'
  | 'FAILED'
  | 'UNKNOWN';

// ============================================================================
// CORE DOMAIN OBJECTS
// ============================================================================

export interface Operation {
  /**
   * Main immutable identifier.
   * Invariant: One economic operation = one operationId.
   * Any retry/recovery refers to the SAME operation.
   */
  readonly operationId: string;
  
  /**
   * Original request identifier from the agent/client.
   * Serves as the canonical idempotency key when combined with clientId.
   */
  readonly requestId: string;

  /**
   * Client identity for durable idempotency.
   * Propagated from ExecuteRequest.clientId. Nullable for backward compatibility.
   */
  readonly clientId?: string;
  
  /**
   * Target endpoint to execute
   */
  readonly target: string;
  
  /**
   * HTTP method
   */
  readonly method: string;
  
  /**
   * Request payload (if any)
   */
  readonly requestPayload?: unknown;
  
  /**
   * Payment policy constraints
   */
  readonly paymentPolicy: PaymentPolicy;
  
  /**
   * Seller capabilities discovered during DISCOVERY phase
   */
  sellerCapability?: SellerCapabilities;
  
  /**
   * Current states
   */
  paymentState: PaymentStatus;
  executionState: ExecutionStatus;
  deliveryState: 'NOT_STARTED' | 'PENDING' | 'DELIVERED' | 'FAILED' | 'UNKNOWN';
  
  /**
   * Current overall state
   */
  currentState: OperationStatus;
  
  /**
   * Timestamps for each state transition
   */
  readonly timestamps: {
    createdAt: number;
    updatedAt: number;
    discoveryStartedAt?: number;
    paymentRequiredAt?: number;
    authorizedAt?: number;
    paymentSubmittedAt?: number;
    settledAt?: number;
    executionConfirmedAt?: number;
    deliveredAt?: number;
    completedAt?: number;
    failedAt?: number;
  };
  
  /**
   * Evidence records for this operation
   */
  readonly evidence: EvidenceRecord[];
  
  /**
   * Final result data (if available)
   */
  resultData?: unknown;
  
  /**
   * Settlement proof (if available)
   */
  settlementProof?: SettlementProof;
  
  /**
   * Execution evidence (if available)
   */
  executionEvidence?: ExecutionEvidence;
  
  /**
   * Error message (if failed)
   */
  error?: string;
}

// ============================================================================
// PAYMENT POLICY
// ============================================================================

export interface PaymentPolicy {
  /**
   * Maximum acceptable price for this operation
   */
  maxPrice: string;

  /**
   * P2 (ecosystem research 2026-11-10): the EXACT price the client accepted
   * for this operation (e.g. from a quote / offer receipt the seller issued
   * earlier). maxPrice is only a CEILING — the x402#3866 x10-overcharge family
   * shows a seller drifting the 402 amount just under the ceiling between
   * operations. When expectedPrice is present, validatePolicy requires an
   * EXACT (unit-consistent) match with the discovered requirement.amount and
   * rejects the operation on any drift (fail closed).
   */
  expectedPrice?: string;
  
  /**
   * Allowed blockchain networks
   */
  allowedNetworks: string[];
  
  /**
   * Allowed payment assets/tokens
   */
  allowedAssets: string[];
  
  /**
   * Allowed sellers (optional whitelist)
   */
  allowedSellers?: string[];
  
  /**
   * Authorization mode:
   * - "explicit": requires explicit user approval for each payment
   * - "policy-bound": automatic approval if within policy bounds
   */
  authorizationMode: 'explicit' | 'policy-bound';

  /**
   * R9-A1 (external audit 2026-10-26, decision memo
   * docs/payment-protocol-a1-decision.md): payment transport selection.
   *
   * - "zeus"     — pay-then-prove: Secretariat settles via the configured
   *                SettlementAdapter (zeus-facilitator) BEFORE contacting the
   *                seller; the seller leg is a bare idempotent delivery call.
   *                Coherent inside the Zeus perimeter only.
   * - "standard" — canonical x402 v2 client flow for THIRD-PARTY sellers:
   *                the signed PaymentPayload travels in the PAYMENT-SIGNATURE
   *                header, the SELLER's own facilitator verifies + settles
   *                during the paid request, and the same response carries
   *                PAYMENT-RESPONSE + the route result. Execution is
   *                discharged atomically by the paid call.
   *
   * Optional: absent → SecretariatConfig.defaultPaymentTransport applies
   * (which itself defaults to "zeus").
   */
  transport?: 'zeus' | 'standard';
}

// ============================================================================
// SELLER CAPABILITIES
// ============================================================================

export interface SellerCapabilities {
  /**
   * Recovery capability - NOT just "IDEMPOTENT"
   * Payment idempotency does not prove execution idempotency.
   */
  recoveryCapability: RecoveryCapability;
  
  /**
   * Result retrieval endpoint (if RESULT_RETRIEVAL is supported)
   */
  resultRetrievalEndpoint?: string;
  
  /**
   * Idempotency key header name (if EXECUTION_IDEMPOTENT)
   */
  idempotencyHeader?: string;
}

export type RecoveryCapability =
  | 'NONE'
  | 'EXECUTION_IDEMPOTENT'
  | 'RESULT_RETRIEVAL'
  | 'SIGNED_RECEIPT';

// ============================================================================
// PAYMENT INTENT
// ============================================================================



// ============================================================================
// PAYMENT REQUIREMENT & AUTHORIZATION
// ============================================================================

/**
 * P2 (ecosystem research 2026-11-10): quote-ledger entry — the last observed
 * 402 quote for a route, keyed by "METHOD target". The policy engine rejects a
 * new operation whose discovered amount differs from the previous observation
 * for the same route (cross-operation price-drift detection, x402#3866
 * family). One row per key, updated in place; a price CHANGE therefore
 * requires an explicit operator decision (new policy/expectedPrice), never a
 * silent acceptance.
 */
export interface QuoteLedgerEntry {
  /** "METHOD target" — the ledger key. */
  readonly quoteKey: string;
  readonly method: string;
  readonly target: string;
  /** Last observed requirement.amount (as served by the seller). */
  readonly amount: string;
  readonly network: string;
  readonly asset: string;
  readonly payTo: string;
  /** Epoch ms of the last observation. */
  readonly seenAt: number;
  /** Operation that produced the last observation. */
  readonly operationId: string;
}

export interface PaymentRequirement {
  /**
   * Required payment amount
   */
  amount: string;
  
  /**
   * Asset/token to pay with
   */
  asset: string;
  
  /**
   * Blockchain network
   */
  network: string;
  
  /**
   * Payee/seller address
   */
  payee: string;
  
  /**
   * Optional payment deadline
   */
  deadline?: number;
  
  /**
   * Additional payment scheme-specific fields
   */
  [key: string]: unknown;
}

export interface PaymentAuthorization {
  /**
   * Signature or authorization token
   */
  signature: string;
  
  /**
   * Authorization scheme
   */
  scheme: string;
  
  /**
   * Timestamp of authorization
   */
  timestamp: number;
  
  /**
   * Context used for signing
   */
  context: SigningContext;

  /**
   * Canonical EIP-3009 binding fields. Legacy adapters may omit these while
   * the compatibility path is in use; the production V2 path validates them
   * before accepting the authorization.
   */
  authorizer?: string;
  payTo?: string;
  value?: string;
  validAfter?: number;
  validBefore?: number;
}

export interface SigningContext {
  operationId: string;
  requirement: PaymentRequirement;
  nonce?: string;
}

// ============================================================================
// SIGNER ABSTRACTION
// Secretariat does NOT know where private keys are stored
// ============================================================================

export interface PaymentSigner {
  /**
   * Address controlled by the signer. Required by the canonical V2 path so
   * the durable intent can be bound before requesting a signature.
   */
  getAddress?: () => Promise<string>;

  /**
   * Sign a payment requirement
   * @param requirement - Payment requirement to sign
   * @param context - Signing context
   * @returns Payment authorization
   */
  signPayment(
    requirement: PaymentRequirement,
    context: SigningContext
  ): Promise<PaymentAuthorization>;
}

// ============================================================================
// SETTLEMENT & EXECUTION EVIDENCE
// ============================================================================

export interface SettlementProof {
  /**
   * Transaction hash (if on-chain)
   */
  transactionHash?: string;
  
  /**
   * Block number/height (if applicable)
   */
  blockNumber?: number;
  
  /**
   * Settlement timestamp
   */
  timestamp: number;
  
  /**
   * Amount settled
   */
  amount: string;
  
  /**
   * Asset settled
   */
  asset: string;
  
  /**
   * Source of proof (RPC, payment facilitator, etc.)
   */
  source: string;
  
  /**
   * Raw proof data
   */
  rawData?: unknown;
}

export interface ExecutionEvidence {
  /**
   * HTTP status code
   */
  statusCode: number;
  
  /**
   * Response headers
   */
  headers?: Record<string, string>;
  
  /**
   * Response body
   */
  body?: unknown;
  
  /**
   * Execution timestamp
   */
  timestamp: number;
  
  /**
   * Source of evidence
   */
  source: 'HTTP_RESPONSE' | 'RESULT_RETRIEVAL' | 'SIGNED_RECEIPT' | 'STANDARD_TRANSPORT';
  
  /**
   * Raw response data
   */
  rawData?: unknown;
}

// ============================================================================
// EVIDENCE RECORD
// Every critical transition creates an immutable evidence record
// ============================================================================

export type EvidencePhase =
  | 'DISCOVERY'
  | 'POLICY'
  | 'PAYMENT'
  | 'SETTLEMENT'
  | 'EXECUTION'
  | 'DELIVERY'
  | 'RECOVERY'
  | 'FINAL';

export interface EvidenceRecord {
  readonly operationId: string;
  readonly phase: EvidencePhase;
  readonly timestamp: number;
  readonly event: string;
  readonly payload: unknown;
  /**
   * Repair C3: Deterministic per-operation sequence (0-based). Assigned by
   * recordEvidence() at creation time and preserved through persistence +
   * reconstruction. Provides a stable chronological ordering key that does
   * not depend on wall-clock collisions, and is part of the logical identity
   * used for idempotent evidence appends.
   */
  readonly sequence?: number;
}

// ============================================================================
// FINAL RESULT
// ============================================================================

/**
 * Final status of an ExecutionResult.
 *
 * R7-A7 (external audit 2026-10-26): the union previously had no in-progress
 * value, so mapToFinalStatus() reported every non-terminal state
 * (SETTLEMENT_PENDING, PAYMENT_SUBMITTED, EXECUTION_PENDING, …) as 'FAILED' —
 * an outright lie for an operation whose payment may still settle. 'PENDING'
 * is the honest answer for anything not yet terminal.
 */
export type ExecutionResultStatus = 'SUCCESS' | 'FAILED' | 'RECOVERED' | 'UNRESOLVABLE' | 'PENDING';

export interface ExecutionResult<T = unknown> {
  /**
   * Operation identifier
   */
  operationId: string;
  
  /**
   * Final status
   */
  status: ExecutionResultStatus;
  
  /**
   * Payment status
   */
  paymentStatus: PaymentStatus;
  
  /**
   * Execution status
   */
  executionStatus: ExecutionStatus;
  
  /**
   * Result data (if successful)
   */
  data?: T;
  
  /**
   * Settlement proof (if available)
   */
  settlementProof?: SettlementProof;
  
  /**
   * Execution evidence (if available)
   */
  executionEvidence?: ExecutionEvidence;
  
  /**
   * All evidence records
   */
  evidence: EvidenceRecord[];
  
  /**
   * Error message (if failed)
   */
  error?: string;

  /**
   * Repair C3: Set when evidence persistence ultimately fails after the
   * bounded retry policy. The ORIGINAL business error remains in `error`;
   * this field carries the persistence failure so both are visible.
   */
  persistenceError?: {
    code: 'EVIDENCE_PERSISTENCE_FAILED';
    message: string;
    pendingEvidenceCount: number;
    attempts: number;
  };
}

// ============================================================================
// DURABLE EVIDENCE STORE INTERFACE
// Cannot use in-memory array as sole storage
// ============================================================================

export interface EvidenceStore {
  /**
   * Append an evidence record
   */
  append(record: EvidenceRecord): Promise<void>;
  
  /**
   * Get operation by ID
   */
  getOperation(operationId: string): Promise<Operation | null>;
  
  /**
   * Save/update operation
   */
  saveOperation(operation: Operation): Promise<void>;
  
  /**
   * Get all evidence for an operation
   */
  getEvidence(operationId: string): Promise<EvidenceRecord[]>;
  
  /**
   * Get operations by status (for recovery after restart)
   */
  getOperationsByStatus(status: OperationStatus): Promise<Operation[]>;
}

// ============================================================================
// PAYMENT ADAPTER INTERFACE
// Core doesn't know specific networks (Solana, Base, X Layer, etc.)
// Adapter knows the specific network
// ============================================================================

export interface SettlementObservation {
  settled: boolean;
  transactionHash?: string;
  blockNumber?: number;
  timestamp?: number;
  amount?: string;
  asset?: string;
  confirmations?: number;
  rawData?: unknown;
}

export interface PaymentAdapter {
  /**
   * Network this adapter handles
   */
  readonly network: string;
  
  /**
   * Create payment authorization
   */
  createAuthorization(
    requirement: PaymentRequirement,
    signer: PaymentSigner,
    context: SigningContext
  ): Promise<PaymentAuthorization>;
  
  /**
   * Submit payment
   */
  submit(
    requirement: PaymentRequirement,
    authorization: PaymentAuthorization
  ): Promise<PaymentSubmissionResult>;
  
  /**
   * Observe settlement
   */
  observeSettlement(
    requirement: PaymentRequirement,
    submissionResult: PaymentSubmissionResult
  ): Promise<SettlementObservation>;
}

export interface PaymentSubmissionResult {
  success: boolean;
  transactionHash?: string;
  errorMessage?: string;
  rawData?: unknown;
}

// ============================================================================
// REQUEST CONTEXT
// ============================================================================

export interface ExecuteRequest {
  /**
   * Target URL to execute
   */
  target: string;
  
  /**
   * HTTP method
   */
  method: string;
  
  /**
   * Request payload (if any)
   */
  payload?: unknown;
  
  /**
   * Payment policy constraints
   */
  policy: PaymentPolicy;
  
  /**
   * Optional request ID (generated if not provided).
   * Serves as the canonical idempotency key when combined with clientId.
   */
  requestId?: string;

  /**
   * Optional client identity for durable idempotency.
   * When provided with requestId, enables (clientId, requestId) deduplication.
   * Must represent the actual authenticated caller — never generated internally.
   */
  clientId?: string;

  /**
   * Address that will externally sign a non-custodial payment payload.
   * Stage A persists this binding and never derives it from a server signer.
   */
  authorizer?: string;
}

// ============================================================================
// RECONCILIATION PROTOCOL V0.1 — CANONICAL TYPES
// Frozen spec: zeus-secretariat/docs/RECONCILIATION_PROTOCOL_SPEC_V0.1.md
// ============================================================================

/**
 * §2: Canonical economic settlement states.
 * UNKNOWN is internal-only; API/UI uses PAYMENT_RECONCILING etc.
 * FAILED is NOT a valid settlement state — use RECONCILING instead.
 */
export type SettlementState =
  | "PENDING_SIGNATURE"
  | "AUTHORIZED"
  | "SUBMITTING"
  | "SUBMITTED"
  | "SETTLEMENT_PENDING"
  | "RECONCILING"
  | "SETTLED"
  | "NOT_SETTLED"
  | "UNRESOLVED_MANUAL";

/**
 * §3: Economic safety invariant — the ONLY state that permits a new payment.
 * This is enforced at DB level via allowNewPayment() guard.
 */
export function allowNewPayment(state: SettlementState): boolean {
  return state === "NOT_SETTLED";
}

/** §19/§21: Terminal economic states. Once reached, a state transition out is
 *  forbidden for ANY worker (fencing/monotonicity). */
export const TERMINAL_SETTLEMENT_STATES: readonly SettlementState[] = [
  "SETTLED",
  "NOT_SETTLED",
  "UNRESOLVED_MANUAL",
];

/** §19/§21: true if `state` is terminal (irreversible). */
export function isTerminalSettlementState(state: SettlementState): boolean {
  return TERMINAL_SETTLEMENT_STATES.includes(state);
}

/** All states that BLOCK new payment creation. */
export const PAYMENT_BLOCKED_STATES: readonly SettlementState[] = [
  "PENDING_SIGNATURE",
  "AUTHORIZED",
  "SUBMITTING",
  "SUBMITTED",
  "SETTLEMENT_PENDING",
  "RECONCILING",
  "SETTLED",
  "UNRESOLVED_MANUAL",
] as const;

/**
 * §2: API/UI labels for settlement states.
 */
export type PaymentDisplayState =
  | "PAYMENT_PENDING_SIGNATURE"
  | "PAYMENT_AUTHORIZED"
  | "PAYMENT_SUBMITTING"
  | "PAYMENT_SUBMITTED"
  | "PAYMENT_SETTLEMENT_PENDING"
  | "PAYMENT_RECONCILING"
  | "PAYMENT_SETTLED"
  | "PAYMENT_NOT_SETTLED"
  | "PAYMENT_UNRESOLVED_MANUAL";

export function toDisplayState(state: SettlementState): PaymentDisplayState {
  const map: Record<SettlementState, PaymentDisplayState> = {
    PENDING_SIGNATURE: "PAYMENT_PENDING_SIGNATURE",
    AUTHORIZED: "PAYMENT_AUTHORIZED",
    SUBMITTING: "PAYMENT_SUBMITTING",
    SUBMITTED: "PAYMENT_SUBMITTED",
    SETTLEMENT_PENDING: "PAYMENT_SETTLEMENT_PENDING",
    RECONCILING: "PAYMENT_RECONCILING",
    SETTLED: "PAYMENT_SETTLED",
    NOT_SETTLED: "PAYMENT_NOT_SETTLED",
    UNRESOLVED_MANUAL: "PAYMENT_UNRESOLVED_MANUAL",
  };
  return map[state];
}

/**
 * §4: Durable Payment Intent — persisted BEFORE /settle network I/O.
 */
export interface DurablePaymentIntent {
  readonly paymentIntentId: string;
  readonly operationId: string;
  readonly requestId?: string;
  readonly clientId?: string;

  // Authorization fields
  readonly authorizer: string;       // from address
  /** Canonical alias of `authorizer` (state-machine: authorizer = signed.payer).
   *  Surfaced by durable stores on round-trip so consumers can read it back. */
  readonly payer?: string;           // = authorizer
  readonly payTo: string;            // to address
  readonly value: string;            // USDC amount (decimal string)
  readonly asset: string;            // token contract address
  readonly network: string;          // e.g., "base-sepolia"

  // EIP-3009 authorization fields
  readonly nonce: string;            // hex nonce
  readonly validAfter: number;       // epoch seconds
  readonly validBefore: number;      // epoch seconds

  // Signed payload
  readonly paymentPayload: string;   // base64-encoded signed authorization
  readonly paymentPayloadHash: string; // keccak256 of paymentPayload

  // Lifecycle
  settlementState: SettlementState;
  txHash?: string;
  facilitatorHttpStatus?: number;
  facilitatorResponseBody?: unknown;
  errorReason?: string;
  submitAttemptAt?: number;
  settledAt?: number;
  notSettledAt?: number;

  // Evidence
  reconciliationObservations?: ReconciliationObservation[];
  settledEvidenceBundle?: SettledEvidenceBundle;
  notSettledEvidenceBundle?: NotSettledEvidenceBundle;

  probeCount?: number;
  nextProbeAt?: number;
  readonly createdAt: number;
  updatedAt: number;
}

/**
 * §22: Reconciliation observation — persisted per probe attempt.
 */
export interface ReconciliationObservation {
  readonly attemptId: string;
  readonly paymentIntentId: string;
  readonly timestamp: number;
  readonly rpcProviderId: string;
  readonly headBlock: number;
  readonly authorizationState: boolean | null; // null = RPC error
  readonly validBefore: number;
  readonly result: "STILL_UNKNOWN" | "SETTLED_FOUND" | "NOT_SETTLED_CONFIRMED" | "RPC_ERROR" | "STALE_HEAD";
  readonly error?: string;
}

/**
 * §7 + §22: SETTLED evidence bundle — minimum proof for economic settlement.
 */
/**
 * P5 (ecosystem research 2026-11-10, holistis attempt-identity §5.5):
 * explicit attempt identity for evidence bundles — the reconciliation attempt
 * that produced the verdict, bound ONCE at ingress (attemptId is created in
 * reconcile() and reused by every observation and the terminal bundle — the
 * "all paths agree" property the holistis vectors pin).
 */
export interface ReconciliationAttemptRef {
  readonly attemptId: string;
  readonly strategy: "txHash" | "authorizationState";
  readonly observedAt: number;
}

/**
 * P5: explicit ACCEPTANCE record — what the engine accepted and why the
 * acceptance is binding (exact value match per P3, AuthorizationUsed bound to
 * the intent nonce, requirement fields carried from the durable intent).
 */
export interface SettlementAcceptance {
  /** The exact amount the intent authorized. */
  readonly expectedValue: string;
  /** True — P3 guarantees Transfer.value === expectedValue (no >= window). */
  readonly valueExactMatch: boolean;
  /** True — the AuthorizationUsed log topics carry (authorizer, nonce). */
  readonly authorizationUsedNonceBound: boolean;
  readonly requirement: {
    readonly payTo: string;
    readonly asset: string;
    readonly network: string;
  };
}

export interface SettledEvidenceBundle {
  readonly authorizationUsed: {
    readonly transactionHash: string;
    readonly blockNumber: number;
    readonly logIndex: number;
  };
  readonly receipt: {
    readonly status: 1; // must be success
    readonly blockNumber: number;
    readonly gasUsed: string;
  };
  readonly transfer: {
    readonly from: string;
    readonly to: string;
    readonly value: string;
    readonly tokenContract: string;
  };
  readonly confirmations: number;
  readonly finalityReached: boolean;
  readonly rpcObservations: ReconciliationObservation[];
  /** P5: the reconciliation attempt that produced this verdict (holistis §5.5). */
  readonly attempt?: ReconciliationAttemptRef;
  /** P5: explicit acceptance record (exact-value + nonce binding). */
  readonly acceptance?: SettlementAcceptance;
}

/**
 * §11 + §23: NOT_SETTLED evidence bundle — strict positive proof.
 *
 * F-002 (external audit Blocker): `scanComplete: true` and
 * `authorizationUsedScanResult: "SCAN_COMPLETE_EMPTY"` may ONLY be written
 * after an actual AuthorizationUsed log scan executed on every independent
 * provider BEFORE the terminal CAS. The optional `authorizationUsedScan`
 * field carries the per-provider scan observations that back the claim, so
 * the bundle is self-evidencing instead of self-asserting.
 */
export interface NotSettledEvidenceBundle {
  readonly authorizer: string;
  readonly nonce: string;
  readonly validBefore: number;
  readonly expiryConfirmedAt: number;
  readonly authorizationStateFalse: true;
  readonly rpcObservations: readonly RpcObservationForNotSettled[];
  readonly scanComplete: boolean;
  readonly authorizationUsedScanResult: "NOT_FOUND" | "SCAN_COMPLETE_EMPTY";
  readonly authorizationUsedScan?: AuthorizationUsedScanSummary;
  /** P5: the reconciliation attempt that produced this verdict (holistis §5.5). */
  readonly attempt?: ReconciliationAttemptRef;
}

/**
 * F-002: Honest per-provider AuthorizationUsed scan observation.
 * `scanned: true` means the provider ACTUALLY executed the log query over
 * [fromBlock, toBlock] — never inferred, never defaulted, never assumed.
 */
export interface AuthorizationUsedScanObservation {
  readonly providerId: string;
  readonly underlyingProvider: string;
  /** true only when this provider executed the full-range log scan */
  readonly scanned: boolean;
  /** event found by this provider; null when the scan ran and found nothing */
  readonly event: { transactionHash: string; blockNumber: number; logIndex: number } | null;
  readonly fromBlock: number;
  readonly toBlock: number;
  /** provider chain head at scan time — freshness witness for the empty result */
  readonly chainHead: number;
  readonly error?: string;
  readonly observedAt: number;
}

/** F-002: Outcome of the multi-provider AuthorizationUsed scan. */
export type AuthorizationUsedScanOutcome =
  | "SCAN_COMPLETE_EMPTY" // every independent provider scanned, none found the event
  | "EVENT_FOUND"         // settlement actually happened — NOT_SETTLED is forbidden
  | "DISAGREEMENT"        // providers disagree — fail closed
  | "INCOMPLETE";         // at least one provider failed to scan — fail closed

/** F-002: Scan summary persisted inside NotSettledEvidenceBundle. */
export interface AuthorizationUsedScanSummary {
  readonly outcome: AuthorizationUsedScanOutcome;
  readonly observations: readonly AuthorizationUsedScanObservation[];
}

/**
 * §14-15: Individual RPC observation for NOT_SETTLED proof.
 */
export interface RpcObservationForNotSettled {
  readonly providerId: string;       // e.g., "alchemy-base-sepolia"
  readonly underlyingProvider: string; // e.g., "alchemy" — for independence check
  readonly observedAt: number;
  readonly blockNumber: number;
  readonly chainHead: number;
  readonly authorizationState: false; // must be false for NOT_SETTLED
  readonly stalenessBlocks: number;   // chainHead - blockNumber
  readonly error?: string;
}

/**
 * §14-15: RPC provider configuration with independence tracking.
 */
export interface RpcProviderConfig {
  readonly providerId: string;
  readonly underlyingProvider: string; // "alchemy" | "infura" | "ankr" | etc.
  readonly rpcUrl: string;
  readonly maxStalenessBlocks: number; // how many blocks behind is acceptable
  /** Expected EVM chain ID. A provider returning another chain is invalid. */
  readonly chainId?: number;
}

/**
 * §16: Reconciliation schedule configuration.
 */
export interface ReconciliationScheduleConfig {
  readonly probes: readonly number[]; // delays in ms: [2000, 10000, 30000, 120000]
  readonly periodicIntervalMs: number; // after initial probes: retry interval
  readonly safetyBufferAfterExpiryMs: number; // e.g., 120000 (2 min after validBefore)
}

export const DEFAULT_RECONCILIATION_SCHEDULE: ReconciliationScheduleConfig = {
  probes: [2_000, 10_000, 30_000, 120_000] as const,
  periodicIntervalMs: 60_000,
  safetyBufferAfterExpiryMs: 120_000,
};

/**
 * §24: Confirmation/finality policy.
 */
export interface FinalityPolicy {
  readonly requiredConfirmations: number;
  readonly reorgIncidentThreshold: number; // if reorg depth exceeds this → INCIDENT
}

export const DEFAULT_FINALITY_POLICY: FinalityPolicy = {
  requiredConfirmations: 12,
  reorgIncidentThreshold: 6,
};

// ---------------------------------------------------------------------------
// Legacy aliases for backward compatibility with Phases 2.1-2.4
// ---------------------------------------------------------------------------

/** @deprecated Use SettlementState instead */

/** @deprecated Use DurablePaymentIntent instead */

export type NonceStatus =
  | "RESERVED"
  | "SIGNED"
  | "SUBMITTED"
  | "SETTLED";

export interface NonceRecord {
  readonly nonce: string;
  readonly operationId: string;
  status: NonceStatus;
  payer: string;
  createdAt: number;
  updatedAt: number;
}

export interface DurableEvidenceStore {
  append(record: EvidenceRecord): Promise<void>;
  getOperation(operationId: string): Promise<Operation | null>;
  saveOperation(operation: Operation): Promise<void>;
  getEvidence(operationId: string): Promise<EvidenceRecord[]>;
  getOperationsByStatus(status: OperationStatus): Promise<Operation[]>;
  createPaymentIntent(intent: DurablePaymentIntent): Promise<void>;
  getPaymentIntentByOperationId(operationId: string): Promise<DurablePaymentIntent | null>;
  getPaymentIntentByRequestId?(requestId: string): Promise<DurablePaymentIntent | null>;
  /** R0 repair: optional scanner for PostSettlementEngine.ensureExecutionObligations().
   *  Returns SETTLED intents that have no durable EXECUTION obligation. */
  getSettledIntentsWithoutObligation?(limit?: number): Promise<DurablePaymentIntent[]>;
  updatePaymentIntentAuthorization?: (
    paymentIntentId: string,
    fields: Pick<DurablePaymentIntent, "paymentPayload" | "paymentPayloadHash">,
  ) => Promise<void>;
  updatePaymentIntentStatus(
    intentId: string,
    status: SettlementState,
    extra?: Partial<Pick<DurablePaymentIntent, "txHash" | "facilitatorHttpStatus" | "facilitatorResponseBody" | "errorReason">>,
  ): Promise<void>;
  /**
   * F-108/F-109 (external audit 2026-10-26, Major + Minor): CAS-guarded
   * ATOMIC payment-intent authorization. Replaces the racy
   * updatePaymentIntentAuthorization() + updatePaymentIntentStatus() pair
   * whose two blind writes allowed (a) a concurrent Stage B caller to
   * silently OVERWRITE the signed payload (last-writer-wins after a
   * TOCTOU on PENDING_SIGNATURE) and (b) a blind status write to REGRESS an
   * intent a concurrent submission had already advanced (SUBMITTING →
   * AUTHORIZED), re-opening the submission window. One conditional statement
   * binds payload + AUTHORIZED atomically; the blind pair is legacy-only.
   *
   * Contract (mirrored by every implementation):
   *   true   — this call performed the PENDING_SIGNATURE → AUTHORIZED
   *            transition and durably bound the payload;
   *   false  — CAS lost BUT the intent already carries the IDENTICAL
   *            payload hash (idempotent concurrent replay; never an error —
   *            the concurrent winner owns the pipeline);
   *   throws INTENT_NOT_FOUND                      — no such intent;
   *   throws PAYMENT_INTENT_AUTHORIZATION_CONFLICT — a DIFFERENT payload is
   *            durably bound (or the intent is terminal with a different
   *            payload). Callers MUST fail closed: the payload is never
   *            overwritten.
   */
  authorizePaymentIntent?(
    paymentIntentId: string,
    fields: Pick<DurablePaymentIntent, "paymentPayload" | "paymentPayloadHash">,
    expectedState?: SettlementState,
  ): Promise<boolean>;
  reserveNonce(nonce: string, operationId: string, payer: string): Promise<void>;
  getNonce(nonce: string): Promise<NonceRecord | null>;
  markNonceSigned(nonce: string): Promise<void>;
  markNonceSubmitted(nonce: string): Promise<void>;
  markNonceSettled(nonce: string): Promise<void>;
  createIntentWithNonce(intent: DurablePaymentIntent, payer: string): Promise<void>;

  // P2 (ecosystem research 2026-11-10): quote ledger for cross-operation
  // price-drift detection. OPTIONAL: stores without these methods silently
  // skip the cross-operation defense (policy.expectedPrice remains the
  // primary binding); PostgresExecutionStore implements both.
  getQuoteLedgerEntry?(quoteKey: string): Promise<QuoteLedgerEntry | null>;
  saveQuoteLedgerEntry?(quoteKey: string, entry: QuoteLedgerEntry): Promise<void>;

  // P0: Atomic terminal transition (CAS)
  compareAndSetState(
    intentId: string,
    expectedState: SettlementState,
    newState: SettlementState,
    extra?: Partial<DurablePaymentIntent>,
  ): Promise<boolean>;

  // P0-1: REQUIRED — atomic transition AUTHORIZED -> SUBMITTING before network I/O
  // No optional chaining allowed. This is a hard contract requirement.
  transitionToSubmitting(paymentIntentId: string): Promise<boolean>;

  // P0-1: REQUIRED — record facilitator response atomically (SUBMITTING -> next state)
  recordSubmissionResult(
    paymentIntentId: string,
    newState: SettlementState,
    txHash?: string,
    facilitatorHttpStatus?: number,
    facilitatorResponseBody?: unknown,
  ): Promise<boolean>;

  // P0-6: REQUIRED — lookup by paymentIntentId (not just operationId)
  getPaymentIntentById(paymentIntentId: string): Promise<DurablePaymentIntent | null>;

  // P0-6: REQUIRED — find all non-terminal intents for batch reconciliation
  getNonTerminalIntents(): Promise<DurablePaymentIntent[]>;

  // P0: Economic safety guard
  canCreateNewPayment(operationId: string): Promise<boolean>;

  // P0: Reconciliation observations
  appendReconciliationObservation(observation: ReconciliationObservation): Promise<void>;
  getReconciliationObservations(paymentIntentId: string): Promise<ReconciliationObservation[]>;

  // P0: Evidence bundles
  saveSettledEvidenceBundle(intentId: string, bundle: SettledEvidenceBundle): Promise<void>;
  saveNotSettledEvidenceBundle(intentId: string, bundle: NotSettledEvidenceBundle): Promise<void>;

  // B8-001: Durable idempotency lookup
  getOperationByClientAndRequestId(clientId: string, requestId: string): Promise<Operation | null>;
  // R7-B5b: optional client scoping — request ids are unique per CLIENT only
  // (migration 0006: unique (client_id, request_id)).
  getOperationByRequestId?(requestId: string, clientId?: string): Promise<Operation | null>;

  // B.3-B2-FIX: Reconciliation job lifecycle (lease-safe atomic operations)
  createReconciliationJob(paymentIntentId: string, nextProbeAt: Date): Promise<string>;
  // R7-C2: optional batch limit — the worker's configured batchSize must
  // actually bound the poll; stores default to their own sane LIMIT.
  getDueReconciliationJobs(limit?: number): Promise<Array<{ jobId: string; paymentIntentId: string; probeCount: number }>>;
  claimReconciliationJob(jobId: string, workerId: string, lockDurationMs: number): Promise<boolean>;
  // R7-C2: direct read-back of a claimed job (a freshly claimed RUNNING job
  // is never in the due set — the old due-list re-read always missed).
  getReconciliationJobById?(jobId: string): Promise<{ jobId: string; paymentIntentId: string; probeCount: number; status: string } | null>;
  completeReconciliationJob(jobId: string, workerId: string): Promise<boolean>;
  rescheduleReconciliationJob(jobId: string, workerId: string, nextProbeAt: Date): Promise<boolean>;
  failReconciliationJob(jobId: string, workerId: string, error: string): Promise<boolean>;

  // B.3-B2-WIRING: Sync canonical probe count from job to DPI before reconcile
  updatePaymentIntentProbeCount(paymentIntentId: string, probeCount: number): Promise<void>;
}

// ============================================================================
// ATOMIC SETTLEMENT → EXECUTION HANDOFF CONTRACT (R2.1-FIX-5)
// ============================================================================


// ============================================================================
// PAYMENT SUBMISSION STORE INTERFACE (P0 - no as any, no optional methods)
// ============================================================================

/**
 * Explicit contract for payment submission safety transitions.
 * All methods are REQUIRED. No optional chaining. No as any.
 * Implementations MUST provide atomic DB-level guarantees.
 */
export interface PaymentSubmissionStore extends DurableEvidenceStore {
  /** P0-1: Atomically transition AUTHORIZED -> SUBMITTING before network I/O */
  transitionToSubmitting(paymentIntentId: string): Promise<boolean>;

  /** P0-1: Record facilitator response result after network I/O */
  recordSubmissionResult(
    paymentIntentId: string,
    newState: SettlementState,
    txHash?: string,
    facilitatorHttpStatus?: number,
    facilitatorResponseBody?: unknown,
  ): Promise<boolean>;

  /** P0-6: Find all non-terminal intents for batch reconciliation */
  getNonTerminalIntents(): Promise<DurablePaymentIntent[]>;

  /** Lookup by paymentIntentId (not operationId) */
  getPaymentIntentById(paymentIntentId: string): Promise<DurablePaymentIntent | null>;
}

