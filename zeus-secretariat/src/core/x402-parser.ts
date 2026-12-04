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

export class X402Parser {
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
  private static versionGuard(challenge: X402Challenge): X402Accept[] {
    const declared = (challenge as { x402Version?: unknown }).x402Version;
    if (declared !== undefined && Number(declared) !== X402Parser.SUPPORTED_VERSION) {
      console.warn(
        `x402 challenge declares version ${String(declared)} — client speaks ${X402Parser.SUPPORTED_VERSION}; refusing pre-money`,
      );
      return [];
    }
    if (Array.isArray(challenge.accepts)) {
      return challenge.accepts.filter((a) => a.scheme && a.network && a.amount && a.payTo);
    }
    return [];
  }
  /**
   * Parse payment requirements from a 402 Response.
   * Handles both Base64 headers and JSON bodies safely.
   */
  static async parseResponse(response: Response): Promise<X402Accept[]> {
    // Priority 1: Check for standard x402 header (Base64 encoded JSON)
    const paymentHeader = response.headers.get('PAYMENT-REQUIRED');
    if (paymentHeader) {
      try {
        // F-112 hygiene: atob yields a Latin-1 binary string — non-ASCII
        // (e.g. Cyrillic challenge metadata) would arrive as mojibake and
        // poison JSON.parse or the parsed values. Decode the base64 to raw
        // UTF-8 bytes first, then decode the bytes as UTF-8.
        const binary = atob(paymentHeader);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        const jsonStr = new TextDecoder('utf-8').decode(bytes);
        const challenge: X402Challenge = JSON.parse(jsonStr);
        const accepts = X402Parser.versionGuard(challenge);
        if (accepts.length > 0) {
          return accepts;
        }
        // An empty list after the version guard falls through to the body
        // parse below, which returns [] as well — the discovery layer then
        // rejects the operation pre-money (no usable accepts).
      } catch (e) {
        console.warn('Failed to parse PAYMENT-REQUIRED header', e);
      }
    }

    // Priority 1b (R0 repair): legacy `X-Payment-Required` key=value header
    // ("amount='0.5'; asset='MOCK'; network='mock-network'; payee='seller123'").
    // Sellers and test harnesses in this repository still emit this legacy
    // challenge form; accepting it as a fallback is additive and cannot shadow
    // the standard base64-JSON header above.
    const legacyHeader =
      response.headers.get('X-Payment-Required') ??
      response.headers.get('X-PAYMENT-REQUIRED');
    if (legacyHeader) {
      const legacy = X402Parser.parseLegacyHeader(legacyHeader);
      if (legacy) return [legacy];
    }

    // Priority 2: Check response body (JSON)
    // Note: We assume the response body hasn't been consumed yet or is available.
    try {
      const body = await response.json();
      return this.parseFromJSON(body);
    } catch (e) {
      throw new Error('No valid x402 challenge found in headers or body');
    }
  }

  /**
   * R0 repair: parse the legacy key=value challenge header into a canonical
   * X402Accept. Returns null when the header does not carry enough fields.
   */
  static parseLegacyHeader(raw: string): X402Accept | null {
    const fields: Record<string, string> = {};
    for (const pair of raw.split(';')) {
      const idx = pair.indexOf('=');
      if (idx === -1) continue;
      const key = pair.slice(0, idx).trim().toLowerCase();
      let value = pair.slice(idx + 1).trim();
      // strip surrounding quotes (single or double)
      const q = value.match(/^['"](.*)['"]$/);
      if (q) value = q[1];
      if (key) fields[key] = value;
    }
    const network = fields['network'];
    const asset = fields['asset'];
    const amount = fields['amount'] ?? fields['maxamountrequired'] ?? fields['max-amount-required'];
    const payTo = fields['payee'] ?? fields['payto'];
    if (!network || !amount || !payTo) return null;
    return {
      scheme: 'exact',
      network,
      asset: asset ?? '',
      amount,
      payTo,
    };
  }

  /**
   * Parse from a pre-fetched JSON object.
   */
  static parseFromJSON(body: unknown): X402Accept[] {
    if (!body || typeof body !== 'object') return [];

    return X402Parser.versionGuard(body as X402Challenge);
  }
}
