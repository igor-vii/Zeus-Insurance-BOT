/**
 * P5 (ecosystem research 2026-11-10): explicit attempt / acceptance fields in
 * evidence bundles — holistis agent-receipt-verify §5.5 "attempt identity":
 * "each of the four evidence layers depends on an attempt identity that none
 * of them defines". Ours now does: the bundle carries the reconciliation
 * attempt that produced the verdict, and every observation of that attempt
 * carries the SAME attemptId (the "all paths agree" property pinned by the
 * attempt-identity vectors), plus an explicit acceptance record on SETTLED.
 */

import { ReconciliationEngine } from '../src/core/reconciliation-engine';
import { MockMultiRpcChecker } from '../src/core/multi-rpc-checker';
import { keccak256, toBytes } from 'viem';
import type {
  DurablePaymentIntent,
  NotSettledEvidenceBundle,
  ReconciliationOutcome,
  SettledEvidenceBundle,
} from '../src/core/types';

const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const AUTHORIZATION_USED_TOPIC = keccak256(toBytes('AuthorizationUsed(address,bytes32)'));

const USDC = '0x74b7f16337b8972027f6196a17a631ac6de26d22';
const FROM = '0x' + 'aa'.repeat(20);
const TO = '0x' + 'bb'.repeat(20);
const NONCE = '0x' + 'ab'.repeat(32);

class ReconStoreStub {
  private intents: Map<string, DurablePaymentIntent> = new Map();
  observations: Array<{ attemptId: string; paymentIntentId: string }> = [];
  async append(): Promise<void> {}
  async getOperation(): Promise<null> { return null; }
  async saveOperation(): Promise<void> {}
  async getEvidence(): Promise<unknown[]> { return []; }
  async getOperationsByStatus(): Promise<unknown[]> { return []; }
  async createPaymentIntent(intent: DurablePaymentIntent): Promise<void> {
    this.intents.set(intent.paymentIntentId, { ...intent });
  }
  async getPaymentIntentByOperationId(): Promise<DurablePaymentIntent | null> { return null; }
  async updatePaymentIntentStatus(): Promise<void> {}
  async compareAndSetState(
    intentId: string,
    expectedState: string,
    newState: string,
    extra?: Partial<DurablePaymentIntent>,
  ): Promise<boolean> {
    const intent = this.intents.get(intentId);
    if (!intent || intent.settlementState !== expectedState) return false;
    intent.settlementState = newState as DurablePaymentIntent['settlementState'];
    if (extra) Object.assign(intent, extra);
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
  async appendReconciliationObservation(obs: { attemptId: string; paymentIntentId: string }): Promise<void> {
    this.observations.push({ attemptId: obs.attemptId, paymentIntentId: obs.paymentIntentId });
  }
  async getReconciliationObservations(): Promise<unknown[]> { return []; }
  async saveSettledEvidenceBundle(id: string, bundle: unknown): Promise<void> {
    const intent = this.intents.get(id);
    if (intent) (intent as unknown as { settledEvidenceBundle?: unknown }).settledEvidenceBundle = bundle;
  }
  async saveNotSettledEvidenceBundle(id: string, bundle: unknown): Promise<void> {
    const intent = this.intents.get(id);
    if (intent) (intent as unknown as { notSettledEvidenceBundle?: unknown }).notSettledEvidenceBundle = bundle;
  }
  async transitionToSubmitting(): Promise<boolean> { return false; }
  async recordSubmissionResult(): Promise<boolean> { return false; }
  async getPaymentIntentById(id: string): Promise<DurablePaymentIntent | null> {
    const i = this.intents.get(id);
    return i ? JSON.parse(JSON.stringify(i)) : null;
  }
  async getNonTerminalIntents(): Promise<DurablePaymentIntent[]> { return []; }
}

function pad(a: string): string {
  return '0x' + a.slice(2).toLowerCase().padStart(64, '0');
}

function makeIntent(txHash?: string): DurablePaymentIntent {
  const now = Math.floor(Date.now() / 1000);
  return {
    paymentIntentId: 'pi-p5',
    operationId: 'op-p5',
    authorizer: FROM,
    payTo: TO,
    value: '1000000',
    asset: USDC,
    network: 'eip155:196',
    nonce: NONCE,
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

describe('P5: attempt identity + acceptance in evidence bundles', () => {
  test('SETTLED via txHash: bundle.attempt present; EVERY observation shares the attemptId (all paths agree)', async () => {
    const store = new ReconStoreStub();
    const checker = new MockMultiRpcChecker();
    const engine = new ReconciliationEngine(store as never, checker as never);
    const intent = makeIntent('0xtxp5a');
    await store.createPaymentIntent(intent);
    checker.setTxResult('0xtxp5a', {
      found: true,
      status: 'success',
      blockNumber: 500,
      confirmations: 64,
      logs: [
        {
          address: USDC,
          topics: [TRANSFER_TOPIC, pad(FROM), pad(TO)],
          data: '0x' + (1_000_000n).toString(16).padStart(64, '0'),
          logIndex: 1,
        },
        {
          address: USDC,
          topics: [AUTHORIZATION_USED_TOPIC, pad(FROM), pad(NONCE)],
          data: '0x' + '0'.repeat(64),
          logIndex: 3,
        },
      ],
    } as never);

    const outcome = (await engine.reconcile(intent.paymentIntentId)) as ReconciliationOutcome;
    expect(outcome.status).toBe('SETTLED');
    if (outcome.status !== 'SETTLED') return;
    const bundle = outcome.evidence as SettledEvidenceBundle;

    // Attempt identity (holistis §5.5)
    expect(bundle.attempt).toBeDefined();
    expect(bundle.attempt!.attemptId).toMatch(/^recon-/);
    expect(bundle.attempt!.strategy).toBe('txHash');
    for (const obs of bundle.rpcObservations) {
      expect(obs.attemptId).toBe(bundle.attempt!.attemptId);
    }
    // The durable observation append used the SAME attemptId.
    expect(store.observations.length).toBeGreaterThan(0);
    for (const o of store.observations) {
      expect(o.attemptId).toBe(bundle.attempt!.attemptId);
    }

    // Acceptance record (P3 + nonce binding)
    expect(bundle.acceptance).toBeDefined();
    expect(bundle.acceptance!.expectedValue).toBe('1000000');
    expect(bundle.acceptance!.valueExactMatch).toBe(true);
    expect(bundle.acceptance!.authorizationUsedNonceBound).toBe(true);
    expect(bundle.acceptance!.requirement).toEqual({ payTo: TO, asset: USDC, network: 'eip155:196' });
  });

  test('SETTLED recovered via authorizationState: strategy reports authorizationState', async () => {
    const store = new ReconStoreStub();
    const checker = new MockMultiRpcChecker();
    const engine = new ReconciliationEngine(store as never, checker as never);
    const intent = makeIntent(); // NO txHash → strategy 2 first
    await store.createPaymentIntent(intent);
    checker.setAuthResult(NONCE, true); // §10: authorizationState == true
    checker.setAuthorizationUsedEvent(NONCE, {
      transactionHash: '0xtxp5b',
      blockNumber: 500,
      logIndex: 3,
    } as never);
    checker.setTxResult('0xtxp5b', {
      found: true,
      status: 'success',
      blockNumber: 500,
      confirmations: 64,
      logs: [
        {
          address: USDC,
          topics: [TRANSFER_TOPIC, pad(FROM), pad(TO)],
          data: '0x' + (1_000_000n).toString(16).padStart(64, '0'),
          logIndex: 1,
        },
        {
          address: USDC,
          topics: [AUTHORIZATION_USED_TOPIC, pad(FROM), pad(NONCE)],
          data: '0x' + '0'.repeat(64),
          logIndex: 3,
        },
      ],
    } as never);

    const outcome = (await engine.reconcile(intent.paymentIntentId)) as ReconciliationOutcome;
    expect(outcome.status).toBe('SETTLED');
    if (outcome.status !== 'SETTLED') return;
    const bundle = outcome.evidence as SettledEvidenceBundle;
    expect(bundle.attempt!.strategy).toBe('authorizationState');
    expect(bundle.attempt!.attemptId).toMatch(/^recon-/);
  });

  test('NOT_SETTLED: bundle.attempt present with the authorizationState strategy', async () => {
    const store = new ReconStoreStub();
    const checker = new MockMultiRpcChecker();
    const engine = new ReconciliationEngine(store as never, checker as never);
    const expired = makeIntent();
    expired.validBefore = Math.floor(Date.now() / 1000) - 3600;
    await store.createPaymentIntent(expired);
    checker.setAuthResult(NONCE, false); // unanimous false, block data present

    const outcome = (await engine.reconcile(expired.paymentIntentId)) as ReconciliationOutcome;
    expect(outcome.status).toBe('NOT_SETTLED');
    if (outcome.status !== 'NOT_SETTLED') return;
    const bundle = outcome.evidence as NotSettledEvidenceBundle;
    expect(bundle.attempt).toBeDefined();
    expect(bundle.attempt!.strategy).toBe('authorizationState');
    for (const obs of bundle.rpcObservations) {
      // rpcObservations of the NOT_SETTLED bundle are a different shape but
      // the durable appends still share the attempt identity.
      expect(store.observations.some((o) => o.attemptId === bundle.attempt!.attemptId)).toBe(true);
      break;
    }
  });
});
