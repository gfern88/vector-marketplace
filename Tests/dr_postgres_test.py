"""Exercise backup and restore on temporary, socket-only PostgreSQL clusters."""

from contextlib import contextmanager
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time
import unittest
from unittest.mock import patch

from scripts.dr_postgres import Postgres

MEMBER = "11111111-1111-4111-8111-111111111111"
ARCHIVED = "22222222-2222-4222-8222-222222222222"
PENDING = "33333333-3333-4333-8333-333333333333"
TRANSIENT = ("sessions", "invitations", "auth_rate_limits", "api_ai_connections", "push_devices", "push_identity", "claude_cli_connections", "calendar_connections")


def sql(statement):
    return subprocess.check_output(
        ["psql", "-X", "-qAt", "--set=ON_ERROR_STOP=1", "-U", "vector", "-d", "vector", "-c", statement],
        text=True,
    ).strip()


@contextmanager
def cluster(root):
    root.mkdir()
    data, socket = root / "data", root / "socket"
    socket.mkdir()
    init = ["initdb", "-D", str(data), "-U", "vector", "--auth=trust", "--locale=C"]
    if share := os.environ.get("VECTOR_DR_PG_SHARE"):
        init.extend(["-L", share])
    subprocess.run(init, check=True, stdout=subprocess.DEVNULL)
    with (root / "server.log").open("wb") as log:
        server = subprocess.Popen(
            ["postgres", "-D", str(data), "-k", str(socket), "-c", "listen_addresses="],
            stdout=log, stderr=log,
        )
        env = {"PGHOST": str(socket), "PGPORT": "5432"}
        try:
            with patch.dict(os.environ, env):
                limit = time.monotonic() + 10
                while subprocess.run(
                    ["pg_isready", "-q", "-U", "vector", "-d", "postgres"],
                    stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                ).returncode:
                    if server.poll() is not None or time.monotonic() >= limit:
                        raise RuntimeError("Temporary PostgreSQL cluster did not start.")
                    time.sleep(0.05)
                subprocess.run(["createdb", "-U", "vector", "vector"], check=True)
            yield env
        finally:
            server.terminate()
            try:
                server.wait(timeout=10)
            except subprocess.TimeoutExpired:
                server.kill()
                server.wait()


@unittest.skipUnless(os.getuid() != 0 and all(shutil.which(tool) for tool in (
    "postgres", "initdb", "pg_isready", "createdb", "psql", "pg_dump", "pg_restore",
)), "Requires PostgreSQL tools and a non-root user.")
class DisasterRecovery(unittest.TestCase):
    def test_atomic_offline_restore(self):
        with tempfile.TemporaryDirectory(prefix="vector-pg-dr-") as temp:
            root = Path(temp)
            backup = root / "platform.dump"
            corrupt = root / "corrupt.dump"
            corrupt.write_bytes(b"not a PostgreSQL archive")
            pg = Postgres([])
            env = {key: value for key, value in os.environ.items() if not key.startswith("PG")}
            with patch.dict(os.environ, env, clear=True), \
                    cluster(root / "source") as source, cluster(root / "target") as target:
                with patch.dict(os.environ, source):
                    sql(f"""
                        CREATE TABLE users(id uuid PRIMARY KEY,role text,status text);
                        CREATE TABLE workspaces(user_id uuid PRIMARY KEY REFERENCES users(id),
                            enabled boolean,state text,revision bigint);
                        CREATE TABLE api_ai_automation_policy(user_id uuid REFERENCES users(id),policy jsonb);
                        CREATE TABLE pickup_bookings(id integer PRIMARY KEY,description text);
                        INSERT INTO users VALUES ('{MEMBER}','user','active'),('{ARCHIVED}','user','archived');
                        INSERT INTO workspaces VALUES ('{MEMBER}',true,'running',4),('{ARCHIVED}',false,'stopped',9);
                        INSERT INTO api_ai_automation_policy VALUES
                            ('{MEMBER}','{{"enabled":true,"fallbackEnabled":true,"dailyCapCents":30}}');
                        INSERT INTO pickup_bookings VALUES (1,'Synthetic appointment');
                    """)
                    for name in TRANSIENT:
                        sql(f"CREATE TABLE {name}(value text); INSERT INTO {name} VALUES ('synthetic-secret')")
                    self.assertEqual(pg.inventory(), [MEMBER, ARCHIVED])
                    with self.assertRaises(RuntimeError):
                        pg.assert_empty()
                    sql(f"INSERT INTO users VALUES('{PENDING}','user','active')")
                    with self.assertRaises(RuntimeError):
                        pg.dump(backup)
                    self.assertFalse(backup.exists())
                    sql(f"DELETE FROM users WHERE id='{PENDING}'")
                    pg.dump(backup)
                    self.assertEqual(backup.stat().st_mode & 0o777, 0o600)
                    self.assertTrue(backup.read_bytes().startswith(b"PGDMP"))
                    contents = subprocess.check_output(["pg_restore", "--list", backup], text=True)
                    self.assertIn("TABLE DATA public pickup_bookings ", contents)
                    for name in TRANSIENT:
                        self.assertIn(f"TABLE public {name} ", contents)
                        self.assertNotIn(f"TABLE DATA public {name} ", contents)
                    with self.assertRaises(FileExistsError):
                        pg.dump(backup)
                    self.assertEqual(sql("SELECT count(*) FROM sessions"), "1")

                with patch.dict(os.environ, target):
                    pg.assert_empty()
                    sql("CREATE FUNCTION no_restore() RETURNS int LANGUAGE sql AS 'SELECT 1'")
                    with self.assertRaises(RuntimeError):
                        pg.restore(backup, [MEMBER, ARCHIVED])
                    sql("DROP FUNCTION no_restore()")
                    with self.assertRaises(RuntimeError):
                        pg.restore(corrupt, [MEMBER, ARCHIVED])
                    pg.assert_empty()
                    with self.assertRaises(RuntimeError):
                        pg.restore(backup, [MEMBER])
                    pg.assert_empty()
                    pg.restore(backup, [ARCHIVED, MEMBER])
                    self.assertEqual(pg.inventory(), [MEMBER, ARCHIVED])
                    self.assertEqual(sql("SELECT state||':'||enabled||':'||revision FROM workspaces ORDER BY user_id"),
                                     "stopped:false:5\nstopped:false:10")
                    self.assertEqual(sql("SELECT policy->>'enabled' FROM api_ai_automation_policy"), "false")
                    self.assertEqual(sql("SELECT policy->>'fallbackEnabled' FROM api_ai_automation_policy"), "false")
                    self.assertEqual(sql("SELECT policy->>'dailyCapCents' FROM api_ai_automation_policy"), "30")
                    self.assertEqual(sql("SELECT description FROM pickup_bookings"), "Synthetic appointment")
                    self.assertEqual(sql(f"SELECT status FROM users WHERE id='{ARCHIVED}'"), "archived")
                    for name in TRANSIENT:
                        self.assertEqual(sql(f"SELECT count(*) FROM {name}"), "0")


if __name__ == "__main__":
    unittest.main()
