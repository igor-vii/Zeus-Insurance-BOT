// Argus live-engine bridges — shared helpers.
//
// The sealed Argus engine (ci-local, bundle v2.1.1) speaks a deterministic
// demo rail: Ed25519-signed canonical payments {challenge_id, nonce, amount,
// resource}, a local facilitator (POST /verify, /settle, GET /receipts/:id)
// and session-scoped fault injection over /admin/inject. The Secretariat
// speaks real x402 v2 (EIP-3009, USDC base-sepolia, mock chain). These
// bridges translate between the two rails so the SEALED engine measures the
// real Secretariat services.
//
// Demo-protocol helpers mirror engine/protocol.mjs (sealed bundle v2.1.1):
// canonical JSON payment signing, base64 wire header. Real-rail helpers are
// the repo's own r6 adversarial E2E primitives (EIP-3009 signing, mock chain).
import { createHash, createPublicKey, generateKeyPairSync, sign as edSign, verify as edVerify } from "node:crypto";

// ---- canonical JSON (same form the engine and the CI packer use) ----------
export function canonical(obj) {
  if (obj === null || typeof obj !== "object" || Array.isArray(obj)) {
    return JSON.stringify(obj) ?? "null";
  }
  const keys = Object.keys(obj).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonical(obj[k])).join(",") + "}";
}

export const DEMO_CHALLENGE_AMOUNT = "10000";
export const DEMO_RESOURCE_PATH = "/resource";
export const DEMO_RESOURCE_TOKEN = "demo-resource-ok";

export function canonicalDemoPayment(p) {
  return JSON.stringify({ amount: p.amount, challenge_id: p.challenge_id, nonce: p.nonce, resource: p.resource });
}

export function createDemoWallet() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    privateKey,
    publicKeyB64: publicKey.export({ type: "spki", format: "der" }).toString("base64"),
  };
}

export function signDemoPayment(privateKey, payment) {
  const sig = edSign(null, Buffer.from(canonicalDemoPayment(payment)), privateKey);
  return Buffer.from(sig).toString("base64");
}

export function buildDemoPayment(wallet, { challenge_id, amount, resource, nonce }) {
  const payment = {
    challenge_id,
    nonce,
    amount: String(amount),
    resource,
    client_pubkey_b64: wallet.publicKeyB64,
    sig_b64: "",
  };
  payment.sig_b64 = signDemoPayment(wallet.privateKey, payment);
  return payment;
}

export function verifyDemoPaymentSignature(payment) {
  try {
    const pub = createPublicKey({
      key: Buffer.from(payment.client_pubkey_b64, "base64"),
      type: "spki",
      format: "der",
    });
    const sig = Buffer.from(payment.sig_b64, "base64");
    return edVerify(null, Buffer.from(canonicalDemoPayment(payment)), pub, sig);
  } catch {
    return false;
  }
}

export function encodeDemoHeader(payment) {
  return Buffer.from(JSON.stringify(payment), "utf8").toString("base64");
}

export function decodeDemoHeader(header) {
  try {
    return JSON.parse(Buffer.from(header, "base64").toString("utf8"));
  } catch {
    return null;
  }
}

// ---- tiny JSON HTTP helpers (no express dependency in the plain bridges) --
export function readBody(req) {
  return new Promise((resolve) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        resolve({});
      }
    });
  });
}

export function sendJson(res, status, obj) {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(obj));
}

export async function fetchJson(url, { method = "GET", headers = {}, body, timeoutMs = 15000 } = {}) {
  const res = await fetch(url, {
    method,
    headers,
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* non-JSON */
  }
  return { status: res.status, body: json, text };
}

export function sha256Hex(data) {
  return createHash("sha256").update(data).digest("hex");
}
