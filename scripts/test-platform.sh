#!/usr/bin/env bash
# Isolated two-user platform fixture. Requires an unused loopback port 3100.
set -euo pipefail
cd "$(dirname "$0")/.."
project="vt$(openssl rand -hex 5)"
export VECTOR_PROJECT="$project" COMPOSE_PROJECT_NAME="$project"
export PUBLIC_ORIGIN=http://127.0.0.1:3100
export VECTOR_PLATFORM_URL=$PUBLIC_ORIGIN VECTOR_UI_URL=$PUBLIC_ORIGIN
export VECTOR_ADMIN_EMAIL=operator@example.invalid
export VECTOR_SYNTHETIC_COMPANION=yes
VECTOR_ADMIN_PASSWORD=$(openssl rand -hex 24)
VECTOR_DB_PASSWORD=$(openssl rand -hex 32)
VECTOR_CONNECTION_KEY=$(openssl rand -hex 32)
export VECTOR_ADMIN_PASSWORD VECTOR_DB_PASSWORD VECTOR_CONNECTION_KEY
unset GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET MICROSOFT_CLIENT_ID MICROSOFT_CLIENT_SECRET
export VECTOR_DOCKER_SOCKET=${VECTOR_DOCKER_SOCKET:-/var/run/docker.sock}
export DOCKER_SOCKET_GID=$(stat -c %g "$VECTOR_DOCKER_SOCKET")
export COMPOSE_FILE=compose.platform.yaml
if docker ps -a --format '{{.Names}}' | grep -q "^$project-"; then exit 2; fi
cleanup() {
  # Only clean fixtures bearing this run's random Compose project labels.
  if [[ ${stopped:-} != yes ]]; then ./scripts/platform.sh down || true; fi
  docker compose down -v
  docker volume ls --format '{{.Name}} {{.Label "com.docker.compose.project"}}' |
    while read -r name owner; do
      if [[ "$owner" =~ ^$project-[0-9a-f]{32}$ && "$name" =~ ^$project-[0-9a-f-]{36}-(bridge|chromium|data|cli)$ ]]; then
        docker volume rm "$name"
      fi
    done
}
trap cleanup EXIT
./scripts/platform.sh up
printf %s "$VECTOR_ADMIN_PASSWORD" | ./scripts/platform.sh bootstrap "$VECTOR_ADMIN_EMAIL"
./node_modules/.bin/playwright test platform.spec.ts workspaces.spec.ts
./scripts/platform.sh down
stopped=yes
