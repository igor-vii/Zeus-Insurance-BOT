/**
 * P6 (ecosystem research 2026-11-10): offer receipt with a salted commitment.
 *
 * Origin: the holistis/agent-receipt-verify conformance ladder (edition 1,
 * 2026-10-17) and the offer-receipt extension family (x402 PR #3827, §5.6):
 * a seller that QUOTES a price before the 402 challenge gives the buyer an
 * artifact to bind the price with. Level 2 of the ladder = the offer is a
 * signed artifact; this module implements the SALT + COMMITMENT core (§5.6.2
 * semantics, tamper-evident, on-chain-openable later — §5.6.4) without
 * requiring a seller signing key: the commitment hashes the canonical
 * preimage including a fresh 128-bit salt, so the receipt cannot be mutated
 * after issuance without breaking the commitment, and any third party can
 * re-verify the binding from the receipt alone.
 *
 * Consumer contract (the point of the whole exercise):
 *   1. The buyer fetches GET /api/x402/offer?path=... BEFORE paying.
 *   2. The buyer pins offer.price as policy.expectedPrice (Secretariat P2).
 *   3. If the seller's 402 later quotes a DIFFERENT amount, the Secretariat
 *      rejects the operation (PRICE_DRIFT / QUOTE_DRIFT_DETECTED) instead of
 *      silently paying the drifted price (maxPrice alone is only a ceiling —
 *      the x402#3866 x10-overcharge family).
 *
 * Honest scope notes (CONFORMANCE.md level semantics):
 *   - This is NOT a signature (level 2 needs a key-backed artifact) — it is a
 *     tamper-evident commitment, verifiable by anyone holding the receipt.
 *   - The 402 challenge itself does not yet carry an `offer-receipt`
 *     extensions entry (that requires middleware-level extension injection;
 *     tracked as follow-up). The ladder therefore reports level 0 reached,
 *     level 1 not reached — measured, not assumed.
 */
import { randomBytes } from "node:crypto";
import { keccak256, toBytes } from "viem";

export const OFFER_RECEIPT_SCHEMA = "zeus.offer-receipt.v1" as const;

/** Offer validity window (ms) — the price quote, not the authorization. */
export const OFFER_TTL_MS = 10 * 60 * 1000;

export interface OfferReceipt {
  readonly schema: typeof OFFER_RECEIPT_SCHEMA;
  readonly offerId: string;
  readonly method: string;
  readonly path: string;
  readonly network: string;
  readonly asset: string;
  /** Price in ATOMIC units (the same string the 402 will carry). */
  readonly price: string;
  readonly payTo: string;
  readonly maxTimeoutSeconds: number;
  readonly issuedAt: number;
  readonly expiresAt: number;
  /** 16 random bytes, hex — the salt (§5.6: binds the offer instance). */
  readonly salt: string;
  /** keccak256 over the canonical preimage (includes the salt). */
  readonly commitment: string;
}

export type OfferReceiptDraft = Omit<OfferReceipt, "commitment">;

/**
 * Canonical preimage. Field order IS the definition — JSON.stringify order
 * must match this object literal exactly on issuance AND verification.
 */
export function offerCommitmentPreimage(offer: OfferReceiptDraft): string {
  return JSON.stringify({
    schema: offer.schema,
    offerId: offer.offerId,
    method: offer.method,
    path: offer.path,
    network: offer.network,
    asset: offer.asset,
    price: offer.price,
    payTo: offer.payTo,
    maxTimeoutSeconds: offer.maxTimeoutSeconds,
    issuedAt: offer.issuedAt,
    expiresAt: offer.expiresAt,
    salt: offer.salt,
  });
}

export function computeOfferCommitment(offer: OfferReceiptDraft): string {
  return keccak256(toBytes(offerCommitmentPreimage(offer)));
}

/**
 * Re-verify a received receipt: recompute the commitment over the RECEIVED
 * fields and compare. Any mutation (price, payTo, expiry, salt...) breaks it.
 * Does NOT judge freshness — callers check expiresAt against their own clock.
 */
export function verifyOfferCommitment(receipt: OfferReceipt): boolean {
  if (!receipt || typeof receipt !== "object") return false;
  if (receipt.schema !== OFFER_RECEIPT_SCHEMA) return false;
  try {
    const recomputed = computeOfferCommitment(receipt);
    return recomputed === receipt.commitment;
  } catch {
    return false;
  }
}

export interface OfferRouteInput {
  readonly method: string;
  readonly path: string;
  readonly network: string;
  readonly asset: string;
  readonly price: string;
  readonly payTo: string;
  readonly maxTimeoutSeconds: number;
}

/** Issue a fresh receipt (new id + salt) for a route's payment terms. */
export function issueOfferReceipt(route: OfferRouteInput, nowMs: number = Date.now()): OfferReceipt {
  const offerId = `offer-${nowMs.toString(36)}-${randomBytes(8).toString("hex")}`;
  const draft: OfferReceiptDraft = {
    schema: OFFER_RECEIPT_SCHEMA,
    offerId,
    method: route.method,
    path: route.path,
    network: route.network,
    asset: route.asset,
    price: route.price,
    payTo: route.payTo,
    maxTimeoutSeconds: route.maxTimeoutSeconds,
    issuedAt: nowMs,
    expiresAt: nowMs + OFFER_TTL_MS,
    salt: randomBytes(16).toString("hex"),
  };
  return { ...draft, commitment: computeOfferCommitment(draft) };
}

/**
 * Process-local ledger of issued offers (bounded, swept). The commitment lets
 * the seller later PROVE what it offered (preimage opens to the recorded
 * offer); loss of the ledger on restart is honest degradation — the buyer's
 * copy of the receipt remains self-verifying via verifyOfferCommitment.
 */
export class OfferLedger {
  private readonly offers = new Map<string, OfferReceipt>();

  constructor(private readonly maxEntries: number = 10_000) {}

  record(offer: OfferReceipt): void {
    if (this.offers.size >= this.maxEntries) {
      // Sweep expired first; if still full, drop the oldest insertion.
      this.sweep();
      if (this.offers.size >= this.maxEntries) {
        const oldest = this.offers.keys().next().value;
        if (oldest !== undefined) this.offers.delete(oldest);
      }
    }
    this.offers.set(offer.offerId, offer);
  }

  get(offerId: string): OfferReceipt | null {
    return this.offers.get(offerId) ?? null;
  }

  sweep(nowMs: number = Date.now()): number {
    let removed = 0;
    for (const [id, offer] of this.offers) {
      if (offer.expiresAt <= nowMs) {
        this.offers.delete(id);
        removed += 1;
      }
    }
    return removed;
  }

  get size(): number {
    return this.offers.size;
  }
}
