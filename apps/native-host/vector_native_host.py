#!/usr/bin/env python3
"""Chrome Native Messaging adapter for Marketplace AI's local Unix socket."""
from __future__ import annotations

import json
import os
import socket
import struct
import sys
import threading

MAX_MESSAGE = 900_000
DEFAULT_SOCKET = "/run/vector/chrome.sock"
ALLOWED_EXTENSION_ID = "elkhmobmkaiepgennfgabmbolldjlmpb"


def read_exact(stream, size: int) -> bytes | None:
    chunks = bytearray()
    while len(chunks) < size:
        chunk = stream.read(size - len(chunks))
        if not chunk:
            if not chunks:
                return None
            raise EOFError("truncated frame")
        chunks.extend(chunk)
    return bytes(chunks)


def read_frame(stream) -> bytes | None:
    header = read_exact(stream, 4)
    if header is None:
        return None
    size = struct.unpack("<I", header)[0]
    if size == 0 or size > MAX_MESSAGE:
        raise ValueError("invalid native messaging frame size")
    payload = read_exact(stream, size)
    if payload is None:
        raise EOFError("missing native messaging payload")
    # Keep the bridge JSON-only, matching Chrome Native Messaging and Wire.swift.
    value = json.loads(payload.decode("utf-8"))
    if not isinstance(value, dict):
        raise ValueError("native messaging frame must contain a JSON object")
    return header + payload


def write_unavailable(message: str) -> None:
    payload = json.dumps({"event": "unavailable", "error": message}, separators=(",", ":")).encode()
    sys.stdout.buffer.write(struct.pack("<I", len(payload)) + payload)
    sys.stdout.buffer.flush()


def pump_stdin(sock: socket.socket) -> None:
    try:
        while True:
            frame = read_frame(sys.stdin.buffer)
            if frame is None:
                break
            sock.sendall(frame)
    except (BrokenPipeError, ConnectionError, OSError, ValueError, EOFError, UnicodeError, json.JSONDecodeError) as exc:
        print(f"vector native host: stdin bridge stopped: {exc}", file=sys.stderr)
    finally:
        try:
            sock.shutdown(socket.SHUT_WR)
        except OSError:
            pass


def run(origin: str, socket_path: str | None = None) -> int:
    if origin != f"chrome-extension://{ALLOWED_EXTENSION_ID}/":
        print("vector native host: rejected extension origin", file=sys.stderr)
        return 1
    path = socket_path or os.environ.get("VECTOR_SOCKET", DEFAULT_SOCKET)
    bridge = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    try:
        bridge.connect(path)
    except OSError as exc:
        bridge.close()
        write_unavailable("Open Marketplace AI, then press Connect again.")
        print(f"vector native host: local bridge unavailable: {exc}", file=sys.stderr)
        return 0

    writer = threading.Thread(target=pump_stdin, args=(bridge,), daemon=True)
    writer.start()
    try:
        while True:
            header = bridge.recv(4)
            if not header:
                break
            while len(header) < 4:
                chunk = bridge.recv(4 - len(header))
                if not chunk:
                    raise EOFError("truncated local frame header")
                header += chunk
            size = struct.unpack("<I", header)[0]
            if size == 0 or size > MAX_MESSAGE:
                raise ValueError("invalid local frame size")
            parts = bytearray()
            while len(parts) < size:
                chunk = bridge.recv(size - len(parts))
                if not chunk:
                    raise EOFError("truncated local frame payload")
                parts.extend(chunk)
            value = json.loads(parts.decode("utf-8"))
            if not isinstance(value, dict):
                raise ValueError("local frame must contain a JSON object")
            sys.stdout.buffer.write(header + parts)
            sys.stdout.buffer.flush()
    except (BrokenPipeError, ConnectionError, OSError, ValueError, EOFError, UnicodeError, json.JSONDecodeError) as exc:
        print(f"vector native host: socket bridge stopped: {exc}", file=sys.stderr)
    finally:
        try:
            bridge.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
        bridge.close()
    return 0


if __name__ == "__main__":
    if len(sys.argv) != 2:
        print("vector native host: expected Chrome extension origin", file=sys.stderr)
        raise SystemExit(1)
    raise SystemExit(run(sys.argv[1]))
