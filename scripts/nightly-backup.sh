#!/usr/bin/env bash
# Run as the deployment operator, with the same project, state and public origin.
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
project=${VECTOR_PROJECT:?}
[[ $project =~ ^[a-z0-9][a-z0-9-]{0,11}$ ]]
host=${BACKUP_HOST:?}
remote=${BACKUP_DIR:?}
[[ $host =~ ^[a-zA-Z0-9][a-zA-Z0-9.-]*$ && $remote =~ ^/[a-zA-Z0-9_/-]+$ ]]
state=${XDG_STATE_HOME:-$HOME/.local/state}/vector/$project
export PATH="$state/backup-tools:$PATH" TMPDIR=/dev/shm
dir=$state/archives
mkdir -p "$dir"
exec 8>"$dir/backup.lock"
flock -n 8
resume() {
  if [[ -f $dir/resume-required ]]; then
    ./scripts/platform.sh resume || return 1
    rm "$dir/resume-required"
  fi
}
if [[ ${1:-} == resume ]]; then resume; exit; fi
ssh_opts=(-o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=10 -o ServerAliveInterval=15 -o ServerAliveCountMax=3)
identity=${AGE_IDENTITY_FILE:?}
recipient=$(<"$state/backup-recipient")
[[ $(age-keygen -y "$identity") == "$recipient" ]]
[[ -s $state/connection-key && -s $state/database-password && ! -e $state/recovery-incomplete ]]
[[ $(docker inspect -f '{{.State.Health.Status}}' "$project-gateway") == healthy ]]
stamp=$(date -u +%Y%m%dT%H%M%SZ)
out=$dir/$project-$stamp
# Keep only encrypted material on persistent storage.
age -r "$recipient" -o "$out.key.age" "$state/connection-key"
age -d -i "$identity" "$out.key.age" | cmp -s - "$state/connection-key"
trap resume EXIT
touch "$dir/resume-required"
./scripts/platform.sh maintenance
python3 -B scripts/recovery.py backup --project "$project" --recipient "$recipient" "$out.age"
resume
trap - EXIT
digest=$(sha256sum "$out.age" |cut -d' ' -f1)
python3 -B scripts/recovery.py verify --sha256 "$digest" --identity "$identity" "$out.age"
cd "$dir"
files=("$project-$stamp.age" "$project-$stamp.key.age")
sha256sum "${files[@]}" > "$out.sha256"
for file in "${files[@]}"; do
  ssh "${ssh_opts[@]}" "$host" "set -eu; umask 077; cd '$remote'; test ! -L '$remote'; test ! -e '$file'; set -C; cat > '$file.part'; mv '$file.part' '$file'" < "$file"
done
ssh "${ssh_opts[@]}" "$host" "cd '$remote' && sha256sum -c -" < "$out.sha256"
date -u +%FT%TZ > "$dir/last-success"
