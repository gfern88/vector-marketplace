# Linux backup and disaster recovery

Use this cold backup for the single-host platform. The **Backup** button saves a member's inventory JSON and keeps up to 20 local copies. Losing the host also loses those copies. A platform archive contains a PostgreSQL logical dump and a consistent SQLite snapshot of each member's workspace, including archived members. It omits older JSON backups, browser and CLI volumes, routing files, images, TLS configuration and deployment secrets. Sessions, invitations, rate limits and stored API, push and calendar connection rows are excluded. Treat the remaining data as sensitive. It includes password hashes, financial records and potentially private messages or bookings.

## Prepare before failure

* Use the same trusted Linux Docker operator, daemon, project environment and state directory for all commands. Require Docker Compose v2, Python 3.11+, util-linux flock, OpenSSL, age with age-keygen and the pinned Python image in scripts/recovery.py. Pre-pull images before an outage. Keep an encrypted scratch filesystem for TMPDIR and Docker storage with room for the archive, raw databases, restored volumes and expanded SQL. A crash may leave plaintext temporary files.
* Generate an age identity on a separate protected recovery system. Give the backup host only its public recipient. Protect the private identity offline. Escrow the original platform connection key separately, including when provided through VECTOR_CONNECTION_KEY. It protects retained encrypted fields. A replacement key cannot recover them. Preserve the source database password for source maintenance. A fresh destination uses its own database password.
* Keep a separate trusted record of the archive SHA-256, timestamp, project, Git revision, image digests, configuration, member count and recipient. Anyone with a public recipient can create an encrypted archive. Never restore untrusted SQL or substitute a digest obtained from the archive's storage location.
* Suggested starting policy for operator review: schedule a daily maintenance window, keep seven daily and four weekly verified copies across two storage systems and an immutable off-site copy. Alert on failures, missing receipts and overdue backups. Rehearse a restore monthly and after schema changes. Measure downtime and data loss against your own objectives. The base recovery commands do not schedule jobs, expire archives or guarantee a recovery time.

## Capture

Set VECTOR_PROJECT to the existing project and AGE_RECIPIENT to the trusted public recipient. Create a private destination folder on a separate mounted filesystem. Prevent other operators, scripts and Docker commands from starting services during maintenance. Announce downtime and have members finish saves and resolve in-flight actions first.

```sh
set -eu
umask 077
export VECTOR_PROJECT=vector
archive="/mnt/backup/$VECTOR_PROJECT-$(date -u +%Y%m%dT%H%M%SZ).age"
./scripts/platform.sh maintenance
python3 -B scripts/recovery.py backup --project "$VECTOR_PROJECT" --recipient "$AGE_RECIPIENT" "$archive"
./scripts/platform.sh up
```

Maintenance removes ingress and workspace containers, leaving PostgreSQL running. No volumes are deleted. The tool refuses attached data volumes, unexpected ownership or inconsistent membership. Reconcile missing or orphaned volumes against provisioning records before retrying. Never manufacture empty workspace data to bypass this check. If capture fails, keep the previous backup and explicitly resume the healthy source with `./scripts/platform.sh up` when safe. Record the printed digest independently and verify the off-site copy.

## Verify and restore

Work on an isolated recovery host using the same trusted code and image versions. Set ARCHIVE, TRUSTED_SHA256 and AGE_IDENTITY_FILE to the copied archive, trusted digest and protected identity path. Use regular files and private directories without symlinks. Verification checks encryption, manifest, dump signature and SQLite integrity. Only a restore rehearses PostgreSQL.

```sh
set -eu
umask 077
python3 -B scripts/recovery.py verify --identity "$AGE_IDENTITY_FILE" --sha256 "$TRUSTED_SHA256" "$ARCHIVE"
export VECTOR_PROJECT=restore1
state="${XDG_STATE_HOME:-$HOME/.local/state}/vector/$VECTOR_PROJECT"
mkdir -p "$(dirname "$state")"
mkdir -m 700 "$state"
install -m 600 "$ESCROWED_CONNECTION_KEY_FILE" "$state/connection-key"
./scripts/platform.sh recovery-db
python3 -B scripts/recovery.py restore --project "$VECTOR_PROJECT" --identity "$AGE_IDENTITY_FILE" --sha256 "$TRUSTED_SHA256" "$ARCHIVE"
```

Use an unused project name, an empty PostgreSQL database and no workspace volumes. Clear inherited source overrides before preparing the target. If using a secret manager, supply the original VECTOR_CONNECTION_KEY consistently instead of the install command. Recovery checks the key before writing workspace data. An incomplete restore leaves a recovery-incomplete marker that blocks startup. Quarantine a failed target, preserve evidence and retry in a fresh project. Never delete the marker to force a start.

1. Confirm the member count, stopped and disabled workspaces, retained account access restrictions, inventory, sales, trip allocations and balances. Search execution is paused and queued or running searches are cancelled. Automatic reviews and fallback are disabled. Reconcile pending bookings and spend reservations before any retry.
2. Keep the source fenced to prevent duplicate writes. Restore deployment configuration, routing data and proxy rules. Start the replacement control plane with `./scripts/platform.sh up` on an isolated address. Check admin sign-in, access controls and audit history. Require new sessions and reissue invitations as needed.
3. Reopen individual workspaces only after approval. Browser, CLI, API and calendar access need fresh authorisation. Keep external actions disabled pending separate approval. Cut over the private endpoint only after checks pass. To roll back, isolate the replacement first. Reconcile any new writes before returning to the original host.

## Disposable drill

Run `./Tests/recovery-drill.sh` on a disposable Docker daemon with the default Compose file. It creates two randomly named PostgreSQL projects and synthetic workspace data, tests wrong-key, digest and overwrite rejection, restores into a fresh project, checks stopped state and source preservation, then removes its fixtures. It starts no gateway, browser or external integration. Also run `python3 -B -m unittest discover -s Tests -p 'dr_*_test.py'` as an unprivileged user with PostgreSQL binaries and age on PATH. Inspect skipped tests before treating a drill as complete.


## Scheduled encrypted copies

Run `scripts/nightly-backup.sh` under a maintenance timer with the platform operator's Docker group, SSH configuration, `PUBLIC_ORIGIN` and `VECTOR_PROJECT`. Set `BACKUP_HOST` to an SSH host alias, `BACKUP_DIR` to a dedicated absolute private directory, and `AGE_IDENTITY_FILE` to a protected identity. This mode uses the file-based platform connection key and requires the matching public recipient in the project state directory's `backup-recipient` file. Keep a separate offline copy of the identity. Never upload the identity to the archive destination. Online verification means compromise of the running host can also expose the identity.

The script takes a cold snapshot in a temporary memory filesystem and resumes using the installed images. Configure the timer service to also invoke `scripts/nightly-backup.sh resume` after interruption. It verifies the local encrypted archive, uploads encrypted data and a separate encrypted connection-key file over SSH, checks both remote digests and writes a local `archives/last-success` timestamp. If transfer fails the local archives remain available. Monitor the timestamp and keep a protected copy of the digest receipts. No automatic deletion is performed.

For recovery, first check both encrypted files against the trusted receipt. In a private recovery directory with umask 077 decrypt the matching `.key.age` file with age to a new connection-key file. Follow the fresh-project recovery procedure above. Restored schedules are disabled and the queue is paused.
