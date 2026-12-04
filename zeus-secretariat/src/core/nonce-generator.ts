/**
 * Zeus Secretariat V0 - Crypto Nonce Generator
 * 
 * Generates cryptographically secure nonces for payment authorizations.
 * Format: 0x + 64 hex characters (bytes32-compatible for EIP-3009).
 */

import { NonceGenerator } from './payment-types.js';
import { NonceAlreadyUsedError } from './payment-errors.js';
import { randomBytes } from 'crypto';
import { keccak256, toBytes } from 'viem';

export class CryptoNonceGenerator implements NonceGenerator {
  /**
   * Generate a cryptographically secure nonce.
   * Uses Node.js crypto.randomBytes for security.
   * 
   * @returns 0x-prefixed 64-character hex string (32 bytes)
   */
  generate(): string {
    // Generate 32 random bytes (256 bits)
    const bytes = randomBytes(32);
    
    // Convert to hex and prefix with 0x
    return '0x' + bytes.toString('hex');
  }
}

// ---------------------------------------------------------------------------
// P1 (ecosystem research 2026-11-10): DETERMINISTIC nonce derivation.
//
// Problem (x402#4367 census + our own A1 deployment): a random nonce binds
// the authorization only to the LOCAL durable nonce registry. If the registry
// dies with its store (fresh instance, lost volume, replayed Stage-B payload
// on another replica), nothing on-chain prevents a second settlement attempt
// — the EIP-3009 authorization itself is the only universal dedup key, and
// it is only discoverable when the nonce is RE-DERIVABLE.
//
// Solution: nonce = keccak256(domain | operationId | authorizer | payTo |
// value | asset | network). The nonce becomes a PURE FUNCTION of the intent
// tuple:
//   - crash recovery re-derives the SAME nonce without any store;
//   - two Secretariat instances derive the same nonce for the same intent —
//     the facilitator's on-chain authorizationState check dedups;
//   - different operations differ in operationId, so collisions are
//     cryptographically impossible.
// The nonce was never a secret (it travels inside the signed payload), so
// predictability costs nothing.
// ---------------------------------------------------------------------------

export interface DeterministicNonceInput {
  readonly operationId: string;
  readonly authorizer: string;
  readonly payTo: string;
  readonly value: string;
  readonly asset: string;
  readonly network: string;
}

/** Domain separation — never collide with foreign 32-byte values. */
export const NONCE_DERIVATION_DOMAIN = "zeus.nonce.v1" as const;

/**
 * Derive the EIP-3009 nonce as a pure function of the intent tuple.
 * Canonical form: lowercase addresses, raw value string (as signed),
 * "|"-joined — keccak256 over the UTF-8 bytes.
 */
export function deriveDeterministicNonce(input: DeterministicNonceInput): string {
  const tuple = [
    NONCE_DERIVATION_DOMAIN,
    input.operationId,
    String(input.authorizer || "").toLowerCase(),
    String(input.payTo || "").toLowerCase(),
    String(input.value || ""),
    String(input.asset || "").toLowerCase(),
    String(input.network || "").toLowerCase(),
  ].join("|");
  return keccak256(toBytes(tuple));
}

/**
 * In-memory nonce registry for testing.
 * NOT suitable for production - use persistent storage.
 */
export class InMemoryNonceRegistry {
  private nonceMap: Map<string, string> = new Map();

  async reserveNonce(operationId: string, nonce: string): Promise<void> {
    // R0 repair: throw the CANONICAL NonceAlreadyUsedError from
    // payment-errors.ts. This file previously declared its own duplicate
    // class, so `instanceof` checks (and rejects.toThrow(Class) assertions)
    // against the exported canonical error always failed.
    if (this.nonceMap.has(nonce)) {
      throw new NonceAlreadyUsedError(
        `Nonce ${nonce} already reserved for operation ${this.nonceMap.get(nonce)}`,
        nonce,
      );
    }
    this.nonceMap.set(nonce, operationId);
  }

  async isNonceReserved(nonce: string): Promise<boolean> {
    return this.nonceMap.has(nonce);
  }

  async getOperationForNonce(nonce: string): Promise<string | null> {
    return this.nonceMap.get(nonce) ?? null;
  }

  /**
   * Clear all reserved nonces (for testing only).
   */
  clear(): void {
    this.nonceMap.clear();
  }
}
