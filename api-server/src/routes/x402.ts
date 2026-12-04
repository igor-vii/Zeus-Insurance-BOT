import { Router } from "express";
import type { RouteConfig } from "@x402/core/server";
import {
  ZEUS_TREASURY,
  USDC_XLAYER,
  X402_FACILITATOR_URL,
  X402_MAX_TIMEOUT_SECONDS,
  x402Routes,
} from "../config/x402.js";
import { issueOfferReceipt, OfferLedger, verifyOfferCommitment, type OfferReceipt } from "../lib/offer-receipt.js";

const router = Router();

// ---------------------------------------------------------------------------
// P6 (ecosystem research 2026-11-10): offer receipts with salted commitments
// (holistis §5.6 family). The buyer pins offer.price as policy.expectedPrice
// (Secretariat P2) — the seller can no longer drift the price between the
// quote and the 402 without the operation being REJECTED.
// ---------------------------------------------------------------------------

interface OfferAcceptLike {
  scheme?: string;
  network?: string;
  price?: unknown;
  payTo?: string | null;
  maxTimeoutSeconds?: number;
  asset?: string;
}

const offerLedger = new OfferLedger();

export function findOfferRouteConfig(method: string, path: string): { key: string; route: RouteConfig } | null {
  for (const [key, cfg] of Object.entries(x402Routes)) {
    const [routeMethod, routePath] = key.includes(" ") ? key.split(/\s+/) : ["*", key];
    if (routePath !== path) continue;
    if (routeMethod !== "*" && routeMethod !== method) continue;
    return { key, route: cfg as RouteConfig };
  }
  return null;
}

/**
 * GET /api/x402/offer?path=/api/insurance/prepare-buy&method=POST
 *
 * Issues a tamper-evident offer receipt (salt + commitment) for the payment
 * terms of a protected route — the same terms the middleware's 402 will
 * carry. No payment, no secret: this is a price quote binding artifact.
 */
router.get("/offer", (req, res) => {
  const path = String(req.query["path"] ?? "");
  const method = String(req.query["method"] ?? "POST").toUpperCase();
  if (!path) {
    return res.status(400).json({
      error: { code: "path_required", message: "path query parameter is required" },
    });
  }
  const found = findOfferRouteConfig(method, path);
  if (!found) {
    return res.status(404).json({
      error: { code: "route_not_protected", message: `no x402-protected route matches ${method} ${path}` },
    });
  }
  const accept = (Array.isArray(found.route.accepts) ? found.route.accepts[0] : found.route.accepts) as OfferAcceptLike;
  const priceAsset = (accept.price ?? {}) as { amount?: string; asset?: string };
  const price = typeof accept.price === "string" ? accept.price : (priceAsset.amount ?? "");
  if (!price) {
    return res.status(500).json({
      error: { code: "route_price_unavailable", message: "route price is misconfigured" },
    });
  }
  const offer = issueOfferReceipt({
    method,
    path,
    network: accept.network ?? "eip155:196",
    asset: (typeof accept.price === "object" && priceAsset.asset) || accept.asset || USDC_XLAYER,
    price,
    payTo: accept.payTo || ZEUS_TREASURY || "",
    maxTimeoutSeconds: accept.maxTimeoutSeconds ?? X402_MAX_TIMEOUT_SECONDS,
  });
  offerLedger.record(offer);
  return res.json(offer);
});

/**
 * GET /api/x402/offer-verify?offer=<URL-encoded JSON receipt>
 *
 * Third-party verification endpoint: recompute the salted commitment over the
 * RECEIVED fields. Response: {valid: true, offerId, expiresAt} | 400.
 */
router.get("/offer-verify", (req, res) => {
  const raw = String(req.query["offer"] ?? "");
  if (!raw) {
    return res.status(400).json({
      error: { code: "offer_required", message: "offer query parameter (URL-encoded JSON receipt) is required" },
    });
  }
  let offer: OfferReceipt;
  try {
    offer = JSON.parse(raw) as OfferReceipt;
  } catch {
    return res.status(400).json({
      error: { code: "offer_malformed", message: "offer is not valid JSON" },
    });
  }
  if (!verifyOfferCommitment(offer)) {
    return res.status(400).json({
      valid: false,
      error: { code: "commitment_mismatch", message: "commitment does not bind the received fields" },
    });
  }
  const known = offerLedger.get(offer.offerId);
  return res.json({
    valid: true,
    offerId: offer.offerId,
    expiresAt: offer.expiresAt,
    // true when THIS process issued the offer (restarts honestly degrade to
    // false — the commitment itself stays verifiable either way).
    issuedHere: Boolean(known),
  });
});

/**
 * GET /api/x402/info
 *
 * Public discovery endpoint so AI agents can learn payment terms
 * before hitting a protected route. No x402 payment required here.
 *
 * MUST advertise the SAME network/asset/facilitator the payment
 * middleware actually enforces (eip155:196 / USDC on X Layer / Zeus
 * facilitator). Advertising base-sepolia here while guarding routes
 * with eip155:196 would make every agent build an invalid payment.
 *
 * R8-A4: routes are canonical x402 v2 ("METHOD /path" keys, accepts[]
 * with AssetAmount prices) — advertised verbatim so a client can build
 * the EIP-712 payload from this response without re-deriving anything.
 */
router.get("/info", (_req, res) => {
  const protectedEndpoints = Object.entries(x402Routes).map(([key, cfg]) => {
    const route = cfg as RouteConfig;
    const [method, path] = key.includes(" ") ? key.split(/\s+/) : ["*", key];
    const accept = Array.isArray(route.accepts) ? route.accepts[0] : route.accepts;
    return {
      method: method === "*" ? "ANY" : method,
      path,
      scheme: accept.scheme,
      network: accept.network,
      // AssetAmount in atomic units + the EIP-712 domain extra — the exact
      // paymentRequirements shape the middleware will serve in its 402.
      price: accept.price,
      payTo: accept.payTo || ZEUS_TREASURY || null,
      maxTimeoutSeconds: accept.maxTimeoutSeconds ?? null,
      description: route.description ?? "",
    };
  });

  res.json({
    x402Supported: true,
    x402Version: 2,
    // CAIP-2 chain identifier — X Layer mainnet (chainId 196).
    network: "eip155:196",
    chainId: 196,
    asset: USDC_XLAYER,
    payTo: ZEUS_TREASURY || null,
    // Zeus-operated facilitator. The public default (x402.org) does not
    // support X Layer, so it is never advertised as a fallback here.
    facilitator: X402_FACILITATOR_URL || null,
    protectedEndpoints,
  });
});

export default router;
