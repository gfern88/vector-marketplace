"""PostgreSQL steps for an offline Marketplace AI disaster-recovery drill."""

import os
from pathlib import Path
import subprocess
import tempfile
from uuid import UUID

# Keep table schemas, while excluding credentials and short-lived auth records.
_TRANSIENT = (
    "sessions",
    "invitations",
    "auth_rate_limits",
    "api_ai_connections",
    "push_devices", "push_identity", "claude_cli_connections",
    "calendar_connections",
)
_DB = ("--no-password", "-U", "vector", "-d", "vector")

_EMPTY = """
DO $dr_empty$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_namespace
               WHERE nspname NOT IN ('public','information_schema') AND nspname !~ '^pg_')
       OR EXISTS (SELECT 1 FROM pg_depend AS d JOIN pg_namespace AS n ON n.oid=d.refobjid
                  WHERE d.refclassid='pg_namespace'::regclass AND n.nspname='public')
       OR EXISTS (SELECT 1 FROM pg_extension WHERE extname <> 'plpgsql')
       OR EXISTS (SELECT 1 FROM pg_language WHERE lanname NOT IN ('internal','c','sql','plpgsql'))
       OR EXISTS (SELECT 1 FROM pg_foreign_server)
       OR EXISTS (SELECT 1 FROM pg_foreign_data_wrapper)
       OR EXISTS (SELECT 1 FROM pg_event_trigger)
       OR EXISTS (SELECT 1 FROM pg_publication)
       OR EXISTS (SELECT 1 FROM pg_subscription WHERE subdbid=(SELECT oid FROM pg_database WHERE datname=current_database()))
       OR EXISTS (SELECT 1 FROM pg_largeobject_metadata)
    THEN
        RAISE EXCEPTION 'Restore target is not an empty database';
    END IF;
END
$dr_empty$;
"""

_MEMBERSHIP = """
    IF EXISTS (
        SELECT 1 FROM public.users AS u FULL JOIN public.workspaces AS w ON u.id=w.user_id
        WHERE (u.role='user') IS DISTINCT FROM (w.user_id IS NOT NULL)
    ) THEN
        RAISE EXCEPTION 'Workspace membership is incomplete';
    END IF;
"""


def _ids(values: list[str]) -> list[str]:
    try:
        if any(not isinstance(value, str) or str(UUID(value)) != value for value in values):
            raise ValueError()
        if len(set(values)) != len(values):
            raise ValueError()
    except (TypeError, ValueError) as error:
        raise RuntimeError("Invalid workspace inventory.") from error
    return sorted(values)


class Postgres:
    """Run PostgreSQL commands directly or through a container command prefix."""

    def __init__(self, prefix: list[str]):
        self.prefix = list(prefix)

    def _run(self, tool, args, *, failure, stdin=None, stdout=subprocess.PIPE, data=None):
        try:
            return subprocess.run(
                [*self.prefix, tool, *args],
                input=data,
                stdin=stdin,
                stdout=stdout,
                stderr=subprocess.DEVNULL,
                check=True,
            ).stdout
        except (OSError, subprocess.CalledProcessError):
            raise RuntimeError(failure) from None

    def _psql(self, sql, failure):
        return self._run(
            "psql", ("-X", "-qAt", "--set=ON_ERROR_STOP=1", *_DB, "--file=-"),
            data=sql.encode("utf-8"), failure=failure,
        )

    def inventory(self) -> list[str]:
        """Return canonical workspace UUIDs, including stopped and archived members."""
        output = self._psql(
            "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;\n"
            f"DO $dr_membership$ BEGIN {_MEMBERSHIP} END $dr_membership$;\n"
            "SELECT user_id FROM public.workspaces ORDER BY user_id;\nCOMMIT;",
            "Could not read the workspace inventory. Check that all members have workspace records.",
        )
        return _ids(output.decode("ascii").splitlines())

    def assert_empty(self):
        """Reject targets with existing user-defined objects or data."""
        self._psql(_EMPTY, "Restore requires a fresh, empty database.")

    def dump(self, path: Path):
        """Write a new, private custom archive from a quiesced platform database."""
        self.inventory()
        fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        try:
            with os.fdopen(fd, "wb") as destination:
                exclusions = [f"--exclude-table-data=public.{name}" for name in _TRANSIENT]
                self._run(
                    "pg_dump", ("--format=custom", "--no-owner", "--no-privileges", *exclusions, *_DB),
                    stdout=destination, failure="Could not back up the platform database.",
                )
                destination.flush()
                os.fsync(destination.fileno())
        except BaseException:
            path.unlink(missing_ok=True)
            raise

    def restore(self, path: Path, expected_ids: list[str]):
        """Restore an archive and verify and disable operations before committing."""
        expected = _ids(expected_ids)
        uuid_array = ",".join(f"'{value}'" for value in expected)
        cleanup = "\n".join(
            f"IF to_regclass('public.{name}') IS NOT NULL THEN DELETE FROM public.{name}; END IF;"
            for name in _TRANSIENT
        )
        finalize = f"""
DO $dr_finalize$
BEGIN
    {_MEMBERSHIP}
    IF COALESCE((SELECT array_agg(user_id ORDER BY user_id) FROM public.workspaces), ARRAY[]::uuid[])
       <> ARRAY[{uuid_array}]::uuid[] THEN
        RAISE EXCEPTION 'Workspace inventory does not match the backup';
    END IF;
    {cleanup}
    IF to_regclass('public.api_ai_automation_policy') IS NOT NULL THEN
        UPDATE public.api_ai_automation_policy
        SET policy = policy || '{{"enabled":false,"fallbackEnabled":false}}'::jsonb;
    END IF;
    UPDATE public.workspaces SET enabled=false,state='stopped',revision=revision+1;
END
$dr_finalize$;
"""
        self.assert_empty()
        # Render pg_restore SQL first, so an invalid or truncated archive is never
        # sent to the target. The private temporary file is removed on close.
        with tempfile.TemporaryFile() as sql, path.open("rb") as archive:
            sql.write(_EMPTY.encode("utf-8"))
            sql.flush()
            self._run(
                "pg_restore", ("--file=-", "--no-owner", "--no-privileges", "--exit-on-error"),
                stdin=archive, stdout=sql, failure="Could not read the platform backup archive.",
            )
            sql.seek(0, os.SEEK_END)
            sql.write(finalize.encode("utf-8"))
            sql.seek(0)
            self._run(
                "psql", ("-X", "-qAt", "--set=ON_ERROR_STOP=1", "--single-transaction", *_DB, "--file=-"),
                stdin=sql, failure="Could not restore the platform backup or verify its workspace inventory.",
            )
