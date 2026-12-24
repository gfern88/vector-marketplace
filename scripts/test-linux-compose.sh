#!/usr/bin/env bash
# Disposable fixture only. Do not attach tests to a user's account or running preview.
set -euo pipefail
cd "$(dirname "$0")/.."
export COMPOSE_PROJECT_NAME="vector-test-$(openssl rand -hex 6)"
export VECTOR_UI_URL=http://127.0.0.1:3000
VECTOR_TEST_PASSWORD=$(openssl rand -hex 20)
export VECTOR_TEST_PASSWORD
PREVIEW_HASH=$(printf '%s' "$VECTOR_TEST_PASSWORD" | docker run --rm -i --network none caddy:2-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0 caddy hash-password)
export PREVIEW_HASH
fixture="$COMPOSE_PROJECT_NAME-proof"
cleanup() {
  docker rm -f "$fixture" >/dev/null 2>&1 || true
  docker compose down --volumes --remove-orphans
}
trap cleanup EXIT
docker compose up --build -d --wait --wait-timeout 90
npm run test:dashboard
bridge() {
  curl --fail --silent --show-error --retry 4 --retry-connrefused \
    -u "preview:$VECTOR_TEST_PASSWORD" -H "Origin: $VECTOR_UI_URL" \
    -H 'Content-Type: application/json' \
    --data "{\"id\":\"test\",\"method\":\"$1\",\"args\":{}}" "$VECTOR_UI_URL/api/v1/bridge"
}
before=$(bridge load)
[[ "$before" == *"Preview lamp"* ]]
docker compose up --force-recreate --no-build -d --wait --wait-timeout 90
[[ "$(bridge load)" == "$before" ]]
echo 'PASS inventory and revision survived recreation'
# This second Chromium instance cannot access any network or regular browser volume.
docker run --rm -i --network none --name "$fixture" \
  --security-opt seccomp=docker/browser/seccomp.json \
  --mount "source=${COMPOSE_PROJECT_NAME}_bridge,target=/run/vector,readonly,volume-nocopy" \
  --entrypoint /bin/sh "$(docker compose images -q browser)" \
  <Tests/integration/companion-smoke.sh >build/companion-smoke.log 2>&1 &
for _ in {1..30}; do
  if [[ "$(bridge chromeStatus)" == *vector-synthetic-page* ]]; then
    echo 'PASS Chromium reported synthetic page via installed native host'
    exit 0
  fi
  sleep 0.5
done
echo 'Native bridge smoke failed. See build/companion-smoke.log.' >&2
exit 1
