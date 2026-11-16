#!/bin/bash
# End-to-end: the image runs with time.yaml linking stub HR, CRM, Invoices and Expenses, each request checked against
# those products' openapi.json. A member records time on a project from a won deal, their manager approves the week,
# the hours go to Invoices, Payroll reads them and locks the month, and the month no longer changes. Needs Docker and
# Node, and the image to test (default time:dev). Exits non-zero on failure.
set -eu
IMAGE=${1:-time:dev}
PORT=${E2E_PORT:-47615}
STUBS=${E2E_STUBS_PORT:-47616}
HERE=$(cd "$(dirname "$0")/.." && pwd)
D=$(mktemp -d)
cleanup() { docker rm -f e2e-time e2e-time-stubs >/dev/null 2>&1 || true; docker network rm e2e-time >/dev/null 2>&1 || true; }
cleanup
trap cleanup EXIT
docker network create e2e-time >/dev/null
openssl rand -hex 32 > "$D/kek"
chmod 644 "$D/kek"
mkdir -p "$D/config"
cat > "$D/config/time.yaml" <<YAML
time_zone: Europe/Istanbul
billing: { rate: 1500, kdv: 20% }
hr: { url: http://e2e-time-stubs:4100/hr, token: TIME_HR_TOKEN }
crm: { url: http://e2e-time-stubs:4100/crm, token: TIME_CRM_TOKEN }
invoices: { url: http://e2e-time-stubs:4100/invoices, token: TIME_INVOICES_TOKEN }
expenses: { url: http://e2e-time-stubs:4100/expenses, token: TIME_EXPENSES_TOKEN }
YAML
chmod -R a+rX "$D/config"
docker run -d --name e2e-time-stubs --network e2e-time -p "127.0.0.1:$STUBS:4100" -v "$HERE:/src:ro" -w /src node:26.12.0-trixie-slim node e2e/stubs.ts >/dev/null
for _ in $(seq 1 30); do docker logs e2e-time-stubs 2>&1 | grep -q 'stub products' && break; sleep 1; done
docker run -d --name e2e-time --network e2e-time -p "127.0.0.1:$PORT:8080" -e TIME_PUBLIC_URL="http://localhost:$PORT" \
  -e TIME_HR_TOKEN=hr-token-for-time -e TIME_CRM_TOKEN=crm-token-for-time -e TIME_INVOICES_TOKEN=invoices-token-for-time \
  -e TIME_EXPENSES_TOKEN=expenses-token-for-time \
  --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges:true \
  -v "$D/kek:/run/secrets/openasy-kek:ro" -v "$D/config:/config:ro" "$IMAGE" >/dev/null
for _ in $(seq 1 30); do curl -sf "localhost:$PORT/readyz" >/dev/null && break; sleep 1; done
curl -sf "localhost:$PORT/healthz" | grep -q '"ok"' && echo "ok   /healthz"
curl -sf "localhost:$PORT/metrics" | grep -q 'openasy_build_info{product="time"' && echo "ok   /metrics"
SETUP=$(docker logs e2e-time 2>&1 | grep -o "http://localhost:$PORT/?setup=[A-Za-z0-9_-]*" | tail -1)
node "$HERE/e2e/flow.ts" "$SETUP" "http://127.0.0.1:$STUBS" || { docker logs e2e-time | tail -30; exit 1; }
