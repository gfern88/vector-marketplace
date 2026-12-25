#!/usr/bin/env bash
# Two disposable Compose databases and one private workspace. No app or desktop is launched.
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
tmp=$(mktemp -d)
export XDG_STATE_HOME=$tmp/state
export VECTOR_DOCKER_SOCKET=${VECTOR_DOCKER_SOCKET:-/var/run/docker.sock}
unset VECTOR_CONNECTION_KEY VECTOR_DB_PASSWORD
pyimage=$(awk '/^FROM python:/{print $2;exit}' docker/provisioner/Dockerfile)
member=11111111-1111-4111-8111-111111111111
source_id="ds$(openssl rand -hex 5)"
target_id="dt$(openssl rand -hex 5)"
for name in "$source_id" "$target_id"; do
  [[ -z $(docker volume ls -q --filter "name=^${name}[-_]") ]]
  [[ -z $(docker ps -aq --filter "label=com.docker.compose.project=$name") ]]
done
cleanup() {
  for name in "$source_id" "$target_id"; do
    # Only remove the random resources created for this run.
    docker ps -aq --filter "label=com.docker.compose.project=$name" | xargs -r docker rm -f >/dev/null
    docker network ls -q --filter "label=com.docker.compose.project=$name" | xargs -r docker network rm >/dev/null
    docker volume rm "${name}_postgres" "$name-$member-data" >/dev/null 2>&1 || true
  done
  python3 -B -c 'import shutil,sys; shutil.rmtree(sys.argv[1])' "$tmp"
}
trap cleanup EXIT
for name in "$source_id" "$target_id"; do
  mkdir -p "$XDG_STATE_HOME/vector/$name"
  openssl rand -hex 32 > "$XDG_STATE_HOME/vector/$name/connection-key"
  VECTOR_PROJECT="$name" ./scripts/platform.sh recovery-db
done
db() {
  local name=$1
  docker exec -i "$(docker ps -q --filter "label=com.docker.compose.project=$name")" \
    psql -XqAt -v ON_ERROR_STOP=1 -U vector -d vector
}
db "$source_id" <<SQL
CREATE TABLE users(id uuid PRIMARY KEY,role text,status text);
CREATE TABLE workspaces(user_id uuid PRIMARY KEY REFERENCES users(id),enabled boolean,state text,revision bigint);
CREATE TABLE sessions(value text);
INSERT INTO users VALUES ('$member','user','active');
INSERT INTO workspaces VALUES ('$member',true,'running',3);
INSERT INTO sessions VALUES ('fixture');
SQL
docker volume create --label "com.docker.compose.project=$source_id-${member//-/}" --label com.docker.compose.volume=workspace-data "$source_id-$member-data" >/dev/null
docker run --rm -i --network none -v "$source_id-$member-data:/data" "$pyimage" python3 -IB - <<'PY'
import os,sqlite3
db=sqlite3.connect('/data/vector.sqlite')
db.executescript("""
CREATE TABLE documents(key TEXT PRIMARY KEY,value TEXT NOT NULL,updated TEXT);
CREATE TABLE workspace_revision(singleton INTEGER PRIMARY KEY,revision INTEGER NOT NULL);
INSERT INTO workspace_revision VALUES(1,4);
INSERT INTO documents VALUES('workspace','{"version":1,"currency":"AUD","rows":[{"name":"Desk","offer":20}],"nativeState":{}}',CURRENT_TIMESTAMP);
""")
db.close()
os.chown('/data/vector.sqlite',1000,1000)
os.chown('/data',1000,1000)
PY
age-keygen -o "$tmp/id" 2>/dev/null
recipient=$(age-keygen -y "$tmp/id")
run_dr() { python3 -B scripts/recovery.py "$@"; }
run_dr backup "$tmp/platform.age" --project "$source_id" --recipient "$recipient" >"$tmp/receipt"
hash=$(awk '/^SHA256 / {print $2}' "$tmp/receipt")
args=("$tmp/platform.age" --sha256 "$hash" --identity "$tmp/id")
run_dr verify "${args[@]}"
if run_dr verify "${args[@]}" --sha256 invalid 2>/dev/null; then exit 1; fi
if run_dr restore "${args[@]}" --project "$source_id" 2>/dev/null; then exit 1; fi
if run_dr restore "${args[@]}" --project "$target_id" 2>"$tmp/error"; then exit 1; fi
grep -q 'connection key does not match' "$tmp/error"
cp "$XDG_STATE_HOME/vector/$source_id/connection-key" "$XDG_STATE_HOME/vector/$target_id/connection-key"
run_dr restore "${args[@]}" --project "$target_id"
[[ $(db "$target_id" <<<"SELECT state FROM workspaces WHERE NOT enabled") == stopped ]]
[[ $(db "$target_id" <<<"SELECT count(*) FROM sessions") == 0 ]]
[[ $(db "$source_id" <<<"SELECT count(*) FROM sessions") == 1 ]]
[[ $(db "$source_id" <<<"SELECT state FROM workspaces") == running ]]
for name in "$source_id" "$target_id"; do
  docker run --rm -i --user 1000:1000 --network none -v "$name-$member-data:/data:ro" "$pyimage" python3 -IB - "$name" "$source_id" <<'PY'
import sqlite3,sys,json
db=sqlite3.connect('file:/data/vector.sqlite?mode=ro&immutable=1', uri=True)
source=sys.argv[1]==sys.argv[2]
assert db.execute("select revision from workspace_revision").fetchone()==((4 if source else 5),)
assert json.loads(db.execute("select value from documents").fetchone()[0])['rows'][0]['offer']==20
if not source: assert db.execute("select paused from search_worker_control").fetchone()==(1,)
PY
done
echo 'PASS encrypted offline recovery to an empty project with paused execution'
