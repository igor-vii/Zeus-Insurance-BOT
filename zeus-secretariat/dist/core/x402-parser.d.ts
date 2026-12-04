/**
 * Zeus Secretariat V0 - x402 Challenge Parser
 *
 * Parses x402 v2 Payment Requirements from HTTP 402 responses.
 * Priority: PAYMENT-REQUIRED header > JSON body.
 */
export interface X402Accept {
    scheme: string;
    network: string;
    asset: string;
    amount: string;
    payTo: string;
    maxTimeoutSeconds?: number;
}
export interface X402Challenge {
    /** Protocol version DECLARED by the seller's 402 (v2 wire carries 2). */
    x402Version?: number;
    accepts: X402Accept[];
    metadata?: Record<string, unknown>;
}
export declare class X402Parser {
    /**
     * The only challenge version this client speaks. A challenge that DECLARES
     * a different version is refused pre-money (fail-closed — the same policy
     * the payload verifier applies to x402Version mismatches, B-BS-05).
     * Challenges without a declared version keep legacy tolerance (the
     * key=value X-Payment-Required form never carried one).
     */
    static readonly SUPPORTED_VERSION = 2;
    /**
     * Version guard (Argus live-engine finding, 2026-12-04 — battery x402-core
     * bs-06 FAIL: the pipeline PAID a challenge declaring version 0 because the
     * parser dropped x402Version on the floor). A declared version != 2 yields
     * an empty accepts list → the discovery layer rejects pre-money exactly as
     * it does for a challenge without usable accepts.
     */
    private static versionGuard;
    /**
     * Parse payment requirements from a 402 Response.
     * Handles both Base64 headers and JSON bodies safely.
     */
    static parseResponse(response: Response): Promise<X402Accept[]>;
    /**
     * R0 repair: parse the legacy key=value challenge header into a canonical
     * X402Accept. Returns null when the header does not carry enough fields.
     */
    static parseLegacyHeader(raw: string): X402Accept | null;
    /**
     * Parse from a pre-fetched JSON object.
     */
    static parseFromJSON(body: unknown): X402Accept[];
}
//# sourceMappingURL=x402-parser.d.ts.map