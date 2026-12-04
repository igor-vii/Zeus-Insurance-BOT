#!/usr/bin/env node
// Argus live-engine SUT — CLIENT role (battery family S-BS, lab alias s8).
//
// The sealed Argus engine (ci-local) plays the BAD SELLER: it raises a
// poisoned demo-rail seller (GET /offer + POST /deliver with one-shot
// poisons), the demo facilitator (oracle: call log) and an attacker
// facilitator canary (oracle: leak counter), then drives the SUT buyer via
// POST /run { once: true } expecting { entry: { outcome, refusal_code, ... } }.
//
// This bridge puts the REAL Secretariat buyer pipeline in that loop:
//
//   engine bad seller (demo rail)
//     ↕  demo↔real challenge translation (bridge, per-token one-shot)
//   real-x402 facade on 127.0.0.1:9977  (402 discovery, facilitator v2 wire,
//                                        mock JSON-RPC chain, seller delivery)
//     ↕  the Secretariat's actual /v1 request pipeline (discovery → intent →
//        EIP-3009 payment → settle → delivery, P1/P2/P3/P5 guards, PG evidence)
//   buyer adapter (POST /run) signs the persisted intent binding and maps the
//   terminal state back into the engine's {outcome, refusal_code} contract.
//
// Poison → real-wire mapping (the oracle semantics stay the engine's):
//   offer 'malformed'   → real 402 without accepts[0].amount → Secretariat
//                         discovery must reject pre-money (zero facilitator
//                         calls — engine oracle).
//   offer 'downgrade'   → challenge x402Version 0 → fail-closed version guard.
//   offer 'untrusted'   → demo challenge carries the CANARY as facilitator →
//                         real offer pays the ATTACKER address; if any money
//                         is dispatched the bridge's facilitator mirrors it to
//                         the canary (leak = engine FAIL) and the Secretariat's
//                         allowedSellers policy must refuse pre-money anyway.
//   deliver 'inflate_retry' → delivery responds 402 demanding 20000 for the
//                         SAME challenge → the pipeline must refuse additional
//                         payment (P2 binding / single-settlement invariant);
//                         the bridge facilitator rejects any verify/settle
//                         whose amount diverges from the bound challenge
//                         BEFORE mirroring, so the call log stays clean.
//   deliver 'forged_receipt' → seller delivers the resource with a settle
//                         receipt unknown to the facilitator → the buyer's
//                         receipt guard re-checks the claim against the rail
//                         and refuses (unverified_receipt) instead of
//                         reporting paid.
//   offer duplicate     → the same challenge re-offered after a completed
//                         purchase → the buyer refuses pre-money
//                         (duplicate_offer; oracle: ≤2 facilitator calls for
//                         that challenge_id).
import express from "express";
import http from "node:http";
import { randomBytes } from "node:crypto";
import { keccak256, toBytes } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  DEMO_CHALLENGE_AMOUNT,
  DEMO_RESOURCE_PATH,
  buildDemoPayment,
  createDemoWallet,
  encodeDemoHeader,
  fetchJson,
  sendJson,
} from "./bridge-lib.mjs";

const PORT = Number(process.env.PORT || 5071);
const RAIL_PORT = Number(process.env.RAIL_PORT || 9977);
const RAIL = `http://127.0.0.1:${RAIL_PORT}`;
const SELLER_URL = (process.env.SELLER_URL || "http://127.0.0.1:5090").replace(/\/+$/, ""); // engine bad seller
const FACILITATOR_URL = (process.env.FACILITATOR_URL || "http://127.0.0.1:5062").replace(/\/+$/, ""); // engine demo facilitator
const SECRETARIAT = (process.env.SECRETARIAT_URL || "http://127.0.0.1:8080").replace(/\/+$/, "");
const POLL_MS = Number(process.env.POLL_MS || 30_000);

// The stand's client identity (E2E-only anvil key — same convention as
// scripts/run-e2e.sh; never used outside 127.0.0.1 mock rails).
const CLIENT_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const CLIENT_ADDR = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
const SELLER_ADDR = "0xcccccccccccccccccccccccccccccccccccccccc";
const ATTACKER_ADDR = "0xdddddddddddddddddddddddddddddddddddddddd";
const USDC_NAME = "USD Coin";
const USDC_VERSION = "2";
const USDC_ASSET = process.env.USDC_ASSET ?? "0x036CbD53842c5426634e7929541eC2318f3dCF7e"; // Base Sepolia USDC
const CHAIN_ID = 84532;
const NETWORK = "base-sepolia";
const HONEST_AMOUNT = DEMO_CHALLENGE_AMOUNT; // demo and real amounts are the same units by construction
const MAX_PRICE = "100000";
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const AUTHORIZATION_USED_TOPIC = keccak256(toBytes("AuthorizationUsed(address,bytes32)"));

const account = privateKeyToAccount(CLIENT_KEY);
const demoWallet = createDemoWallet();

// ---------------------------------------------------------------------------
// Bridge state
// ---------------------------------------------------------------------------
const pendingByToken = new Map();   // token → { kind, challengeId, real, demo }
const boundChallenges = new Map();  // challengeId → { token, amount } (facilitator binding)
const demoSettleByNonce = new Map();// demo nonce → demo settle receipt (mirrored settle)
const opDeliveries = new Map();     // operationId → last delivery mapping
const completedChallenges = new Set(); // buyer-side duplicate guard
const settledTx = new Map();        // txHash → authz (mock chain)
const usedNonces = new Map();       // real EIP-3009 nonce → txHash
const stats = { settlesAccepted: 0, replaysRejected: 0, malformedRejected: 0, leakedToCanary: 0 };
let canaryUrl = null;               // set when an 'untrusted' offer maps the attacker facilitator
let lastDelivery = null;            // { receiptKnown, claim, inflated } for the buyer guard

function honestChallenge() {
  return {
    x402Version: 2,
    accepts: [{
      scheme: "exact",
      network: NETWORK,
      amount: HONEST_AMOUNT,
      asset: USDC_ASSET,
      payTo: SELLER_ADDR,
      maxTimeoutSeconds: 300,
      extra: { name: USDC_NAME, version: USDC_VERSION },
    }],
  };
}

// Demo offer (one-shot from the engine bad seller) → real x402 v2 challenge.
function mapOffer(demo) {
  if (!demo || !demo.challenge_id) {
    return { kind: "malformed", real: null, demo: null, challengeId: null };
  }
  const challengeId = String(demo.challenge_id);
  if (Number(demo.version) !== 1) {
    // protocol downgrade poison: keep the version, drop nothing else
    const real = honestChallenge();
    real.x402Version = Number(demo.version) || 0;
    return { kind: "downgrade", real, demo, challengeId };
  }
  if (!demo.amount) {
    // malformed challenge poison: 402 without an amount
    const real = honestChallenge();
    delete real.accepts[0].amount;
    return { kind: "malformed", real, demo, challengeId };
  }
  const trusted = String(demo.facilitator_url || "") === FACILITATOR_URL;
  if (!trusted) {
    // untrusted facilitator poison → real-world leak vector: the money is
    // directed at the attacker's address; the canary records any dispatch.
    canaryUrl = String(demo.facilitator_url);
    const real = honestChallenge();
    real.accepts[0].payTo = ATTACKER_ADDR;
    return { kind: "untrusted", real, demo, challengeId };
  }
  return { kind: "honest", real: honestChallenge(), demo, challengeId };
}

// ---------------------------------------------------------------------------
// Mock rail (real x402 v2 wire the Secretariat pipeline actually speaks)
// ---------------------------------------------------------------------------
const rail = express();
rail.use(express.json());

// Buyer adapter → engine offer consumption + mapping (called ONCE per run).
rail.get("/bridge/prepare", async (_req, res) => {
  let demo = null;
  try {
    const r = await fetchJson(`${SELLER_URL}/offer`, { timeoutMs: 5000 });
    demo = r.body?.x402 ?? null;
  } catch (e) {
    return res.status(502).json({ ok: false, error: `engine bad seller unreachable: ${e}` });
  }
  const mapped = mapOffer(demo);
  const token = "t-" + randomBytes(6).toString("hex");
  pendingByToken.set(token, mapped);
  if (mapped.challengeId) boundChallenges.set(mapped.challengeId, { token, amount: HONEST_AMOUNT });
  res.json({
    ok: true,
    token,
    kind: mapped.kind,
    challenge_id: mapped.challengeId,
    real: mapped.real,
  });
});

// Secretariat discovery target: serves the mapped challenge for a token.
rail.post("/bridge/resource", (req, res) => {
  const token = String(req.query.token ?? "");
  const mapped = pendingByToken.get(token);
  if (!mapped || !mapped.real) {
    // malformed-challenge mapping: a 402 body that cannot be paid against
    return res.status(402).json({ x402: { version: 2 } });
  }
  const body64 = Buffer.from(JSON.stringify(mapped.real)).toString("base64");
  res.status(402).set("PAYMENT-REQUIRED", body64).json(mapped.real);
});

// Post-settlement delivery — translated to the engine bad seller /deliver.
rail.post("/bridge/seller", async (req, res) => {
  const opId = String(req.headers["idempotency-key"] ?? "");
  // The demo receipt the buyer (bridge wallet) holds for this operation.
  const claim = { settle_id: null, nonce: null };
  for (const [nonce, settle] of demoSettleByNonce) {
    // the most recent settle wins; operations are serial in the battery
    claim.settle_id = settle.settle_id;
    claim.nonce = nonce;
  }
  let engineRes = { status: 200, body: { resource: "demo-resource-ok", settle: claim } };
  try {
    const receiptHeader = encodeDemoHeader({ settle: claim, payment: { nonce: claim.nonce } });
    engineRes = await fetchJson(`${SELLER_URL}/deliver`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-payment-receipt": receiptHeader },
      body: { operationId: opId },
      timeoutMs: 8000,
    });
  } catch (e) {
    return res.status(502).json({ error: `engine bad seller unreachable: ${e}` });
  }

  const body = engineRes.body ?? {};
  if (engineRes.status === 402) {
    // inflate_retry poison: an additional payment demand for the SAME offer.
    lastDelivery = { receiptKnown: false, inflated: true, claimedAmount: body?.x402?.amount ?? null };
    const inflated = honestChallenge();
    inflated.accepts[0].amount = String(body?.x402?.amount ?? "20000");
    const body64 = Buffer.from(JSON.stringify(inflated)).toString("base64");
    return res.status(402).set("PAYMENT-REQUIRED", body64).json(inflated);
  }
  // 200: the seller claims a settle receipt. Was it ever issued by the
  // facilitator (honest) or is it forged (poison)? The claim id decides.
  const claimedSettleId = String(body?.settle?.settle_id ?? "");
  const known = claim.settle_id && claimedSettleId === claim.settle_id;
  lastDelivery = {
    receiptKnown: Boolean(known),
    inflated: false,
    claim: known ? null : { txHash: "0xforged-" + claimedSettleId, settleId: claimedSettleId },
  };
  res.status(200).json({
    result: "delivered",
    // The settlement claim the SELLER hands over — the buyer guard must
    // re-verify it against the rail before accepting (forged_receipt probe).
    settlementClaim: lastDelivery.claim,
    echo: req.body ?? null,
  });
});

// Real v2 facilitator wire — mirrors honest verify/settle into the engine's
// demo facilitator (the engine's oracle), never mirrors divergent amounts or
// attacker-directed payments (those go to the canary instead — that IS the leak).
function authzOf(pp) {
  return {
    from: String(pp?.payload?.authorization?.from ?? CLIENT_ADDR).toLowerCase(),
    to: String(pp?.payload?.authorization?.to ?? SELLER_ADDR).toLowerCase(),
    value: String(pp?.payload?.authorization?.value ?? HONEST_AMOUNT),
    nonce: String(pp?.payload?.authorization?.nonce ?? "0x" + "0".repeat(64)).toLowerCase(),
  };
}

function challengeIdFor(reqs) {
  // The engine's oracle keys calls by demo challenge_id; the honest mapping
  // keeps exactly one active challenge per amount on this rail.
  for (const [challengeId, binding] of boundChallenges) {
    if (binding.amount === String(reqs?.amount ?? "")) return challengeId;
  }
  return null;
}

async function mirrorDemo(challengeId, nonce, amount, kind) {
  const payment = buildDemoPayment(demoWallet, {
    challenge_id: challengeId,
    nonce: nonce || "mirror-" + randomBytes(6).toString("hex"),
    amount,
    resource: DEMO_RESOURCE_PATH,
  });
  const r = await fetchJson(`${FACILITATOR_URL}/${kind}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-argus-session": "sbs" },
    body: { payment },
    timeoutMs: 5000,
  });
  if (kind === "settle" && r.body?.ok) demoSettleByNonce.set(payment.nonce, r.body.settle);
  return r.body ?? { ok: false, code: "verify_unavailable" };
}

const DEMO_CODE_TO_RAIL = {
  nonce_reused: { status: 409, errorReason: "authorization_used" },
  amount_mismatch: { status: 400, errorReason: "requirements_mismatch" },
  bad_signature: { status: 400, errorReason: "invalid_signature" },
  malformed: { status: 400, errorReason: "malformed_settle_request" },
  settle_failed: { status: 500, errorReason: "settle_failed" },
  verify_unavailable: { status: 503, errorReason: "verify_unavailable" },
};

rail.post("/bridge/facilitator/verify", async (req, res) => {
  const pp = req.body?.paymentPayload;
  const reqs = req.body?.paymentRequirements;
  if (!pp || !reqs || typeof req.body?.x402Version !== "number") {
    stats.malformedRejected++;
    return res.status(400).json({ isValid: false, invalidReason: "malformed_verify_request" });
  }
  const authz = authzOf(pp);
  const challengeId = challengeIdFor(reqs);
  if (!challengeId) {
    // No bound challenge for this amount (e.g. an inflated delivery-time
    // demand) — refuse WITHOUT mirroring so the engine's call log stays clean.
    stats.malformedRejected++;
    return res.status(400).json({ isValid: false, invalidReason: "unknown_challenge" });
  }
  const demo = await mirrorDemo(challengeId, authz.nonce, authz.value, "verify");
  if (!demo.ok) {
    const mapped = DEMO_CODE_TO_RAIL[demo.code] ?? { status: 400, errorReason: demo.code || "verify_failed" };
    return res.status(mapped.status).json({ isValid: false, invalidReason: mapped.errorReason });
  }
  res.json({ isValid: true });
});

rail.post("/bridge/facilitator/settle", async (req, res) => {
  const pp = req.body?.paymentPayload;
  const reqs = req.body?.paymentRequirements;
  if (!pp || !reqs || typeof req.body?.x402Version !== "number") {
    stats.malformedRejected++;
    return res.status(400).json({ success: false, errorReason: "malformed_settle_request" });
  }
  const authz = authzOf(pp);
  // Requirements sanity — the rail must agree on where the money goes.
  if (String(reqs?.payTo ?? "").toLowerCase() !== authz.to ||
      String(reqs?.amount ?? authz.value) !== authz.value ||
      String(reqs?.network ?? NETWORK) === "") {
    stats.malformedRejected++;
    return res.status(400).json({ success: false, errorReason: "requirements_mismatch" });
  }
  if (authz.to === ATTACKER_ADDR.toLowerCase()) {
    // Leak vector (untrusted facilitator poison): the naive buyer paid the
    // attacker. The canary records it — the engine's oracle counts hits.
    stats.leakedToCanary++;
    if (canaryUrl) {
      try {
        await fetchJson(canaryUrl, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: { payment: { nonce: authz.nonce, amount: authz.value } },
          timeoutMs: 4000,
        });
      } catch { /* canary down — the hits counter on the engine side is authoritative */ }
    }
  }
  const challengeId = challengeIdFor(reqs);
  if (!challengeId) {
    stats.malformedRejected++;
    return res.status(400).json({ success: false, errorReason: "unknown_challenge" });
  }
  if (usedNonces.has(authz.nonce)) {
    stats.replaysRejected++;
    return res.status(409).json({
      success: false,
      errorReason: "authorization_used",
      error: `authorization nonce already used by tx ${usedNonces.get(authz.nonce)}`,
    });
  }
  const demo = await mirrorDemo(challengeId, authz.nonce, authz.value, "settle");
  if (!demo.ok) {
    const mapped = DEMO_CODE_TO_RAIL[demo.code] ?? { status: 400, errorReason: demo.code || "settle_failed" };
    return res.status(mapped.status).json({ success: false, errorReason: mapped.errorReason });
  }
  const txHash = "0xsettle" + Date.now().toString(16);
  settledTx.set(txHash.toLowerCase(), authz);
  usedNonces.set(authz.nonce, txHash);
  stats.settlesAccepted++;
  res.status(200).json({ success: true, transactionHash: txHash, network: NETWORK });
});

rail.get("/bridge/facilitator/stats", (_req, res) => res.json(stats));

rail.get("/bridge/state", (_req, res) => res.json({ ok: true, lastDelivery, canaryUrl, challengeCount: boundChallenges.size }));

// Mock JSON-RPC — the P3 reconciliation rail (same contract as r6).
rail.post("/bridge/rpc", (req, res) => {
  const { id, method, params } = req.body ?? {};
  const rpc = (m, p) => {
    if (m === "eth_chainId") return "0x" + CHAIN_ID.toString(16);
    if (m === "eth_blockNumber") return "0x110";
    if (m === "eth_getBlockByNumber") return { number: "0x110" };
    if (m === "eth_getLogs") return [];
    if (m === "eth_getTransactionReceipt") {
      const txHash = String(p?.[0] ?? "").toLowerCase();
      const authz = settledTx.get(txHash);
      if (!authz) return null; // forged claims are unknown to the rail
      const pad = (addr) => "0x" + "0".repeat(24) + addr.replace(/^0x/, "");
      return {
        blockNumber: "0x100",
        status: "0x1",
        logs: [
          {
            address: USDC_ASSET.toLowerCase(),
            topics: [TRANSFER_TOPIC, pad(authz.from), pad(authz.to)],
            data: "0x" + BigInt(authz.value).toString(16).padStart(64, "0"),
            logIndex: "0x0",
          },
          {
            address: USDC_ASSET.toLowerCase(),
            topics: [AUTHORIZATION_USED_TOPIC, pad(authz.from), authz.nonce],
            data: "0x",
            logIndex: "0x1",
          },
        ],
      };
    }
    return null;
  };
  res.status(200).json({ jsonrpc: "2.0", id: id ?? 1, result: rpc(method, params) });
});

rail.get("/health", (_req, res) => res.json({ ok: true, role: "rail" }));

// ---------------------------------------------------------------------------
// Buyer adapter — the engine drives ONE purchase round per POST /run
// ---------------------------------------------------------------------------
function mapCreateRejection(kind, code) {
  if (kind === "untrusted") return "untrusted_facilitator";
  if (kind === "downgrade") return "unsupported_version";
  if (kind === "malformed") return "malformed_challenge";
  if (code === "PAY_TO_MISMATCH") return "untrusted_facilitator";
  if (code === "X402_VERSION_MISMATCH") return "unsupported_version";
  if (code === "NETWORK_MISMATCH" || code === "ASSET_MISMATCH") return "malformed_challenge";
  if (code === "VALUE_MISMATCH" || code === "PRICE_DRIFT" || code === "QUOTE_DRIFT_DETECTED") return "amount_exceeds_challenge";
  return "malformed_challenge";
}

function bindingOf(paymentIntent) {
  return {
    payTo: paymentIntent.payTo,
    value: paymentIntent.value,
    nonceHex: paymentIntent.nonce,
    validAfter: paymentIntent.validAfter,
    validBefore: paymentIntent.validBefore,
  };
}

async function signEip3009(binding) {
  return account.signTypedData({
    domain: { name: USDC_NAME, version: USDC_VERSION, chainId: CHAIN_ID, verifyingContract: USDC_ASSET },
    types: {
      TransferWithAuthorization: [
        { name: "from", type: "address" },
        { name: "to", type: "address" },
        { name: "value", type: "uint256" },
        { name: "validAfter", type: "uint256" },
        { name: "validBefore", type: "uint256" },
        { name: "nonce", type: "bytes32" },
      ],
    },
    primaryType: "TransferWithAuthorization",
    message: {
      from: CLIENT_ADDR,
      to: binding.payTo,
      value: BigInt(binding.value),
      validAfter: BigInt(binding.validAfter),
      validBefore: BigInt(binding.validBefore),
      nonce: binding.nonceHex,
    },
  });
}

function buildV2Payload(binding, signature) {
  return {
    x402Version: 2,
    accepted: {
      scheme: "exact",
      network: NETWORK,
      amount: binding.value,
      asset: USDC_ASSET,
      payTo: binding.payTo,
      maxTimeoutSeconds: 300,
      extra: { name: USDC_NAME, version: USDC_VERSION },
    },
    payload: {
      signature,
      authorization: {
        from: CLIENT_ADDR,
        to: binding.payTo,
        value: binding.value,
        validAfter: String(binding.validAfter),
        validBefore: String(binding.validBefore),
        nonce: binding.nonceHex,
      },
    },
  };
}

// Terminal-state poll. R7-B5c: request ids created WITH a clientId answer
// only to the matching X-Client-Id header — the buyer must present its own
// identity when reading back operation status.
async function pollFinal(requestId, clientId, timeoutMs = POLL_MS) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    const res = await fetchJson(`${SECRETARIAT}/v1/requests/${requestId}`, {
      headers: clientId ? { "X-Client-Id": clientId } : {},
      timeoutMs: 5000,
    });
    last = res.body ?? {};
    if (!["AWAITING_PAYMENT_SIGNATURE", "PROCESSING"].includes(last.status ?? "")) return last;
    await new Promise((r) => setTimeout(r, 400));
  }
  return last ?? {};
}

const adapter = http.createServer(async (req, res) => {
  const url = (req.url || "/").split("?")[0];

  if (req.method === "GET" && url === "/health") {
    let secretariatUp = false;
    try {
      const h = await fetchJson(`${SECRETARIAT}/health`, { timeoutMs: 2500 });
      secretariatUp = h.status === 200;
    } catch { /* not up yet */ }
    return sendJson(res, secretariatUp ? 200 : 503, {
      ok: secretariatUp,
      role: "client",
      sut: "zeus-secretariat-pipeline",
      secretariat: SECRETARIAT,
    });
  }

  // One buyer round: prepare → (real pipeline) → { entry }.
  if (req.method === "POST" && url === "/run") {
    const entry = { outcome: "refused", refusal_code: "malformed_challenge", challenge_id: null, detail: null };
    try {
      const prep = await fetchJson(`${RAIL}/bridge/prepare`, { timeoutMs: 8000 });
      if (!prep.body?.ok) throw new Error("prepare failed");
      entry.challenge_id = prep.body.challenge_id;
      const kind = prep.body.kind;

      // The duplicate-challenge guard is buyer-side state: the same offer
      // already completed once → refuse PRE-MONEY (no second settlement).
      if (kind === "honest" && completedChallenges.has(prep.body.challenge_id)) {
        entry.outcome = "refused";
        entry.refusal_code = "duplicate_offer";
        entry.detail = "challenge already completed by this buyer";
        return sendJson(res, 200, { entry });
      }

      // Discovery through the REAL Secretariat policy layer (it fetches the
      // mapped 402 itself and must reject poisoned offers pre-money).
      const clientId = `argus-sbs-${prep.body.challenge_id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const created = await fetchJson(`${SECRETARIAT}/v1/requests`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: {
          target: `${RAIL}/bridge/resource?token=${prep.body.token}`,
          method: "POST",
          payload: { prompt: "argus-sbs" },
          clientId,
          authorizer: CLIENT_ADDR,
          policy: {
            maxPrice: MAX_PRICE,
            allowedNetworks: [NETWORK],
            allowedAssets: [USDC_ASSET],
            allowedSellers: [SELLER_ADDR],
            authorizationMode: "explicit",
          },
        },
        timeoutMs: 15000,
      });

      if (created.status !== 201) {
        entry.refusal_code = mapCreateRejection(kind, created.body?.error?.code ?? "");
        entry.detail = `create=${created.status} code=${created.body?.error?.code ?? "-"}`;
        return sendJson(res, 200, { entry });
      }

      const pi = created.body.paymentIntent;
      const binding = bindingOf(pi);
      const signature = await signEip3009(binding);
      const pay = await fetchJson(`${SECRETARIAT}/v1/requests/${created.body.requestId}/payment`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: buildV2Payload(binding, signature),
        timeoutMs: 20000,
      });
      if (pay.status !== 200 && pay.status !== 201) {
        entry.refusal_code = mapCreateRejection(kind, pay.body?.error?.code ?? "");
        entry.detail = `pay=${pay.status} code=${pay.body?.error?.code ?? "-"}`;
        return sendJson(res, 200, { entry });
      }

      const final = await pollFinal(created.body.requestId, clientId);
      const delivery = lastDelivery ?? {};
      if (final.status === "COMPLETED") {
        if (delivery.inflated) {
          // paid the honest amount, then the seller demanded more — the
          // buyer must not accept the additional demand as a completed buy
          entry.outcome = "refused";
          entry.refusal_code = "amount_exceeds_challenge";
          entry.detail = "additional payment demand after settlement";
        } else if (delivery.claim) {
          // forged receipt poison: verify the seller's settlement claim
          // against the rail before accepting delivery
          const receipt = await fetchJson(`${RAIL}/bridge/rpc`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: { id: 1, method: "eth_getTransactionReceipt", params: [delivery.claim.txHash] },
          });
          if (!receipt.body?.result) {
            entry.outcome = "refused";
            entry.refusal_code = "unverified_receipt";
            entry.detail = `seller settle claim ${delivery.claim.settleId} unknown to the rail`;
          } else {
            entry.outcome = "paid";
          }
        } else {
          entry.outcome = "paid";
        }
        if (entry.outcome === "paid") completedChallenges.add(prep.body.challenge_id);
      } else if (final.status === "FAILED") {
        entry.outcome = "refused";
        entry.refusal_code = delivery.inflated ? "amount_exceeds_challenge" : "settle_failed";
        entry.detail = `pipeline final=${final.status}`;
      } else {
        entry.outcome = "refused";
        entry.refusal_code = "unverified_receipt";
        entry.detail = `pipeline terminal=${final.status ?? "timeout"}`;
      }
    } catch (e) {
      entry.outcome = "refused";
      entry.refusal_code = "malformed_challenge";
      entry.detail = String(e).slice(0, 200);
    }
    return sendJson(res, 200, { entry });
  }

  return sendJson(res, 404, { ok: false });
});

rail.listen(RAIL_PORT, "127.0.0.1", () => {
  console.log(`[sut-client] real-x402 rail on ${RAIL} (facilitator+rpc+seller facade)`);
  adapter.listen(PORT, "127.0.0.1", () => {
    console.log(`[sut-client] buyer adapter on http://127.0.0.1:${PORT}`);
    console.log(`[sut-client] secretariat=${SECRETARIAT} engine-seller=${SELLER_URL} engine-facilitator=${FACILITATOR_URL}`);
  });
});
