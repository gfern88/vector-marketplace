#!/usr/bin/env bash
# One private platform per project. Always run as the same Docker operator.
set -euo pipefail
cd "$(dirname "$0")/.."
export VECTOR_PROJECT=${VECTOR_PROJECT:-vector}
[[ $VECTOR_PROJECT =~ ^[a-z0-9][a-z0-9-]{0,11}$ ]] || { echo "Invalid project name" >&2; exit 2; }
dir=${XDG_STATE_HOME:-$HOME/.local/state}/vector/$VECTOR_PROJECT
mkdir -p -m 700 "$dir"
exec 9>>"$dir/maintenance.lock"
flock -n 9 || { echo "Platform maintenance already in progress" >&2; exit 1; }
if [[ -e $dir/recovery-incomplete ]]; then
  echo "Incomplete recovery. Keep this project isolated and follow RECOVERY.md." >&2
  exit 1
fi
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
if [[ -z ${VECTOR_CONNECTION_KEY:-} ]]; then
  dir=${XDG_STATE_HOME:-$HOME/.local/state}/vector/$VECTOR_PROJECT
  mkdir -p "$dir"
  if [[ ! -e $dir/connection-key ]]; then
    if [[ ${1:-up} == recovery-db || ${1:-up} == maintenance ]]; then
      echo "Provision the original platform connection key first." >&2
      exit 1
    fi
    (umask 077; set -C; openssl rand -hex 32 > "$dir/connection-key")
  fi
  VECTOR_CONNECTION_KEY=$(<"$dir/connection-key")
fi
[[ $VECTOR_CONNECTION_KEY =~ ^[0-9a-fA-F]{64}$ ]] || { echo "Invalid connection key" >&2; exit 2; }
export VECTOR_CONNECTION_KEY
build() {
  for service in browser api provisioner cli; do
    docker build -f "docker/$service/Dockerfile" -t "$VECTOR_PROJECT-$service:local" .
  done
  docker build -f docker/platform/Dockerfile -t "$VECTOR_PROJECT-gateway:local" \
    --build-arg API_IMAGE="$VECTOR_PROJECT-api:local" --build-arg BROWSER_IMAGE="$VECTOR_PROJECT-browser:local" .
}
case ${1:-up} in
  build) build ;;
  up|resume)
    if [[ ${1:-up} == up ]]; then build; fi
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
  cli-login)
    [[ $# == 3 && -t 0 ]] || { echo 'Supply a member email and CLI in an interactive terminal.' >&2; exit 2; }
    case "$3" in
      codex) login=(codex login --device-auth) ;;
      claude) login=(claude auth login) ;;
      *) echo 'Choose codex or claude.' >&2; exit 2 ;;
    esac
    member=$(docker compose exec -T postgres psql -U vector -d vector -At -v ON_ERROR_STOP=1 -v email="$2" <<'SQL'
SELECT u.id FROM users u JOIN workspaces w ON w.user_id=u.id
WHERE u.email=lower(:'email') AND u.status='active' AND u.role='user' AND w.enabled AND w.state='running';
SQL
    )
    [[ $member =~ ^[0-9a-f-]{36}$ ]] || { echo 'No running member workspace found.' >&2; exit 1; }
    target=$(docker ps --filter "label=com.docker.compose.project=$VECTOR_PROJECT-${member//-/}" \
      --filter label=com.docker.compose.service=cli --format '{{.ID}}')
    [[ $target =~ ^[0-9a-f]{12}$ ]] || { echo 'No unique CLI container found.' >&2; exit 1; }
    exec docker exec -it --user 1000:1000 "$target" "${login[@]}"
    ;;
  recovery-db)
    # Empty destination or cold backup source. Never start the gateway here.
    docker compose up -d --no-deps --wait --wait-timeout 90 postgres
    ;;
  down|maintenance)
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
    if [[ $1 == maintenance ]]; then
      docker compose --profile routing rm -sf provisioner osrm
      echo "Ingress and workspace containers removed. PostgreSQL remains in maintenance mode."
    else
      docker compose down
    fi
    ;;
  *) echo 'Usage: scripts/platform.sh [build|up|resume|bootstrap EMAIL|cli-login EMAIL codex|cli-login EMAIL claude|maintenance|recovery-db|down]' >&2; exit 2 ;;
esac
