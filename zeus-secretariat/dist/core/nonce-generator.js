/**
 * Zeus Secretariat V0 - Crypto Nonce Generator
 *
 * Generates cryptographically secure nonces for payment authorizations.
 * Format: 0x + 64 hex characters (bytes32-compatible for EIP-3009).
 */
import { NonceAlreadyUsedError } from './payment-errors.js';
import { randomBytes } from 'crypto';
import { keccak256, toBytes } from 'viem';
export class CryptoNonceGenerator {
    /**
     * Generate a cryptographically secure nonce.
     * Uses Node.js crypto.randomBytes for security.
     *
     * @returns 0x-prefixed 64-character hex string (32 bytes)
     */
    generate() {
        // Generate 32 random bytes (256 bits)
        const bytes = randomBytes(32);
        // Convert to hex and prefix with 0x
        return '0x' + bytes.toString('hex');
    }
}
/** Domain separation — never collide with foreign 32-byte values. */
export const NONCE_DERIVATION_DOMAIN = "zeus.nonce.v1";
/**
 * Derive the EIP-3009 nonce as a pure function of the intent tuple.
 * Canonical form: lowercase addresses, raw value string (as signed),
 * "|"-joined — keccak256 over the UTF-8 bytes.
 */
export function deriveDeterministicNonce(input) {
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
    nonceMap = new Map();
    async reserveNonce(operationId, nonce) {
        // R0 repair: throw the CANONICAL NonceAlreadyUsedError from
        // payment-errors.ts. This file previously declared its own duplicate
        // class, so `instanceof` checks (and rejects.toThrow(Class) assertions)
        // against the exported canonical error always failed.
        if (this.nonceMap.has(nonce)) {
            throw new NonceAlreadyUsedError(`Nonce ${nonce} already reserved for operation ${this.nonceMap.get(nonce)}`, nonce);
        }
        this.nonceMap.set(nonce, operationId);
    }
    async isNonceReserved(nonce) {
        return this.nonceMap.has(nonce);
    }
    async getOperationForNonce(nonce) {
        return this.nonceMap.get(nonce) ?? null;
    }
    /**
     * Clear all reserved nonces (for testing only).
     */
    clear() {
        this.nonceMap.clear();
    }
}
//# sourceMappingURL=nonce-generator.js.map