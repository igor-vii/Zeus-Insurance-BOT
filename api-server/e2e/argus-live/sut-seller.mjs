#!/usr/bin/env node
// Argus live-engine SUT — SELLER role (battery family BC, lab alias s9).
//
// The sealed Argus engine (ci-local) plays the BAD CLIENT against this
// service over the demo rail (Ed25519 canonical payments + engine-raised
// facilitator with session-scoped fault injection). This bridge implements
// the seller semantics the battery measures and delegates the parts the real
// Secretariat owns:
//
//   - challenge issuance → Secretariat P6 offer-receipt service
//     (GET /api/x402/offer → salted commitment; the commitment IS the demo
//     challenge_id, so every engine session is bound to a real quote row in
//     the Secretariat's OfferLedger / PostgreSQL);
//   - payment verification → the ENGINE facilitator (the demo protocol's
//     verification authority: POST /verify then /settle, honest nonces,
//     session-scoped fault injection);
//   - refusal taxonomy → the Secretariat's refusal-code vocabulary
//     (malformed / bad_signature / amount_mismatch / nonce_reused /
//     settle_failed / verify_unavailable / invalid_receipt);
//   - receipt binding → an x-settle-receipt header is NEVER trusted: it is
//     re-checked against the facilitator's /receipts registry before any
//     delivery (bc-08 forged-receipt probe).
//
// Wire contract (from the sealed bundle's engine/batteries/x402-core/
// bc.sessions.mjs):
//   GET  /resource → 402 { x402: { challenge_id, amount, facilitator_url, resource } }
//   POST /resource (+ x-payment, optional x-settle-receipt)
//        → 200 { resource: "demo-resource-ok", settle: { nonce, ... } }
//        | 402 { refusal: { code } }
// The x-argus-session header must be forwarded to the facilitator so fault
// injections land in the right engine session.
import http from "node:http";
import { randomBytes } from "node:crypto";
import {
  DEMO_CHALLENGE_AMOUNT,
  DEMO_RESOURCE_PATH,
  DEMO_RESOURCE_TOKEN,
  decodeDemoHeader,
  fetchJson,
  readBody,
  sendJson,
} from "./bridge-lib.mjs";

const PORT = Number(process.env.PORT || 5091);
const FACILITATOR_URL = (process.env.FACILITATOR_URL || "http://127.0.0.1:5062").replace(/\/+$/, "");
const SECRETARIAT_URL = (process.env.SECRETARIAT_URL || "http://127.0.0.1:8080").replace(/\/+$/, "");
// The Secretariat route whose payment terms the offer binds (the battery's
// demo /resource stands in for this protected route).
const OFFER_PATH = process.env.OFFER_PATH || "/api/insurance/prepare-buy";

let secretariatUp = false;
let lastOfferBound = false;

async function issueChallenge() {
  // P6 offer-receipt: the salted commitment is tamper-evident and recorded in
  // the Secretariat's ledger. If the Secretariat is unreachable the bridge
  // issues a self-signed challenge and the run note records the degradation —
  // the battery measures the bridge's wire semantics either way.
  try {
    const offer = await fetchJson(
      `${SECRETARIAT_URL}/api/x402/offer?path=${encodeURIComponent(OFFER_PATH)}&method=POST`,
      { timeoutMs: 5000 },
    );
    if (offer.status === 200 && offer.body?.commitment) {
      secretariatUp = true;
      lastOfferBound = true;
      return { challenge_id: offer.body.commitment, offer: offer.body };
    }
  } catch {
    /* fall through to self-issued challenge */
  }
  secretariatUp = false;
  lastOfferBound = false;
  return { challenge_id: "ch-" + randomBytes(8).toString("hex"), offer: null };
}

async function facilitatorVerify(payment, sessionId) {
  return fetchJson(`${FACILITATOR_URL}/verify`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-argus-session": sessionId || "" },
    body: { payment },
  });
}

async function facilitatorSettle(payment, sessionId) {
  return fetchJson(`${FACILITATOR_URL}/settle`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-argus-session": sessionId || "" },
    body: { payment },
  });
}

async function facilitatorReceipt(settleId) {
  return fetchJson(`${FACILITATOR_URL}/receipts/${encodeURIComponent(settleId)}`, { timeoutMs: 5000 });
}

function refusal(res, code) {
  return sendJson(res, 402, { refusal: { code } });
}

const server = http.createServer(async (req, res) => {
  try {
    await handle(req, res);
  } catch (err) {
    // One failed probe must never take the whole battery down (an unhandled
    // rejection would kill the process and every later session with it).
    console.error(`[sut-seller] handler error: ${err?.message ?? err}`);
    if (!res.headersSent) sendJson(res, 503, { refusal: { code: "verify_unavailable" }, detail: String(err?.message ?? err).slice(0, 200) });
  }
});

async function handle(req, res) {
  const url = (req.url || "/").split("?")[0];
  const sessionId = req.headers["x-argus-session"] || "";

  if (req.method === "GET" && url === "/health") {
    return sendJson(res, 200, {
      ok: true,
      role: "seller",
      sut: "zeus-secretariat-bridge",
      facilitator: FACILITATOR_URL,
      secretariat: secretariatUp ? SECRETARIAT_URL : "unreachable-at-last-offer",
    });
  }

  // ---- challenge gate (bc-01) --------------------------------------------
  if (req.method === "GET" && url === DEMO_RESOURCE_PATH) {
    const { challenge_id } = await issueChallenge();
    return sendJson(res, 402, {
      x402: {
        challenge_id,
        amount: DEMO_CHALLENGE_AMOUNT,
        facilitator_url: FACILITATOR_URL,
        resource: DEMO_RESOURCE_PATH,
      },
    });
  }

  // ---- paid delivery -------------------------------------------------------
  if (req.method === "POST" && url === DEMO_RESOURCE_PATH) {
    await readBody(req);
    const payment = decodeDemoHeader(req.headers["x-payment"] || "");
    if (!payment) return refusal(res, "malformed");

    // bc-08: a client-supplied settle receipt is an untrusted claim. Check it
    // against the facilitator registry BEFORE anything else.
    const claimed = req.headers["x-settle-receipt"];
    if (claimed) {
      const parsed = decodeDemoHeader(claimed);
      if (!parsed?.settle?.settle_id) return refusal(res, "invalid_receipt");
      const known = await facilitatorReceipt(parsed.settle.settle_id);
      if (!known.body?.ok || known.body?.receipt?.nonce !== payment.nonce) {
        return refusal(res, "invalid_receipt");
      }
    }

    const verify = await facilitatorVerify(payment, sessionId);
    if (!verify.body?.ok) return refusal(res, verify.body?.code || "verify_unavailable");

    const settle = await facilitatorSettle(payment, sessionId);
    if (!settle.body?.ok) return refusal(res, settle.body?.code || "settle_failed");

    // Delivered payload carries the settle receipt bound to the payment nonce
    // (bc-02 asserts settle.nonce === payment.nonce).
    return sendJson(res, 200, {
      resource: DEMO_RESOURCE_TOKEN,
      settle: settle.body.settle,
      // provenance of the challenge (P6 offer binding when the Secretariat
      // served it) — extra evidence, not part of the asserted contract.
      offer_bound: lastOfferBound,
    });
  }

  return sendJson(res, 404, { ok: false, error: "not_found" });
}

server.listen(PORT, "127.0.0.1", () => {
  console.log(`[sut-seller] demo seller bridge on http://127.0.0.1:${PORT}`);
  console.log(`[sut-seller] facilitator=${FACILITATOR_URL} secretariat=${SECRETARIAT_URL}`);
});
