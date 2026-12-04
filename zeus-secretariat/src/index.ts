/**
 * Zeus Secretariat V0
 * 
 * Independent implementation with its own architecture and state machine.
 * Reuses proven x402 implementation patterns where useful, but does not import
 * Syra's architecture, dependencies, retry semantics, or economic assumptions.
 */

// Core types
export * from './core/types.js';
export { allowNewPayment } from './core/types.js';

// Payment signer boundary (Phase 2.1)
export type { PaymentSigner } from './core/payment-signer.js';
export type {
  PaymentAuthorizationRequest,
  PaymentSignatureResult,
  SignedPaymentAuthorization,
  PaymentAuthorizationState,
  NonceGenerator,
  NonceRegistry,
} from './core/payment-types.js';
export {
  PaymentSigningError,
  NonceAlreadyUsedError,
  SignerBindingError,
  InvalidAuthorizationError,
  SignatureUnknownError,
  PolicyNotValidatedError,
} from './core/payment-errors.js';
export {
  CryptoNonceGenerator,
  InMemoryNonceRegistry,
  deriveDeterministicNonce,
  NONCE_DERIVATION_DOMAIN,
} from './core/nonce-generator.js';
export type { DeterministicNonceInput } from './core/nonce-generator.js';

// State machine
export * from './core/state-machine.js';
export * from './core/eip3009-verifier.js';

// Evidence store
export * from './store/index.js';

// Adapters
export * from './adapters/index.js';

// Post-settlement execution engine (canonical V0 seller execution lifecycle)
export { PostSettlementEngine, InMemoryExecutionStore } from './core/post-settlement-engine.js';
export type { ExecutionAttempt, RecoveryJob, RecoveryJobType, RecoveryJobStatus, PostSettlementConfig, ExecutionStore, ExecutionObligationStatus, AtomicSettlementHandoff } from './core/post-settlement-engine.js';

// Seller execution adapter (HTTP implementation)
export { HttpSellerExecutionAdapter, MockSellerExecutionAdapter } from './adapters/seller-execution-adapter.js';
export type { SellerExecutionAdapter, SellerExecutionRequest, SellerExecutionResult } from './adapters/seller-execution-adapter.js';

// Reconciliation engine (B.3-A: canonical settlement verification)
export { ReconciliationEngine } from './core/reconciliation-engine.js';
export type { ReconciliationOutcome } from './core/reconciliation-engine.js';
// ReconciliationScheduleConfig and FinalityPolicy are exported from ./core/types

// Reconciliation worker (B.3-B2: durable polling worker)
export { ReconciliationWorker } from './core/reconciliation-worker.js';
export type { ReconciliationWorkerConfig } from './core/reconciliation-worker.js';

// A1 repair: production execution worker + FSM feedback for execution results
export { ExecutionWorker } from './core/execution-worker.js';
export type { ExecutionWorkerConfig } from './core/execution-worker.js';
export { ExecutionFeedbackService, planExecutionTransitions } from './core/execution-feedback-service.js';
export type { OperationPersistence } from './core/execution-feedback-service.js';

// R9-A1: standard x402 v2 client transport (third-party sellers)
export { StandardX402Transport, parsePaymentResponseHeader, isStandardPaidCallRecord, STANDARD_PAID_CALL_MARKER } from './core/standard-x402-transport.js';
export type { StandardTransportConfig, StandardTransportTarget, StandardPaidCallRecord, StandardPaymentReceipt } from './core/standard-x402-transport.js';

// Multi-RPC checker (required by ReconciliationEngine)
export { MultiRpcChecker } from './core/multi-rpc-checker.js';

