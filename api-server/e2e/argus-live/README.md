# Argus live-engine batteries (x402-core, both roles)

The **sealed** Argus engine (bundle published by `igor-vii/argus-bundles`,
Ed25519-sealed, seal verified against the keys pinned in
`igor-vii/argus-action` **before** anything executes) runs its `x402-core`
battery against the real Secretariat in two roles. This is the live engine —
real protocol sessions, real refusal points — not the vendored copy under
`tests/argus`.

```
sealed engine bundle v2.1.1 (key bundle-2026q4)
│
├── role "seller" — family BC (s9): Argus plays the BAD CLIENT
│     SUT = demo-rail seller bridge (sut-seller.mjs)
│       challenge issuance → Secretariat P6 offer-receipt service
│         (GET /api/x402/offer → salted commitment = challenge_id)
│       verification  → the engine's own demo facilitator (the demo protocol's
│         verification authority: /verify → /settle, honest nonces, session-
│         scoped fault injection via /admin/inject)
│       receipt binding → x-settle-receipt is never trusted, re-checked
│         against /receipts/:id (bc-08)
│     9 sessions: bc-01 challenge-gate … bc-09 facilitator-down-refused
│
└── role "client" — family S-BS (s8): Argus plays the BAD SELLER
      SUT = real-x402 facade (sut-client.mjs, rail :9977) + buyer adapter
        the engine's poisoned demo seller is translated 1:1 onto the real
        x402 v2 wire (malformed / downgrade / untrusted-facilitator /
        duplicate / inflated-retry / forged-receipt), the REAL /v1 request
        pipeline (discovery → intent → EIP-3009 → settle → delivery, P1/P2/P3
        guards, PG evidence) is the buyer, and the engine's oracles (facilita-
        tor call log + attacker canary) stay authoritative.
      6 scenarios: bs-01 … bs-06
```

## Files

| file | role |
| --- | --- |
| `argus.sut.json` | SUT contract, seller role (the CI gate reads this) |
| `argus.sut.client.json` | SUT contract, client role |
| `start-sut.sh` | boots the standalone Secretariat (same recipe as `scripts/run-e2e.sh`) then execs the bridge |
| `sut-seller.mjs` | seller bridge (demo rail → P6 offer service) |
| `sut-client.mjs` | client bridge (real-x402 facade + buyer adapter) |
| `bridge-lib.mjs` | demo-protocol helpers + canonical JSON + tiny HTTP utils |
| `run-live-engine.mjs` | seal-verify → extract → spawn SUT → run sealed engine → verdicts |

## Verdict semantics (from the sealed bundle)

`PASS` (green) / `DOCUMENTED` (a refusal probe — evidence, **not** failure:
a correct SUT refuses) / `FAIL` (real finding) / `HARNESS_ERROR` (rig problem,
not the agent). `rollup` = max severity; the CI step fails on `FAIL` or
`HARNESS_ERROR`.

## Run locally

```bash
# 0. one-time: dependencies + build + DB
pnpm install --frozen-lockfile
pnpm -r --filter "@workspace/db" --filter "zeus-secretariat" run build
pnpm --filter api-server build:secretariat
#    embedded PG stand (scripts/pg-server.mjs lives outside the repo) or any
#    postgres with the canonical migration set applied
DATABASE_URL=postgres://zeus:zeus@127.0.0.1:5432/zeus <pg-stand> boot+apply

# 1. seller battery
DATABASE_URL=… node api-server/e2e/argus-live/run-live-engine.mjs \
  --contract api-server/e2e/argus-live/argus.sut.json --label seller

# 2. client battery
DATABASE_URL=… node api-server/e2e/argus-live/run-live-engine.mjs \
  --contract api-server/e2e/argus-live/argus.sut.client.json --label client
```

Bundle/keys/workspace paths default to the lab checkouts; override with
`--bundle-dir` / `--keys` / `--workspace` (CI passes its own).

## CI

`.github/workflows/argus.yml` runs both batteries on every push to `main`:

1. seller battery through `igor-vii/argus-action@v2` — console-registered,
   idempotent debit (one credit per commit; replays are free), check-run
   billboard, `argus-evidence` artifact;
2. client battery — the same sealed bundle executed directly (the action's
   idempotency key is per-(commit, battery); a second console registration for
   the same commit would replay instead of registering the second role), the
   `argus-result.json` lands as a workflow artifact.

Needs the `ARGUS_API_KEY` repository secret — the console **REST** api-key
(dashboard → **Billing** → **CI api-key** → **Issue api-key**; the REST API
rejects the `argmcp_…` MCP connector key with `401 invalid_api_key`). Without
it the seller step concludes `action_required` (bundle fetch 401); the client
step still runs.

## Repo fixes these batteries surfaced (2026-12-04)

1. `/api/x402/offer` + `/offer-verify` + `/info` were not mounted on the
   standalone Secretariat surface (only in the full `app.ts`) — a buyer could
   not pin `policy.expectedPrice` from the deployment the batteries drive.
   Fixed in `api-server/src/lib/secretariat-app.ts`.
2. **bs-06 FAIL (real finding): the pipeline PAID a challenge declaring
   `x402Version: 0`** — the challenge parser dropped the declared version on
   the floor. Fixed fail-closed in `zeus-secretariat/src/core/x402-parser.ts`
   (declared version ≠ 2 → empty accepts → pre-money rejection); regression
   test `zeus-secretariat/tests/x402-parser-version-guard.test.ts`.
