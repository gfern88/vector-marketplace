#!/bin/sh
set -eu

if [ ! -w /data/chromium ]; then
  echo "vector-browser: /data/chromium must be writable by uid 1000" >&2
  exit 1
fi

Xvfb :99 -screen 0 1440x960x24 -nolisten tcp -noreset &
XVFB_PID=$!

# Wait for the X server to finish initializing before starting clients.
DISPLAY=:99
export DISPLAY
ready=0
attempt=0
while [ "$attempt" -lt 100 ]; do
  if ! kill -0 "$XVFB_PID" 2>/dev/null; then
    echo "vector-browser: Xvfb exited during startup" >&2
    wait "$XVFB_PID" || true
    exit 1
  fi
  if xset q >/dev/null 2>&1; then
    ready=1
    break
  fi
  attempt=$((attempt + 1))
  sleep 0.1
done
if [ "$ready" -ne 1 ]; then
  echo "vector-browser: Xvfb did not become ready" >&2
  exit 1
fi

x11vnc -display :99 -localhost -rfbport 5900 -forever -shared -nopw -quiet &
VNC_PID=$!
websockify --web=/usr/share/novnc 0.0.0.0:6080 127.0.0.1:5900 &
WEBSOCKIFY_PID=$!

cleanup() {
  kill "$CHROMIUM_PID" "$WEBSOCKIFY_PID" "$VNC_PID" "$XVFB_PID" 2>/dev/null || true
  wait "$CHROMIUM_PID" "$WEBSOCKIFY_PID" "$VNC_PID" "$XVFB_PID" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

# Load only the unpacked companion. Connection stays disabled until a user
# reviews its disclosure and chooses Connect Marketplace in the popup.
chromium \
  --user-data-dir=/data/chromium \
  --load-extension=/opt/marketplace/Extension \
  --no-first-run \
  --no-default-browser-check \
  --disable-dev-shm-usage \
  --disable-background-networking \
  --disable-component-update \
  --disable-sync \
  --disable-features=Translate,MediaRouter \
  --window-size=1360,900 \
  about:blank &
CHROMIUM_PID=$!

# Keep the container healthy only while every critical process is alive.
while :; do
  for name in CHROMIUM VNC WEBSOCKIFY XVFB; do
    eval "pid=\$${name}_PID"
    if ! kill -0 "$pid" 2>/dev/null; then
      echo "vector-browser: $name exited unexpectedly" >&2
      wait "$pid" || status=$?
      exit "${status:-1}"
    fi
  done
  sleep 1
done
