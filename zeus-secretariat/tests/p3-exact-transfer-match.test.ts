/**
 * P3 (ecosystem research 2026-11-10): EXACT Transfer-value matching.
 *
 * Regression for the §8 matching window: parseTransferLogs previously matched
 * `value >= expectedMinValue`, so in a MULTI-PAYMENT transaction (batched
 * settlements, sweepers — the pattern x402#4367's on-chain census saw in the
 * wild) an UNRELATED larger Transfer to the same (from, to) pair could
 * "prove" our settlement. transferWithAuthorization moves EXACTLY
 * authorization.value — the honest match is equality.
 *
 * Level 1: the pure parser. Level 2: the full ReconciliationEngine path with
 * a multi-payment receipt.
 */

import { parseTransferLogs, ReconciliationEngine } from '../src/core/reconciliation-engine';
import { MockMultiRpcChecker } from '../src/core/multi-rpc-checker';
import { keccak256, toBytes } from 'viem';
import type { DurablePaymentIntent, ReconciliationOutcome } from '../src/core/types';

const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
// Must match the engine's own computation — the parser string-matches topics.
const AUTHORIZATION_USED_TOPIC = keccak256(toBytes('AuthorizationUsed(address,bytes32)'));

const USDC = '0x74b7f16337b8972027f6196a17a631ac6de26d22';
const FROM = '0x' + 'aa'.repeat(20);
const TO = '0x' + 'bb'.repeat(20);
const NONCE_1 = '0x' + 'ab'.repeat(32);
const NONCE_2 = '0x' + 'cd'.repeat(32);

function transferLog(from: string, to: string, value: bigint): Record<string, unknown> {
  const pad = (a: string) => '0x' + a.slice(2).toLowerCase().padStart(64, '0');
  return {
    address: USDC,
    topics: [TRANSFER_TOPIC, pad(from), pad(to)],
    data: '0x' + value.toString(16).padStart(64, '0'),
    logIndex: 0,
  };
}

function authUsedLog(from: string, nonce: string, logIndex: number): Record<string, unknown> {
  const pad = (a: string) => '0x' + a.slice(2).toLowerCase().padStart(64, '0');
  return {
    address: USDC,
    topics: [AUTHORIZATION_USED_TOPIC, pad(from), nonce.toLowerCase().padEnd(66, '0').slice(0, 66)],
    data: '0x' + ''.padStart(64, '0'),
    logIndex,
  };
}

describe('P3: parseTransferLogs — exact value (parser level)', () => {
  test('exact value matches', () => {
    const hit = parseTransferLogs(
      [transferLog(FROM, TO, 1_000_000n)] as never,
      FROM, TO, 1_000_000n, USDC,
    );
    expect(hit).not.toBeNull();
    expect(hit!.value).toBe(1_000_000n);
  });

  test('REGRESSION: a LARGER unrelated transfer no longer "proves" the settlement', () => {
    const hit = parseTransferLogs(
      [transferLog(FROM, TO, 5_000_000n)] as never, // 5x overcharge shape
      FROM, TO, 1_000_000n, USDC,
    );
    expect(hit).toBeNull();
  });

  test('a SMALLER transfer is ignored (unchanged behavior)', () => {
    const hit = parseTransferLogs(
      [transferLog(FROM, TO, 999n)] as never,
      FROM, TO, 1_000_000n, USDC,
    );
    expect(hit).toBeNull();
  });

  test('order-independence: unrelated bigger transfer first, exact transfer still found', () => {
    const hit = parseTransferLogs(
      [
        transferLog(FROM, TO, 42_000_000n), // someone else's / batched payment
        transferLog(FROM, '0x' + 'cc'.repeat(20), 1_000_000n), // same from, other payee
        transferLog(FROM, TO, 1_000_000n), // OURS
      ] as never,
      FROM, TO, 1_000_000n, USDC,
    );
    expect(hit).not.toBeNull();
    expect(hit!.value).toBe(1_000_000n);
    expect(hit!.to).toBe(TO);
  });

  test('wrong from/to/token are ignored (unchanged behavior)', () => {
    expect(parseTransferLogs([transferLog('0x' + '11'.repeat(20), TO, 1_000_000n)] as never, FROM, TO, 1_000_000n, USDC)).toBeNull();
    expect(parseTransferLogs([transferLog(FROM, '0x' + '22'.repeat(20), 1_000_000n)] as never, FROM, TO, 1_000_000n, USDC)).toBeNull();
    expect(parseTransferLogs([transferLog(FROM, TO, 1_000_000n)] as never, FROM, TO, 1_000_000n, '0x' + '33'.repeat(20))).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Level 2: engine-level with a multi-payment receipt
// ---------------------------------------------------------------------------

class ReconStoreStub {
  private intents: Map<string, DurablePaymentIntent> = new Map();
  async append(): Promise<void> {}
  async getOperation(): Promise<null> { return null; }
  async saveOperation(): Promise<void> {}
  async getEvidence(): Promise<unknown[]> { return []; }
  async getOperationsByStatus(): Promise<unknown[]> { return []; }
  async createPaymentIntent(intent: DurablePaymentIntent): Promise<void> {
    this.intents.set(intent.paymentIntentId, { ...intent });
  }
  async getPaymentIntentByOperationId(opId: string): Promise<DurablePaymentIntent | null> {
    for (const i of this.intents.values()) if (i.operationId === opId) return { ...i };
    return null;
  }
  async updatePaymentIntentStatus(): Promise<void> {}
  async compareAndSetState(intentId: string, expectedState: string, newState: string): Promise<boolean> {
    const intent = this.intents.get(intentId);
    if (!intent || intent.settlementState !== expectedState) return false;
    intent.settlementState = newState as DurablePaymentIntent['settlementState'];
    intent.updatedAt = Date.now();
    return true;
  }
  async canCreateNewPayment(): Promise<boolean> { return true; }
  async reserveNonce(): Promise<void> {}
  async getNonce(): Promise<null> { return null; }
  async markNonceSigned(): Promise<void> {}
  async markNonceSubmitted(): Promise<void> {}
  async markNonceSettled(): Promise<void> {}
  async createIntentWithNonce(): Promise<void> {}
  async appendReconciliationObservation(): Promise<void> {}
  async getReconciliationObservations(): Promise<unknown[]> { return []; }
  async saveSettledEvidenceBundle(id: string, bundle: unknown): Promise<void> {
    const intent = this.intents.get(id);
    if (intent) (intent as unknown as { settledEvidenceBundle?: unknown }).settledEvidenceBundle = bundle;
  }
  async saveNotSettledEvidenceBundle(): Promise<void> {}
  async transitionToSubmitting(id: string): Promise<boolean> {
    return this.compareAndSetState(id, 'AUTHORIZED', 'SUBMITTING');
  }
  async recordSubmissionResult(id: string, newState: string, txHash?: string): Promise<boolean> {
    const intent = this.intents.get(id);
    if (!intent || intent.settlementState !== 'SUBMITTING') return false;
    intent.settlementState = newState as DurablePaymentIntent['settlementState'];
    if (txHash) intent.txHash = txHash;
    return true;
  }
  async getPaymentIntentById(id: string): Promise<DurablePaymentIntent | null> {
    const i = this.intents.get(id);
    return i ? JSON.parse(JSON.stringify(i)) : null;
  }
  async getNonTerminalIntents(): Promise<DurablePaymentIntent[]> { return []; }
}

function makeIntent(nonce: string, txHash?: string): DurablePaymentIntent {
  const now = Math.floor(Date.now() / 1000);
  return {
    paymentIntentId: `pi-${nonce.slice(2, 10)}`,
    operationId: `op-${nonce.slice(2, 10)}`,
    authorizer: FROM,
    payTo: TO,
    value: '1000000',
    asset: USDC,
    network: 'eip155:196',
    nonce,
    validAfter: now - 3600,
    validBefore: now + 3600,
    paymentPayload: 'base64payload',
    paymentPayloadHash: '0xhash',
    settlementState: 'RECONCILING',
    ...(txHash ? { txHash } : {}),
    createdAt: Date.now(),
    updatedAt: Date.now(),
  } as DurablePaymentIntent;
}

function settledTxReceipt(logs: Array<Record<string, unknown>>, nonce: string) {
  return {
    found: true,
    status: 'success',
    blockNumber: 500,
    confirmations: 64, // >= DEFAULT_FINALITY_POLICY.requiredConfirmations (12)
    logs: [transferLog(FROM, TO, 42_000_000n), ...logs, authUsedLog(FROM, nonce, 3)] as never,
  };
}

describe('P3: ReconciliationEngine with a multi-payment receipt', () => {
  test('SETTLED requires the EXACT transfer among unrelated bigger ones', async () => {
    const store = new ReconStoreStub();
    const checker = new MockMultiRpcChecker();
    const engine = new ReconciliationEngine(store as never, checker as never);
    const intent = makeIntent(NONCE_1, '0xtx1');
    await store.createPaymentIntent(intent);
    checker.setTxResult('0xtx1', settledTxReceipt([transferLog(FROM, TO, 1_000_000n)], NONCE_1) as never);

    const outcome = (await engine.reconcile(intent.paymentIntentId)) as ReconciliationOutcome;
    expect(outcome.status).toBe('SETTLED');
    if (outcome.status === 'SETTLED') {
      expect(outcome.evidence.transfer.value).toBe('1000000');
    }
  });

  test('UNRESOLVED_MANUAL when ONLY an unrelated bigger transfer exists (no overcharge proof)', async () => {
    const store = new ReconStoreStub();
    const checker = new MockMultiRpcChecker();
    const engine = new ReconciliationEngine(store as never, checker as never);
    const intent = makeIntent(NONCE_2, '0xtx2');
    await store.createPaymentIntent(intent);
    // Successful tx that transferred 5x our value to the same payee — under
    // the old `>=` rule this was "SETTLED". Now: no exact match → the engine
    // refuses to fabricate a verdict.
    checker.setTxResult('0xtx2', settledTxReceipt([transferLog(FROM, TO, 5_000_000n)], NONCE_2) as never);

    const outcome = (await engine.reconcile(intent.paymentIntentId)) as ReconciliationOutcome;
    expect(outcome.status).toBe('UNRESOLVED_MANUAL');
  });
});
