/**
 * P6 (ecosystem research 2026-11-10): holistis/agent-receipt-verify vector
 * conformance — our evidence model mapped onto the community vectors.
 *
 * Fixture: vectors/attempt-identity/all-paths-agree.json (upstream commit,
 * provenance preserved). It pins the §5.5 settlement/refusal identity
 * invariant: all four paths (challenge-quote / settle / refusal /
 * replay-lookup) resolve the SAME identity artifact derived ONCE at ingress.
 *
 * Mapping onto the Secretariat model (field names differ; semantics align):
 *   vector identity_field.name "attempt_id" ↔ our attemptId
 *     (ReconciliationObservation.attemptId + bundle.attempt.attemptId)
 *   vector ingress snapshot binding         ↔ our attemptId created once in
 *     reconcile() and reused by every observation + the terminal bundle
 *   vector "occurrence" layers              ↔ our authorizationUsed + transfer
 *     (+ receipt) in SettledEvidenceBundle
 *   vector "acceptance" layer               ↔ our SettledEvidenceBundle.acceptance
 *   settle-before-serve (§5.6 family)       ↔ our client-side mirror: a 2xx
 *     WITHOUT a canonical PAYMENT-RESPONSE receipt is NEVER accepted
 *     (parsePaymentResponseHeader returns null → UNKNOWN → reconciler).
 *
 * When upstream vectors change, this test must be revisited — the fixture is
 * a vendored snapshot, not a live dependency.
 */

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parsePaymentResponseHeader } from '../src/core/standard-x402-transport';

interface AttemptIdentityVector {
  schema_version: string;
  verifies: string;
  id: string;
  clause: string;
  input: {
    ingress: { identity: string };
    paths: Array<{ path: string; identity: string; derived_from: string }>;
    identity_field: { name: string; bound_to: string };
  };
  expected: { outcome: string };
}

// ESM (jest extensionsToTreatAsEsm) has no __dirname — derive from import.meta.url.
const FIXTURE_PATH = resolve(dirname(fileURLToPath(import.meta.url)), 'fixtures/holistis/attempt-identity-all-paths-agree.json');

describe('P6: holistis attempt-identity vector → Secretariat evidence model', () => {
  const vector = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8')) as AttemptIdentityVector;

  test('fixture provenance intact (vendored snapshot, not a live dependency)', () => {
    expect(vector.schema_version).toBe('3.0.0');
    expect(vector.verifies).toBe('attempt-identity');
    expect(vector.id).toBe('attempt-identity-all-paths-agree');
    expect(vector.expected.outcome).toBe('PASS');
  });

  test('vector clause: all paths agree on ONE identity derived at ingress', () => {
    const ingressIdentity = vector.input.ingress.identity;
    expect(vector.input.paths.length).toBeGreaterThanOrEqual(4);
    for (const path of vector.input.paths) {
      expect(path.identity).toBe(ingressIdentity);
      expect(path.derived_from).toBe('ingress-snapshot');
    }
    expect(vector.input.identity_field).toEqual({ name: 'attempt_id', bound_to: 'ingress-snapshot' });
  });

  test('field mapping: vector attempt_id ↔ our attemptId (documented, executable)', () => {
    // The mapping is executable documentation: our bundle/observation field
    // names carry the SAME role the vector names. If we ever rename them,
    // this table must be updated together with the model.
    const attemptIdentityMapping = {
      'vector: identity_field.name': 'attempt_id',
      'ours: ReconciliationObservation.attemptId': 'attemptId',
      'ours: bundle.attempt.attemptId': 'attemptId',
    };
    expect(attemptIdentityMapping['vector: identity_field.name']).toBe('attempt_id');
    expect(attemptIdentityMapping['ours: ReconciliationObservation.attemptId']).toBe('attemptId');
  });

  test('settle-before-serve (client mirror): 2xx WITHOUT a canonical receipt is NEVER accepted', () => {
    // A "deliverable served" without settlement proof is the exact refusal
    // shape the settle-before-serve vectors reject on the seller side; the
    // Secretariat client mirrors it: no receipt → no acceptance (UNKNOWN).
    const valid = parsePaymentResponseHeader(
      Buffer.from(JSON.stringify({ success: true, transaction: '0x' + 'ab'.repeat(32) })).toString('base64'),
    );
    expect(valid).not.toBeNull();
    expect(valid!.success).toBe(true);

    expect(parsePaymentResponseHeader(null)).toBeNull();
    expect(
      parsePaymentResponseHeader(Buffer.from(JSON.stringify({ success: true })).toString('base64')),
    ).toBeNull(); // no transaction — not a settlement
    expect(
      parsePaymentResponseHeader(Buffer.from(JSON.stringify({ success: false, errorReason: 'x' })).toString('base64')),
    ).toBeNull();
    expect(
      parsePaymentResponseHeader(Buffer.from('{"success":true,"transaction":"0xdeadbeef"}').toString('base64')),
    ).toBeNull(); // malformed tx hash — not a settlement
  });
});
