#!/usr/bin/env bash
# One private platform per project. Always run as the same Docker operator.
set -euo pipefail
cd "$(dirname "$0")/.."
export VECTOR_PROJECT=${VECTOR_PROJECT:-vector}
[[ $VECTOR_PROJECT =~ ^[a-z0-9][a-z0-9-]{0,11}$ ]] || { echo "Invalid project name" >&2; exit 2; }
export COMPOSE_PROJECT_NAME=$VECTOR_PROJECT
export COMPOSE_FILE=${COMPOSE_FILE:-compose.platform.yaml}
export VECTOR_DOCKER_SOCKET=${VECTOR_DOCKER_SOCKET:-/var/run/docker.sock}
[[ -S "$VECTOR_DOCKER_SOCKET" ]] || { echo "Docker socket missing" >&2; exit 2; }
export DOCKER_SOCKET_GID=$(stat -c %g "$VECTOR_DOCKER_SOCKET")
if [[ -z ${VECTOR_DB_PASSWORD:-} ]]; then
  umask 077
  dir=${XDG_STATE_HOME:-$HOME/.local/state}/vector/$VECTOR_PROJECT
  mkdir -p "$dir"
  if [[ ! -e $dir/database-password ]]; then
    (set -C; openssl rand -hex 32 > "$dir/database-password")
  fi
  VECTOR_DB_PASSWORD=$(<"$dir/database-password")
fi
[[ $VECTOR_DB_PASSWORD =~ ^[A-Za-z0-9_-]+$ ]] || { echo "Invalid database password format" >&2; exit 2; }
export VECTOR_DB_PASSWORD
build() {
  for service in browser api provisioner; do
    docker build -f "docker/$service/Dockerfile" -t "$VECTOR_PROJECT-$service:local" .
  done
  docker build -f docker/platform/Dockerfile -t "$VECTOR_PROJECT-gateway:local" \
    --build-arg API_IMAGE="$VECTOR_PROJECT-api:local" --build-arg BROWSER_IMAGE="$VECTOR_PROJECT-browser:local" .
}
case ${1:-up} in
  build) build ;;
  up)
    build
    docker compose up -d --wait --wait-timeout 120
    echo "Open ${PUBLIC_ORIGIN:-http://127.0.0.1:3100}/account/"
    ;;
  bootstrap)
    [[ $# == 2 ]] || { echo "Supply the first administrator email" >&2; exit 2; }
    if [[ -t 0 ]]; then
      read -rs -p 'Administrator password (at least 12 characters) ' password
      echo
      read -rs -p 'Confirm password ' confirm
      echo
      [[ $password == "$confirm" ]] || { echo "Passwords differ" >&2; exit 2; }
      printf %s "$password" | docker compose exec -T gateway node apps/platform/bootstrap.ts "$2"
    else
      docker compose exec -T gateway node apps/platform/bootstrap.ts "$2"
    fi
    ;;
  down)
    # Remove ingress before tearing down workspaces. No persistent volume is removed.
    docker compose rm -sf gateway
    docker compose exec -T postgres psql -U vector -d vector -At -v ON_ERROR_STOP=1 \
      -c 'SELECT user_id FROM workspaces' |
    docker compose exec -T provisioner python3 -B -c '
import sys, uuid
from apps.provisioner.server import WorkspaceProvisioner
p = WorkspaceProvisioner()
for line in sys.stdin:
    p.compose(str(uuid.UUID(line.strip())), "down", "--timeout", "15")
'
    docker compose down
    ;;
  *) echo 'Usage: scripts/platform.sh [build|up|bootstrap EMAIL|down]' >&2; exit 2 ;;
esac
