#!/bin/bash
# Boots the standalone Secretariat (same launch recipe as scripts/run-e2e.sh)
# and execs the requested Argus live-engine SUT bridge in the foreground.
#
# Usage: start-sut.sh <seller|client>
# Requires: DATABASE_URL with the canonical migration set applied, and the
# built api-server bundle (pnpm --filter api-server build:secretariat).
set -e
ROLE="${1:?usage: start-sut.sh <seller|client>}"
REPO_ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
cd "$REPO_ROOT"

: "${DATABASE_URL:?DATABASE_URL must be set}"

# F-113/C-4: the well-known Hardhat/Anvil key is E2E-ONLY (127.0.0.1 mock
# rails); custodial_test mode is hard-refused under NODE_ENV=production.
E2E_SIGNER_KEY="${ZEUS_E2E_SIGNER_KEY:-0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80}"

# The Secretariat config requires the money-path endpoints at boot. For the
# client battery they point at the bridge's real-x402 facade (mock chain + v2
# facilitator wire) so the engine's oracles stay authoritative; for the seller
# battery they are never exercised (the sealed engine's own demo facilitator
# is the verification authority there).
export ZEUS_RPC_PROVIDERS='[{"providerId":"mock-a","underlyingProvider":"provider-a","rpcUrl":"http://127.0.0.1:9977/bridge/rpc","maxStalenessBlocks":10},{"providerId":"mock-b","underlyingProvider":"provider-b","rpcUrl":"http://127.0.0.1:9977/bridge/rpc","maxStalenessBlocks":10}]'
export ZEUS_FACILITATOR_URL="http://127.0.0.1:9977/bridge/facilitator"
export ZEUS_SELLER_URL="http://127.0.0.1:9977/bridge/seller"

env DATABASE_URL="$DATABASE_URL" \
  SECRETARIAT_PORT=8080 \
  RATE_LIMIT_MAX=10000 \
  ZEUS_SIGNER_MODE=custodial_test \
  ZEUS_SIGNER_PRIVATE_KEY="$E2E_SIGNER_KEY" \
  ZEUS_EGRESS_ALLOWED_HOSTS="127.0.0.1" \
  node --enable-source-maps "$REPO_ROOT/api-server/dist/secretariat-index.mjs" > /tmp/secretariat-argus-live.log 2>&1 &
SRV_PID=$!

up=0
for i in $(seq 1 60); do
  if curl -s -m 1 http://127.0.0.1:8080/health 2>/dev/null | grep -q '"ok"'; then up=1; break; fi
  sleep 0.5
done
if [ "$up" != "1" ]; then
  echo "SECRETARIAT FAILED TO BOOT:" >&2
  tail -30 /tmp/secretariat-argus-live.log >&2
  kill "$SRV_PID" 2>/dev/null || true
  exit 1
fi
echo "secretariat up (pid $SRV_PID)" >&2

# Exec → the SUT replaces the shell; the Secretariat stays in the same process
# group, so the engine's tree kill reaps both.
exec node "$REPO_ROOT/api-server/e2e/argus-live/sut-$ROLE.mjs"
