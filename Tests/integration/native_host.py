#!/usr/bin/env python3
"""Synthetic protocol and fail-closed checks for the Linux native host."""
import importlib.util
import base64
import hashlib
import json
import os
from pathlib import Path
import socket
import struct
import subprocess
import tempfile
import threading
import unittest

ROOT = Path(__file__).resolve().parents[2]
HOST = ROOT / "apps/native-host/vector_native_host.py"
spec = importlib.util.spec_from_file_location("vector_native_host", HOST)
native = importlib.util.module_from_spec(spec)
spec.loader.exec_module(native)
ORIGIN = f"chrome-extension://{native.ALLOWED_EXTENSION_ID}/"


def frame(value):
    payload = json.dumps(value, separators=(",", ":")).encode()
    return struct.pack("<I", len(payload)) + payload


def recv_frame(sock):
    header = bytearray()
    while len(header) < 4:
        part = sock.recv(4 - len(header))
        if not part:
            return None
        header.extend(part)
    size = struct.unpack("<I", header)[0]
    payload = bytearray()
    while len(payload) < size:
        part = sock.recv(size - len(payload))
        if not part:
            raise EOFError("truncated test frame")
        payload.extend(part)
    return json.loads(payload)


class NativeHostTests(unittest.TestCase):
    def test_little_endian_frame_and_json_validation(self):
        encoded = frame({"event": "hello"})
        self.assertEqual(encoded[:4], struct.pack("<I", len(encoded) - 4))
        self.assertEqual(native.read_frame(__import__("io").BytesIO(encoded)), encoded)
        with self.assertRaises(ValueError):
            native.read_frame(__import__("io").BytesIO(struct.pack("<I", native.MAX_MESSAGE + 1)))
        with self.assertRaises(json.JSONDecodeError):
            native.read_frame(__import__("io").BytesIO(struct.pack("<I", 1) + b"{"))
        with self.assertRaises(EOFError):
            native.read_frame(__import__("io").BytesIO(struct.pack("<I", 4) + b"{}"))
        with self.assertRaises(ValueError):
            native.read_frame(__import__("io").BytesIO(struct.pack("<I", 2) + b"[]"))

    def test_wrong_extension_origin_is_rejected_before_socket_connect(self):
        with tempfile.TemporaryDirectory() as temp:
            path = str(Path(temp) / "missing.sock")
            result = subprocess.run(["python3", str(HOST), "chrome-extension://not-allowed/"],
                                    env={**os.environ, "VECTOR_SOCKET": path},
                                    input=b"", capture_output=True, timeout=5)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(result.stdout, b"")
        self.assertIn(b"rejected extension origin", result.stderr)

    def test_missing_socket_returns_native_unavailable_event(self):
        with tempfile.TemporaryDirectory() as temp:
            path = str(Path(temp) / "missing.sock")
            result = subprocess.run(["python3", str(HOST), ORIGIN],
                                    env={**os.environ, "VECTOR_SOCKET": path},
                                    input=b"", capture_output=True, timeout=5)
        self.assertEqual(result.returncode, 0)
        event = json.loads(result.stdout[4:])
        self.assertEqual(event["event"], "unavailable")
        self.assertEqual(struct.unpack("<I", result.stdout[:4])[0], len(result.stdout) - 4)

    def test_valid_origin_bridges_both_directions_and_preserves_frames(self):
        with tempfile.TemporaryDirectory() as temp:
            path = str(Path(temp) / "chrome.sock")
            server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            server.bind(path)
            server.listen(1)
            request = {"event": "hello", "version": "0.2.31"}
            response = {"event": "ready"}
            observed = {}

            def serve():
                conn, _ = server.accept()
                with conn:
                    observed["request"] = recv_frame(conn)
                    conn.sendall(frame(response))

            thread = threading.Thread(target=serve, daemon=True)
            thread.start()
            result = subprocess.run(["python3", str(HOST), ORIGIN],
                                    env={**os.environ, "VECTOR_SOCKET": path},
                                    input=frame(request), capture_output=True, timeout=5)
            thread.join(timeout=5)
            server.close()
        self.assertEqual(result.returncode, 0, result.stderr.decode())
        self.assertEqual(observed["request"], request)
        self.assertEqual(json.loads(result.stdout[4:]), response)
        self.assertEqual(struct.unpack("<I", result.stdout[:4])[0], len(result.stdout) - 4)

    def test_native_manifest_is_pinned_to_dev_extension_and_system_path(self):
        manifest = json.loads((ROOT / "docker/browser/com.vector.marketplace.json").read_text())
        extension = json.loads((ROOT / "Extension/manifest.json").read_text())
        key_hash = hashlib.sha256(base64.b64decode(extension["key"])).hexdigest()[:32]
        derived_id = "".join(chr(ord("a") + int(char, 16)) for char in key_hash)
        self.assertEqual(derived_id, native.ALLOWED_EXTENSION_ID)
        self.assertEqual(manifest["name"], "com.vector.marketplace")
        self.assertEqual(manifest["type"], "stdio")
        self.assertEqual(manifest["allowed_origins"], [ORIGIN])
        self.assertEqual(manifest["path"], "/usr/local/bin/vector-native-host")
        dockerfile = (ROOT / "docker/browser/Dockerfile").read_text()
        self.assertIn("/etc/chromium/native-messaging-hosts/com.vector.marketplace.json", dockerfile)
        self.assertIn("--load-extension=/opt/marketplace/Extension", (ROOT / "docker/browser/entrypoint.sh").read_text())
        self.assertIn("--user-data-dir=/data/chromium", (ROOT / "docker/browser/entrypoint.sh").read_text())


if __name__ == "__main__":
    unittest.main()
