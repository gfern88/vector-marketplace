#!/usr/bin/env bash
# A loopback-only, single-workspace development instance.
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ ${1:-up} == down ]]; then
  # Interpolation is required even for 'down'. No service starts on this path.
  PREVIEW_HASH=unused docker compose down
  exit
fi
if [[ ${1:-up} != up ]]; then echo 'Usage: scripts/linux-preview.sh [up|down]' >&2; exit 2; fi
if [[ -z "${PREVIEW_HASH:-}" ]]; then
  read -r -s -p 'Choose a local preview password (12+ characters): ' password
  echo
  if (( ${#password} < 12 )); then echo 'Password is too short.' >&2; exit 2; fi
  PREVIEW_HASH=$(printf '%s' "$password" | docker run --rm -i --network none caddy:2-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0 caddy hash-password)
  unset password
fi
export PREVIEW_HASH
docker compose up --build -d --wait --wait-timeout 120
echo 'Open http://127.0.0.1:3000 and sign in as preview with your chosen password.'
