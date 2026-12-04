/**
 * P6 (ecosystem research 2026-11-10): offer receipts with salted commitments
 * (holistis agent-receipt-verify §5.6 family; conformance ladder levels 0-2).
 *
 * The seller issues a tamper-evident price quote BEFORE the 402 challenge.
 * The buyer pins offer.price as policy.expectedPrice (Secretariat P2) — any
 * price drift between the quote and the challenge now REJECTS the operation
 * instead of silently paying the drifted amount.
 *
 * Lives under src/tests/ (the CI jest roots, R4 BLOCK 8 rig).
 */
import { describe, test, expect } from "@jest/globals";
import {
  OFFER_RECEIPT_SCHEMA,
  OFFER_TTL_MS,
  OfferLedger,
  computeOfferCommitment,
  issueOfferReceipt,
  offerCommitmentPreimage,
  verifyOfferCommitment,
} from "../lib/offer-receipt.js";
import { findOfferRouteConfig } from "../routes/x402.js";

const ROUTE = {
  method: "POST",
  path: "/api/insurance/prepare-buy",
  network: "eip155:196",
  asset: "0x74b7f16337b8972027f6196a17a631ac6de26d22",
  price: "1000",
  payTo: "0x" + "ab".repeat(20),
  maxTimeoutSeconds: 60,
};

describe("P6 offer receipt: issuance", () => {
  test("schema, TTL, salt and commitment are all present", () => {
    const issuedAt = 1_700_000_000_000;
    const offer = issueOfferReceipt(ROUTE, issuedAt);
    expect(offer.schema).toBe(OFFER_RECEIPT_SCHEMA);
    expect(offer.method).toBe("POST");
    expect(offer.path).toBe(ROUTE.path);
    expect(offer.price).toBe("1000");
    expect(offer.issuedAt).toBe(issuedAt);
    expect(offer.expiresAt).toBe(issuedAt + OFFER_TTL_MS);
    expect(offer.salt).toMatch(/^[0-9a-f]{32}$/); // 16 bytes hex
    expect(offer.commitment).toMatch(/^0x[0-9a-f]{64}$/);
  });

  test("commitment is salted: same terms → different commitments", () => {
    const a = issueOfferReceipt(ROUTE, 1_700_000_000_000);
    const b = issueOfferReceipt(ROUTE, 1_700_000_000_000);
    expect(a.salt).not.toBe(b.salt);
    expect(a.commitment).not.toBe(b.commitment);
    expect(offerCommitmentPreimage(a)).toContain('"salt":"');
  });

  test("computeOfferCommitment is deterministic over the canonical preimage", () => {
    const offer = issueOfferReceipt(ROUTE);
    expect(computeOfferCommitment(offer)).toBe(offer.commitment);
  });
});

describe("P6 offer receipt: verification (tamper evidence)", () => {
  test("fresh receipt verifies", () => {
    expect(verifyOfferCommitment(issueOfferReceipt(ROUTE))).toBe(true);
  });

  test("ANY field mutation breaks the commitment", () => {
    const priceTampered = { ...issueOfferReceipt(ROUTE), price: "999999" };
    expect(verifyOfferCommitment(priceTampered)).toBe(false);

    const payToTampered = { ...issueOfferReceipt(ROUTE), payTo: "0x" + "cd".repeat(20) };
    expect(verifyOfferCommitment(payToTampered)).toBe(false);

    const expiryTampered = { ...issueOfferReceipt(ROUTE), expiresAt: 9_999_999_999_999 };
    expect(verifyOfferCommitment(expiryTampered)).toBe(false);

    const saltTampered = { ...issueOfferReceipt(ROUTE), salt: "ff".repeat(16) };
    expect(verifyOfferCommitment(saltTampered)).toBe(false);

    const schemaSwapped = { ...issueOfferReceipt(ROUTE), schema: "other.v1" };
    expect(verifyOfferCommitment(schemaSwapped)).toBe(false);
  });
});

describe("P6 offer ledger", () => {
  test("record/get/sweep/expiry", () => {
    const ledger = new OfferLedger();
    const offer = issueOfferReceipt(ROUTE, 1_700_000_000_000);
    ledger.record(offer);
    expect(ledger.get(offer.offerId)?.offerId).toBe(offer.offerId);
    expect(ledger.get("nope")).toBeNull();
    expect(ledger.sweep(offer.expiresAt - 1)).toBe(0);
    expect(ledger.size).toBe(1);
    expect(ledger.sweep(offer.expiresAt + 1)).toBe(1);
    expect(ledger.size).toBe(0);
  });
});

describe("P6 route resolution (the configured x402 routes)", () => {
  test("configured routes resolve; wrong method does not", () => {
    expect(findOfferRouteConfig("POST", "/api/insurance/prepare-buy")).not.toBeNull();
    expect(findOfferRouteConfig("POST", "/api/escrow/create")).not.toBeNull();
    expect(findOfferRouteConfig("GET", "/api/insurance/prepare-buy")).toBeNull();
    expect(findOfferRouteConfig("POST", "/api/nonexistent")).toBeNull();
  });
});
