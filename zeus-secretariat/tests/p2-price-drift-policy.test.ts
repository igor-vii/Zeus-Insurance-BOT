/**
 * P2 (ecosystem research 2026-11-10): price binding — expectedPrice + quote
 * ledger (x402#3866 x10-overcharge family; PR #3922/#3920 expected-amount
 * pre-sign control is the upstream analog).
 *
 * maxPrice alone is a CEILING. A seller can drift the 402 amount BETWEEN
 * operations and still pass a ceiling check. evaluatePriceBinding pins the
 * exact price two ways, both fail closed. Pure logic is extracted in
 * src/core/price-binding.ts; validatePolicy delegates to it.
 */

import { comparePriceStrings, evaluatePriceBinding } from '../src/core/price-binding';
import type { PaymentPolicy, PaymentRequirement, QuoteLedgerEntry } from '../src/core/types';

function policy(overrides: Partial<PaymentPolicy> = {}): PaymentPolicy {
  return {
    maxPrice: '100000000',
    allowedNetworks: ['eip155:196'],
    allowedAssets: ['USDC'],
    authorizationMode: 'policy-bound',
    ...overrides,
  } as PaymentPolicy;
}

function requirement(amount: string): PaymentRequirement {
  return { amount, asset: 'USDC', network: 'eip155:196', payee: '0xseller' };
}

function ledgerEntry(amount: string, overrides: Partial<QuoteLedgerEntry> = {}): QuoteLedgerEntry {
  return {
    quoteKey: 'POST https://seller.example/api',
    method: 'POST',
    target: 'https://seller.example/api',
    amount,
    network: 'eip155:196',
    asset: 'USDC',
    payTo: '0xseller',
    seenAt: 1_700_000_000_000,
    operationId: 'op-previous',
    ...overrides,
  };
}

describe('P2: comparePriceStrings unit discipline (F-08 inheritance)', () => {
  test('int vs int — exact magnitudes', () => {
    expect(comparePriceStrings('1000', '1000')).toBe('equal');
    expect(comparePriceStrings('1000', '1001')).toBe('differ');
  });

  test('decimal vs decimal — exact scaled comparison, no float math', () => {
    expect(comparePriceStrings('1.5', '1.50')).toBe('equal');
    expect(comparePriceStrings('1.25', '1.250')).toBe('equal');
    expect(comparePriceStrings('1.25', '1.26')).toBe('differ');
  });

  test('mixed units — INCOMPARABLE (fail closed, never a silent pass)', () => {
    expect(comparePriceStrings('1000', '1.0')).toBe('incomparable');
    expect(comparePriceStrings('1.0', '1000')).toBe('incomparable');
  });
});

describe('P2: expectedPrice binding', () => {
  test('exact match → allowed, bound by expectedPrice', () => {
    const verdict = evaluatePriceBinding({
      policy: policy({ expectedPrice: '1000' }),
      requirement: requirement('1000'),
      ledgerEntry: null,
      ledgerSupported: false,
    });
    expect(verdict.allowed).toBe(true);
    if (verdict.allowed) expect(verdict.boundBy).toBe('expectedPrice');
  });

  test('drift under the ceiling → REJECTED (the x402#3866 attack shape)', () => {
    // maxPrice = 1e8: the drift to 5000 (5x) passes ANY ceiling check.
    const verdict = evaluatePriceBinding({
      policy: policy({ expectedPrice: '1000' }),
      requirement: requirement('5000'),
      ledgerEntry: null,
      ledgerSupported: false,
    });
    expect(verdict.allowed).toBe(false);
    if (!verdict.allowed) {
      expect(verdict.evidence.reason).toContain('PRICE_DRIFT');
      expect(verdict.evidence.required).toBe('5000');
      expect(verdict.evidence.expected).toBe('1000');
    }
  });

  test('mixed-unit drift → REJECTED as incomparable (fail closed)', () => {
    const verdict = evaluatePriceBinding({
      policy: policy({ expectedPrice: '1000' }),
      requirement: requirement('0.001'),
      ledgerEntry: null,
      ledgerSupported: false,
    });
    expect(verdict.allowed).toBe(false);
    if (!verdict.allowed) expect(verdict.evidence.reason).toContain('INCOMPARABLE_UNITS');
  });
});

describe('P2: quote ledger (cross-operation drift)', () => {
  test('same price as previous observation → allowed, bound by quoteLedger', () => {
    const verdict = evaluatePriceBinding({
      policy: policy(),
      requirement: requirement('1000'),
      ledgerEntry: ledgerEntry('1000'),
      ledgerSupported: true,
    });
    expect(verdict.allowed).toBe(true);
    if (verdict.allowed) expect(verdict.boundBy).toBe('quoteLedger');
  });

  test('price changed since the previous operation → REJECTED even under the ceiling', () => {
    const verdict = evaluatePriceBinding({
      policy: policy(), // NO expectedPrice — ceiling only; the ledger is the only binding
      requirement: requirement('5000'),
      ledgerEntry: ledgerEntry('1000'),
      ledgerSupported: true,
    });
    expect(verdict.allowed).toBe(false);
    if (!verdict.allowed) {
      expect(verdict.evidence.reason).toContain('QUOTE_DRIFT_DETECTED');
      expect(verdict.evidence.previousAmount).toBe('1000');
      expect(verdict.evidence.currentAmount).toBe('5000');
    }
  });

  test('unit convention flip since the previous operation → REJECTED (incomparable)', () => {
    const verdict = evaluatePriceBinding({
      policy: policy(),
      requirement: requirement('0.001'),
      ledgerEntry: ledgerEntry('1000'),
      ledgerSupported: true,
    });
    expect(verdict.allowed).toBe(false);
  });

  test('first operation on a route (no prior observation) → allowed, honestly labeled maxPriceOnly', () => {
    const verdict = evaluatePriceBinding({
      policy: policy(),
      requirement: requirement('1000'),
      ledgerEntry: null,
      ledgerSupported: true,
    });
    expect(verdict.allowed).toBe(true);
    if (verdict.allowed) expect(verdict.boundBy).toBe('maxPriceOnly');
  });
});

describe('P2: priority — expectedPrice wins over a (stale) ledger entry', () => {
  test('expectedPrice binding does not consult the ledger', () => {
    const verdict = evaluatePriceBinding({
      policy: policy({ expectedPrice: '1000' }),
      requirement: requirement('1000'),
      ledgerEntry: ledgerEntry('999'), // stale/irrelevant once expectedPrice binds
      ledgerSupported: true,
    });
    expect(verdict.allowed).toBe(true);
    if (verdict.allowed) expect(verdict.boundBy).toBe('expectedPrice');
  });
});
