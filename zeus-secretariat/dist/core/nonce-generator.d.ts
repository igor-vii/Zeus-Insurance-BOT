/**
 * Zeus Secretariat V0 - Crypto Nonce Generator
 *
 * Generates cryptographically secure nonces for payment authorizations.
 * Format: 0x + 64 hex characters (bytes32-compatible for EIP-3009).
 */
import { NonceGenerator } from './payment-types.js';
export declare class CryptoNonceGenerator implements NonceGenerator {
    /**
     * Generate a cryptographically secure nonce.
     * Uses Node.js crypto.randomBytes for security.
     *
     * @returns 0x-prefixed 64-character hex string (32 bytes)
     */
    generate(): string;
}
export interface DeterministicNonceInput {
    readonly operationId: string;
    readonly authorizer: string;
    readonly payTo: string;
    readonly value: string;
    readonly asset: string;
    readonly network: string;
}
/** Domain separation — never collide with foreign 32-byte values. */
export declare const NONCE_DERIVATION_DOMAIN: "zeus.nonce.v1";
/**
 * Derive the EIP-3009 nonce as a pure function of the intent tuple.
 * Canonical form: lowercase addresses, raw value string (as signed),
 * "|"-joined — keccak256 over the UTF-8 bytes.
 */
export declare function deriveDeterministicNonce(input: DeterministicNonceInput): string;
/**
 * In-memory nonce registry for testing.
 * NOT suitable for production - use persistent storage.
 */
export declare class InMemoryNonceRegistry {
    private nonceMap;
    reserveNonce(operationId: string, nonce: string): Promise<void>;
    isNonceReserved(nonce: string): Promise<boolean>;
    getOperationForNonce(nonce: string): Promise<string | null>;
    /**
     * Clear all reserved nonces (for testing only).
     */
    clear(): void;
}
//# sourceMappingURL=nonce-generator.d.ts.map