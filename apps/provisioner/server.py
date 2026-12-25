#!/usr/bin/env python3
"""Private Unix-socket control plane for isolated workspace Compose projects."""
from __future__ import annotations

from http.server import BaseHTTPRequestHandler, HTTPServer
import errno
from contextlib import contextmanager
import json
import os
from pathlib import Path
import re
import socket
import socketserver
import stat
import subprocess
import threading
from typing import Callable
import uuid

COMPOSE_FILE = "/app/compose.workspace.yaml"
SOCKET_PATH = "/run/control/provision.sock"
VALID_ACTIONS = {"start", "stop", "archive", "status"}
WORKSPACE_RE = re.compile(r"^/workspaces/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$")
PROJECT_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,11}$")
IMAGE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,255}$")


class ProvisionError(RuntimeError):
    pass


class DockerCommandError(ProvisionError):
    pass


Runner = Callable[[list[str], dict[str, str], int], subprocess.CompletedProcess[str]]


def _run(argv: list[str], env: dict[str, str], timeout: int) -> subprocess.CompletedProcess[str]:
    try:
        result = subprocess.run(argv, env=env, capture_output=True, text=True,
                                timeout=timeout, check=False)
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise DockerCommandError("Docker command failed or timed out.") from exc
    if result.returncode != 0:
        # Do not return CLI output: it may include user paths or daemon details.
        raise DockerCommandError("Docker command failed.")
    return result


class WorkspaceProvisioner:
    def __init__(self, *, environ: dict[str, str] | None = None,
                 compose_file: str = COMPOSE_FILE, runner: Runner = _run):
        self.base_env = dict(os.environ if environ is None else environ)
        self.compose_file = compose_file
        self.runner = runner
        self.prefix = self.base_env.get("VECTOR_PROJECT", "vector")
        if not PROJECT_RE.fullmatch(self.prefix):
            raise ValueError("VECTOR_PROJECT must be lowercase letters, digits, and dashes; max 12 characters.")
        self.gateway = self.base_env.get("VECTOR_GATEWAY", "gateway")
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,127}", self.gateway):
            raise ValueError("VECTOR_GATEWAY is invalid.")
        for key in ("VECTOR_API_IMAGE", "VECTOR_BROWSER_IMAGE"):
            if not IMAGE_RE.fullmatch(self.base_env.get(key, "")):
                raise ValueError(f"{key} must name a prebuilt image.")
        self._locks: dict[str, tuple[threading.Lock, int]] = {}
        self._locks_guard = threading.Lock()

    @contextmanager
    def _workspace_lock(self, workspace: str):
        with self._locks_guard:
            entry = self._locks.get(workspace)
            lock = entry[0] if entry else threading.Lock()
            self._locks[workspace] = (lock, (entry[1] if entry else 0) + 1)
        lock.acquire()
        try:
            yield
        finally:
            lock.release()
            with self._locks_guard:
                current = self._locks.get(workspace)
                if current and current[0] is lock:
                    if current[1] == 1:
                        self._locks.pop(workspace, None)
                    else:
                        self._locks[workspace] = (lock, current[1] - 1)

    def project(self, workspace: str) -> str:
        return f"{self.prefix}-{workspace.replace('-', '')}"

    def network_names(self, workspace: str) -> tuple[str, str]:
        base = f"{self.prefix}-{workspace}"
        return f"{base}-api", f"{base}-browser"

    def env(self, workspace: str) -> dict[str, str]:
        values = dict(self.base_env)
        values.update({"VECTOR_PROJECT": self.prefix, "VECTOR_WORKSPACE": workspace})
        return values

    def compose(self, workspace: str, *args: str, timeout: int = 150) -> subprocess.CompletedProcess[str]:
        argv = ["docker", "compose", "--project-name", self.project(workspace),
                "--file", self.compose_file, *args]
        return self.runner(argv, self.env(workspace), timeout)

    def _gateway_networks(self) -> dict[str, object]:
        result = self.runner(["docker", "inspect", "--format",
                              "{{json .NetworkSettings.Networks}}", self.gateway],
                             self.base_env, 20)
        try:
            value = json.loads(result.stdout.strip())
            return value if isinstance(value, dict) else {}
        except json.JSONDecodeError as exc:
            raise DockerCommandError("Could not read the gateway network state.") from exc

    def connect_gateway(self, workspace: str) -> None:
        attached = self._gateway_networks()
        for network in self.network_names(workspace):
            if network in attached:
                continue
            self.runner(["docker", "network", "connect", network, self.gateway], self.base_env, 30)

    def disconnect_gateway(self, workspace: str) -> None:
        attached = self._gateway_networks()
        for network in self.network_names(workspace):
            if network in attached:
                self.runner(["docker", "network", "disconnect", network, self.gateway], self.base_env, 30)

    def status(self, workspace: str) -> str:
        states: list[list[str]] = []
        project = self.project(workspace)
        for service in ("api", "browser", "cli"):
            result = self.runner([
                "docker", "ps", "--all",
                "--filter", f"label=com.docker.compose.project={project}",
                "--filter", f"label=com.docker.compose.service={service}",
                "--format", "{{.State}} {{.Status}}",
            ], self.base_env, 20)
            services = []
            for line in result.stdout.splitlines():
                state, _, detail = line.strip().lower().partition(" ")
                if state == "running" and "(healthy)" not in detail:
                    state = "starting" if "starting" in detail else "unhealthy"
                if state:
                    services.append(state)
            states.append(services)
        if not any(states):
            return "absent"
        if all(service == ["running"] for service in states):
            attached = self._gateway_networks()
            return "running" if all(net in attached for net in self.network_names(workspace)) else "failed"
        all_states = [item for service in states for item in service]
        if all(len(service) == 1 for service in states) and all(s in {"exited", "dead"} for s in all_states):
            return "stopped"
        if any(s in {"created", "restarting", "removing", "starting"} for s in all_states):
            return "starting"
        return "failed"

    def perform(self, workspace: str, action: str) -> str:
        if not re.fullmatch(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", workspace):
            raise ValueError("Workspace must be a canonical lowercase UUID.")
        try:
            if str(uuid.UUID(workspace)) != workspace:
                raise ValueError("Workspace must be a canonical lowercase UUID.")
        except ValueError as exc:
            raise ValueError("Workspace must be a canonical lowercase UUID.") from exc
        if action not in VALID_ACTIONS:
            raise ValueError("Action must be start, stop, archive, or status.")
        with self._workspace_lock(workspace):
            if action == "status":
                return self.status(workspace)
            if action == "start":
                # up is safe to repeat after a partial failure; --wait does not
                # report success until both Compose healthchecks are passing.
                self.compose(workspace, "up", "--detach", "--wait", "--wait-timeout", "120",
                             "--pull", "never", timeout=150)
                self.connect_gateway(workspace)
                return "running"
            try:
                # Remove gateway routes first, including before `down`, so the
                # private project networks can be removed without stale peers.
                self.disconnect_gateway(workspace)
            except DockerCommandError:
                # Stop still closes the workspace if gateway repair raced with
                # a recreate; a retry can complete network cleanup afterwards.
                self.compose(workspace, "stop", "--timeout", "15", timeout=30)
                raise
            if action == "stop":
                self.compose(workspace, "stop", "--timeout", "15", timeout=30)
                return self.status(workspace)
            self.compose(workspace, "down", "--timeout", "15", timeout=45)
            return "absent"


class ProvisionRequestHandler(BaseHTTPRequestHandler):
    server_version = "VectorProvisioner/1"
    sys_version = ""

    @property
    def provisioner(self) -> WorkspaceProvisioner:
        return self.server.provisioner  # type: ignore[attr-defined]

    def _reply(self, status: int, value: dict[str, str]) -> None:
        body = json.dumps(value, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_PUT(self) -> None:
        match = WORKSPACE_RE.fullmatch(self.path)
        if not match:
            self._reply(404, {"error": "Workspace route not found."})
            return
        raw_length = self.headers.get("Content-Length")
        if raw_length is None:
            self._reply(411, {"error": "Content-Length is required."})
            return
        try:
            length = int(raw_length)
        except ValueError:
            self._reply(400, {"error": "Invalid request body length."})
            return
        if length < 0 or length > 4096:
            self._reply(413, {"error": "Request body is too large."})
            return
        try:
            body = json.loads(self.rfile.read(length))
        except (json.JSONDecodeError, UnicodeDecodeError):
            self._reply(400, {"error": "Request body must be JSON."})
            return
        if not isinstance(body, dict) or set(body) != {"action"} or not isinstance(body.get("action"), str):
            self._reply(400, {"error": "Request must contain one action."})
            return
        try:
            state = self.provisioner.perform(match.group(1), body["action"])
        except ValueError as exc:
            self._reply(400, {"error": str(exc)})
            return
        except DockerCommandError:
            self._reply(503, {"error": "Workspace provisioning is temporarily unavailable."})
            return
        self._reply(200, {"state": state})

    def do_POST(self) -> None: self._reply(405, {"error": "Use PUT."})
    def do_GET(self) -> None: self._reply(405, {"error": "Use PUT."})
    def do_DELETE(self) -> None: self._reply(405, {"error": "Use PUT."})

    def log_message(self, fmt: str, *args: object) -> None:
        # Avoid logging request bodies, paths, or user identifiers.
        print("provisioner: request handled", file=__import__("sys").stderr)


class ThreadingUnixHTTPServer(socketserver.ThreadingMixIn, HTTPServer):
    address_family = socket.AF_UNIX
    daemon_threads = True
    allow_reuse_address = False

    def __init__(self, path: str, provisioner: WorkspaceProvisioner):
        self.provisioner = provisioner
        super().__init__(path, ProvisionRequestHandler)

    def server_bind(self) -> None:
        # HTTPServer.server_bind expects a (host, port) tuple; AF_UNIX takes
        # the pathname directly and has no host or port to resolve.
        self.socket.bind(self.server_address)
        self.server_name = "localhost"
        self.server_port = 0


def create_server(path: str, provisioner: WorkspaceProvisioner) -> ThreadingUnixHTTPServer:
    location = Path(path)
    parent = location.parent
    parent_stat = parent.stat()
    if not stat.S_ISDIR(parent_stat.st_mode) or parent_stat.st_uid != os.getuid() or parent_stat.st_mode & 0o027:
        raise RuntimeError("Provisioning socket directory must be private and owned by uid 1000.")
    if location.exists() or location.is_symlink():
        existing = location.lstat()
        if not stat.S_ISSOCK(existing.st_mode) or existing.st_uid != os.getuid():
            raise RuntimeError("Refusing to replace an unexpected provisioning socket path.")
        probe = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        try:
            probe.connect(str(location))
            raise RuntimeError("Provisioner is already running.")
        except OSError as exc:
            if exc.errno != errno.ECONNREFUSED:
                raise
            location.unlink()
        finally:
            probe.close()
    server = ThreadingUnixHTTPServer(str(location), provisioner)
    os.chmod(location, 0o660)
    return server


def serve(path: str = SOCKET_PATH, provisioner: WorkspaceProvisioner | None = None) -> None:
    server = create_server(path, provisioner or WorkspaceProvisioner())
    try:
        server.serve_forever(poll_interval=0.25)
    finally:
        server.server_close()
        location = Path(path)
        if location.exists() and location.is_socket():
            location.unlink()


if __name__ == "__main__":
    serve(os.environ.get("VECTOR_PROVISION_SOCKET", SOCKET_PATH))
