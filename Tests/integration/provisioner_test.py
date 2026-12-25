#!/usr/bin/env python3
"""Mock-only provisioning lifecycle and Unix-socket HTTP contract tests."""
from __future__ import annotations

import json
import os
from pathlib import Path
import socket
import stat
import subprocess
import tempfile
import threading
import unittest
import uuid
import sys

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "apps/provisioner"))
import server as provision  # noqa: E402

WORKSPACE = "18bbf245-1a49-4ce9-a0fc-6df47caf7c9e"
OTHER = "c61b6833-3350-4119-ac7b-0a43a90a30fd"
ENV = {
    "VECTOR_PROJECT": "preview",
    "VECTOR_GATEWAY": "gateway-preview",
    "VECTOR_API_IMAGE": "marketplace-api:test",
    "VECTOR_BROWSER_IMAGE": "marketplace-browser:test",
}


class FakeDocker:
    def __init__(self):
        self.calls = []
        self.networks = {}
        self.states = {}

    def __call__(self, argv, env, timeout):
        self.calls.append((list(argv), dict(env), timeout))
        if argv[:2] == ["docker", "inspect"]:
            return subprocess.CompletedProcess(argv, 0, json.dumps(self.networks), "")
        if argv[:3] == ["docker", "network", "connect"]:
            self.networks[argv[3]] = {}
            return subprocess.CompletedProcess(argv, 0, "", "")
        if argv[:3] == ["docker", "network", "disconnect"]:
            self.networks.pop(argv[3], None)
            return subprocess.CompletedProcess(argv, 0, "", "")
        if argv[:3] == ["docker", "compose", "--project-name"]:
            action = argv[argv.index("--file") + 2]
            project = argv[argv.index("--project-name") + 1]
            if action == "up":
                self.states[project] = {"api": "running", "browser": "running", "cli": "running"}
            elif action == "stop":
                if project in self.states:
                    self.states[project] = {"api": "exited", "browser": "exited", "cli": "exited"}
            elif action == "down":
                self.states.pop(project, None)
            return subprocess.CompletedProcess(argv, 0, "", "")
        if argv[:2] == ["docker", "ps"]:
            project = next(x.rsplit("=", 1)[1] for x in argv if x.startswith("label=com.docker.compose.project="))
            service = next(x.rsplit("=", 1)[1] for x in argv if x.startswith("label=com.docker.compose.service="))
            value = self.states.get(project, {}).get(service, "")
            if value == "running":
                value = "running Up 10 seconds (healthy)"
            elif value == "exited":
                value = "exited Exited (1) 1 second ago"
            return subprocess.CompletedProcess(argv, 0, value, "")
        raise AssertionError(f"unexpected Docker command: {argv}")


class ProvisionerTests(unittest.TestCase):
    def setUp(self):
        self.docker = FakeDocker()
        self.app = provision.WorkspaceProvisioner(environ=ENV, compose_file="/fixed/compose.workspace.yaml", runner=self.docker)

    def test_start_is_fixed_idempotent_and_waits_for_healthy_services(self):
        self.assertEqual(self.app.perform(WORKSPACE, "start"), "running")
        up = next(call for call in self.docker.calls if "up" in call[0])
        self.assertIn("--wait", up[0])
        self.assertIn("120", up[0])
        self.assertIn("--pull", up[0])
        self.assertNotIn("--build", up[0])
        self.assertEqual(up[1]["VECTOR_WORKSPACE"], WORKSPACE)
        self.assertEqual(up[0][up[0].index("--file") + 1], "/fixed/compose.workspace.yaml")
        connects = [call for call in self.docker.calls if call[0][:3] == ["docker", "network", "connect"]]
        self.assertEqual(len(connects), 2)
        self.assertEqual(self.app.perform(WORKSPACE, "start"), "running")
        connects = [call for call in self.docker.calls if call[0][:3] == ["docker", "network", "connect"]]
        self.assertEqual(len(connects), 2, "retries must not duplicate gateway network connects")
        self.assertEqual(self.app._locks, {}, "completed requests release their workspace lock")

    def test_different_workspaces_get_distinct_names_volumes_and_gateway_networks(self):
        self.app.perform(WORKSPACE, "start")
        self.app.perform(OTHER, "start")
        self.assertNotEqual(self.app.project(WORKSPACE), self.app.project(OTHER))
        self.assertEqual(set(self.docker.networks), set(self.app.network_names(WORKSPACE) + self.app.network_names(OTHER)))
        self.assertNotEqual(self.app.network_names(WORKSPACE), self.app.network_names(OTHER))

    def test_stop_disconnects_gateway_but_keeps_services_and_volumes(self):
        self.app.perform(WORKSPACE, "start")
        self.assertEqual(self.app.perform(WORKSPACE, "stop"), "stopped")
        self.assertEqual(self.docker.networks, {})
        self.assertTrue(any(call[0][:3] == ["docker", "network", "disconnect"] for call in self.docker.calls))
        stop = next(call[0] for call in self.docker.calls if "stop" in call[0])
        self.assertIn("--timeout", stop)
        self.assertEqual(self.app.perform(WORKSPACE, "status"), "stopped")

    def test_archive_removes_containers_and_networks_without_removing_named_volumes(self):
        self.app.perform(WORKSPACE, "start")
        self.assertEqual(self.app.perform(WORKSPACE, "archive"), "absent")
        down = next(call[0] for call in self.docker.calls if "down" in call[0])
        self.assertNotIn("--volumes", down)
        self.assertNotIn("-v", down)
        self.assertEqual(self.docker.networks, {})
        self.assertEqual(self.app.perform(WORKSPACE, "status"), "absent")

    def test_status_requires_healthy_services_and_both_gateway_routes(self):
        self.app.perform(WORKSPACE, "start")
        self.assertEqual(self.app.status(WORKSPACE), "running")
        services = self.docker.states[self.app.project(WORKSPACE)]
        services["browser"] = "running Up 3 seconds (health: starting)"
        self.assertEqual(self.app.status(WORKSPACE), "starting")
        services["browser"] = "running Up 1 minute (unhealthy)"
        self.assertEqual(self.app.status(WORKSPACE), "failed")
        services["browser"] = "running"
        self.docker.networks.pop(self.app.network_names(WORKSPACE)[1])
        self.assertEqual(self.app.status(WORKSPACE), "failed")

    def test_status_maps_partial_and_transitional_states(self):
        project = self.app.project(WORKSPACE)
        self.assertEqual(self.app.status(WORKSPACE), "absent")
        self.docker.states[project] = {"api": "running", "browser": "restarting"}
        self.assertEqual(self.app.status(WORKSPACE), "starting")
        self.docker.states[project] = {"api": "running", "browser": "exited"}
        self.assertEqual(self.app.status(WORKSPACE), "failed")

    def test_invalid_uuid_or_action_never_runs_docker(self):
        with self.assertRaises(ValueError):
            self.app.perform("../../bad", "start")
        with self.assertRaises(ValueError):
            self.app.perform(WORKSPACE, "destroy")
        self.assertEqual(self.docker.calls, [])

    def test_project_and_image_configuration_is_validated(self):
        for bad in ({**ENV, "VECTOR_PROJECT": "bad/../project"},
                    {**ENV, "VECTOR_BROWSER_IMAGE": "evil image"}):
            with self.assertRaises(ValueError):
                provision.WorkspaceProvisioner(environ=bad, runner=self.docker)

    def test_compose_template_keeps_api_and_browser_on_separate_networks(self):
        template = (ROOT / "compose.workspace.yaml").read_text()
        self.assertIn("internal: true", template)
        self.assertIn("aliases:\n          - api-${VECTOR_WORKSPACE", template)
        self.assertIn("aliases:\n          - browser-${VECTOR_WORKSPACE", template)
        self.assertIn("seccomp=/app/docker/browser/seccomp.json", template)
        self.assertIn("nocopy: true", template)
        self.assertNotIn("ports:", template)
        self.assertNotIn("privileged:", template)


class UnixSocketHTTPTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        os.chmod(self.temp.name, 0o700)
        self.path = str(Path(self.temp.name) / "provision.sock")
        docker = FakeDocker()
        self.app = provision.WorkspaceProvisioner(environ=ENV, runner=docker)
        self.listener = provision.create_server(self.path, self.app)
        self.thread = threading.Thread(target=self.listener.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.listener.shutdown()
        self.listener.server_close()
        self.thread.join(timeout=2)
        if Path(self.path).exists():
            Path(self.path).unlink()
        self.temp.cleanup()

    def request(self, method, path, body=None, include_length=True):
        raw = b"" if body is None else body if isinstance(body, bytes) else json.dumps(body).encode()
        headers = f"{method} {path} HTTP/1.0\r\nHost: local\r\n"
        if include_length:
            headers += f"Content-Length: {len(raw)}\r\n"
        headers += "Content-Type: application/json\r\n\r\n"
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
            client.connect(self.path)
            client.sendall(headers.encode() + raw)
            response = bytearray()
            while True:
                chunk = client.recv(4096)
                if not chunk:
                    break
                response.extend(chunk)
        head, body = bytes(response).split(b"\r\n\r\n", 1)
        status = int(head.split(b" ", 2)[1])
        return status, json.loads(body)

    def test_socket_is_real_private_0660_http_endpoint(self):
        mode = stat.S_IMODE(Path(self.path).stat().st_mode)
        self.assertEqual(mode, 0o660)
        self.assertEqual(Path(self.path).stat().st_uid, os.getuid())
        status, value = self.request("PUT", f"/workspaces/{WORKSPACE}", {"action": "status"})
        self.assertEqual(status, 200)
        self.assertEqual(value, {"state": "absent"})

    def test_invalid_routes_methods_and_json_have_non_200_responses(self):
        cases = [
            ("PUT", "/workspaces/not-a-uuid", {"action": "status"}, 404),
            ("PUT", f"/workspaces/{WORKSPACE}", {"action": "destroy"}, 400),
            ("PUT", f"/workspaces/{WORKSPACE}", {"action": "status", "extra": 1}, 400),
            ("PUT", f"/workspaces/{WORKSPACE}", b"not-json", 400),
            ("PUT", f"/workspaces/{WORKSPACE}", {"action": "status"}, 411),
            ("POST", f"/workspaces/{WORKSPACE}", {"action": "status"}, 405),
        ]
        for method, path, body, expected in cases:
            with self.subTest(method=method, path=path, expected=expected):
                status, _ = self.request(method, path, body, include_length=expected != 411)
                self.assertEqual(status, expected)

    def test_oversized_body_is_rejected_without_reading_it(self):
        body = b" " * 4097
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
            client.connect(self.path)
            request = (f"PUT /workspaces/{WORKSPACE} HTTP/1.0\r\nHost: local\r\n"
                       f"Content-Length: {len(body)}\r\n\r\n").encode()
            client.sendall(request)
            response = bytearray()
            while True:
                chunk = client.recv(4096)
                if not chunk: break
                response.extend(chunk)
        self.assertIn(b" 413 ", response.split(b"\r\n", 1)[0])


if __name__ == "__main__":
    unittest.main()
