/**
 * P1 (ecosystem research 2026-11-10): DETERMINISTIC nonce derivation.
 *
 * Origin: x402#4367 census + our own A1 deployment reality — a random nonce
 * binds the authorization only to the LOCAL durable nonce registry. If the
 * registry dies with its store (fresh instance, lost volume), nothing
 * prevents a second settlement attempt; the only universal dedup key is the
 * EIP-3009 authorization itself, discoverable via on-chain authorizationState
 * ONLY when the nonce is RE-DERIVABLE from the intent tuple.
 *
 * These tests pin the pure derivation. The call-site wiring (Stage A
 * createPendingPaymentIntent + authorizePayment SigningContext) is covered by
 * typecheck and the live rig; the derivation itself is money-critical and
 * therefore exhaustively pinned here.
 */

import { deriveDeterministicNonce, NONCE_DERIVATION_DOMAIN } from '../src/core/nonce-generator';

const BASE = {
  operationId: 'op-123',
  authorizer: '0xAbCDEF0000000000000000000000000000000001',
  payTo: '0x24f4ACB67e0B1a0aE8B4b9B1bFbB3B2B1B0A9999',
  value: '1000000',
  asset: '0x74b7F16337b8972027F6196A17a631aC6dE26d22',
  network: 'eip155:196',
};

const BYTES32_RE = /^0x[0-9a-f]{64}$/;

describe('P1: deterministic nonce derivation', () => {
  test('format: 0x + 64 hex (bytes32-compatible for EIP-3009)', () => {
    const nonce = deriveDeterministicNonce(BASE);
    expect(nonce).toMatch(BYTES32_RE);
  });

  test('pure function: same tuple → SAME nonce (crash/replica re-derivation)', () => {
    const a = deriveDeterministicNonce(BASE);
    const b = deriveDeterministicNonce({ ...BASE });
    expect(a).toBe(b);
  });

  test('address casing is canonicalized (checksummed == lowercase)', () => {
    const lower = deriveDeterministicNonce({
      ...BASE,
      authorizer: BASE.authorizer.toLowerCase(),
      payTo: BASE.payTo.toLowerCase(),
      asset: BASE.asset.toLowerCase(),
    });
    expect(lower).toBe(deriveDeterministicNonce(BASE));
  });

  test('EVERY tuple member participates (money safety: no accidental collisions)', () => {
    const base = deriveDeterministicNonce(BASE);
    expect(deriveDeterministicNonce({ ...BASE, operationId: 'op-124' })).not.toBe(base);
    expect(deriveDeterministicNonce({ ...BASE, authorizer: '0x' + 'aa'.repeat(20) })).not.toBe(base);
    expect(deriveDeterministicNonce({ ...BASE, payTo: '0x' + 'bb'.repeat(20) })).not.toBe(base);
    expect(deriveDeterministicNonce({ ...BASE, value: '1000001' })).not.toBe(base);
    expect(deriveDeterministicNonce({ ...BASE, asset: '0x' + 'cc'.repeat(20) })).not.toBe(base);
    expect(deriveDeterministicNonce({ ...BASE, network: 'eip155:84532' })).not.toBe(base);
  });

  test('different operations of the same (payer, seller, amount) never share a nonce', () => {
    // The economic-dedup property: identical payment terms on two DIFFERENT
    // operations produce DIFFERENT nonces (operationId is in the tuple), so
    // the ledger never blocks a legitimate second purchase.
    const a = deriveDeterministicNonce(BASE);
    const b = deriveDeterministicNonce({ ...BASE, operationId: 'op-999' });
    expect(a).not.toBe(b);
  });

  test('domain separation: prefix is fixed and the derivation never returns the all-zero nonce', () => {
    expect(NONCE_DERIVATION_DOMAIN).toBe('zeus.nonce.v1');
    const nonce = deriveDeterministicNonce(BASE);
    expect(nonce).not.toBe('0x' + '00'.repeat(32));
  });

  test('idempotent replay: Stage B re-entry derives the nonce the intent already carries', () => {
    // Simulates the A1 crash-window: Stage A persisted an intent with the
    // derived nonce; a restarted process re-derives instead of inventing a
    // new one — the facilitator's authorizationState(nonce) then dedups.
    const stageA = deriveDeterministicNonce(BASE);
    const restarted = deriveDeterministicNonce({ ...BASE });
    expect(restarted).toBe(stageA);
  });
});
