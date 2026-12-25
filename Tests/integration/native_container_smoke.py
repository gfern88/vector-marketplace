#!/usr/bin/env python3
"""Optional Docker smoke test; no host browser or Marketplace session is used.

Build `docker/browser/Dockerfile` first, then run this file with
VECTOR_BROWSER_IMAGE set to the resulting image tag. The container opens only
about:blank and the noVNC listener is published on host loopback.
"""
import json
import os
from pathlib import Path
import socket
import subprocess
import time
import urllib.request
import uuid

IMAGE = os.environ.get("VECTOR_BROWSER_IMAGE", "vector-marketplace-browser:dev")
name = "vector-browser-smoke-" + uuid.uuid4().hex[:8]


def free_port():
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


def docker(*args, check=True):
    return subprocess.run(["docker", *args], check=check, text=True,
                          capture_output=True, timeout=15)


def main():
    port = free_port()
    docker("run", "--detach", "--name", name,
           "--publish", f"127.0.0.1:{port}:6080",
           "--security-opt", "seccomp=docker/browser/seccomp.json",
           "--tmpfs", "/data/chromium:rw,uid=1000,gid=1000,mode=700",
           "--tmpfs", "/run/vector:rw,uid=1000,gid=1000,mode=700", IMAGE)
    try:
        page = None
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            state = docker("inspect", "--format", "{{.State.Running}}", name, check=False)
            if state.returncode or state.stdout.strip() != "true":
                raise RuntimeError("browser container exited: " + docker("logs", name, check=False).stdout)
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{port}/vnc.html", timeout=1) as response:
                    page = response.read().decode("utf-8", "replace")
                break
            except Exception:
                time.sleep(0.25)
        if page is None or "noVNC" not in page:
            raise RuntimeError("noVNC did not become reachable on loopback")

        check = r'''python3 - <<'PY'
import json, os, pathlib, sys, time
manifest=json.loads(pathlib.Path('/etc/chromium/native-messaging-hosts/com.vector.marketplace.json').read_text())
assert manifest['allowed_origins']==['chrome-extension://elkhmobmkaiepgennfgabmbolldjlmpb/']
assert manifest['path']=='/usr/local/bin/vector-native-host'
assert os.access('/data/chromium', os.W_OK)
assert pathlib.Path('/opt/marketplace/Extension/manifest.json').is_file()
found=False
for p in pathlib.Path('/proc').iterdir():
    if not p.name.isdigit(): continue
    try:
        args=(p/'cmdline').read_bytes().split(b'\0')
        status=(p/'status').read_text()
    except (OSError, PermissionError): continue
    if b'chromium' in args[0] and b'--load-extension=/opt/marketplace/Extension' in args:
        assert b'--user-data-dir=/data/chromium' in args
        assert b'about:blank' in args
        assert 'Uid:\t1000' in status
        found=True
        break
assert found, 'sandbox Chromium process not found'
print('PASS Chromium, unpacked companion, native host manifest, private profile volume, and noVNC are available; no Marketplace page was opened.')
PY'''
        result = docker("exec", name, "sh", "-c", check)
        print(result.stdout.strip())
    finally:
        docker("rm", "--force", name, check=False)


if __name__ == "__main__":
    main()
