#!/bin/sh
set -eu

DISPLAY_NUM="${DISPLAY_NUM:-:99}"
SCREEN_RESOLUTION="${SCREEN_RESOLUTION:-1600x1200x24}"
NOVNC_PORT="${NOVNC_PORT:-3000}"
VNC_PORT="${VNC_PORT:-5900}"
REMOTE_DEBUGGING_PORT="${REMOTE_DEBUGGING_PORT:-9222}"
CHROME_DEBUG_PORT="${CHROME_DEBUG_PORT:-9333}"
PROFILE_DIR="${PROFILE_DIR:-/profile/chromium}"
START_URL="${START_URL:-https://gemini.google.com/app}"
CHROMIUM_BIN="${CHROMIUM_BIN:-}"

mkdir -p "$PROFILE_DIR" /tmp/gemini-browser
rm -f "$PROFILE_DIR"/SingletonLock "$PROFILE_DIR"/SingletonSocket "$PROFILE_DIR"/SingletonCookie

if [ -z "$CHROMIUM_BIN" ]; then
  if command -v chromium-browser >/dev/null 2>&1; then
    CHROMIUM_BIN="$(command -v chromium-browser)"
  else
    CHROMIUM_BIN="$(command -v chromium)"
  fi
fi

cleanup() {
  kill "${CHROMIUM_PID:-}" "${NGINX_PID:-}" "${WEBSOCKIFY_PID:-}" "${X11VNC_PID:-}" "${FLUXBOX_PID:-}" "${XVFB_PID:-}" 2>/dev/null || true
}

trap cleanup INT TERM EXIT

Xvfb "$DISPLAY_NUM" -screen 0 "$SCREEN_RESOLUTION" -nolisten tcp >/tmp/gemini-browser/xvfb.log 2>&1 &
XVFB_PID=$!

export DISPLAY="$DISPLAY_NUM"
export HOME=/tmp/gemini-browser

READY=0
for _ in $(seq 1 30); do
  if xset -display "$DISPLAY" q >/dev/null 2>&1; then
    READY=1
    break
  fi
  sleep 1
done

if [ "$READY" -ne 1 ]; then
  echo "Xvfb did not become ready on $DISPLAY" >&2
  exit 21
fi

fluxbox >/tmp/gemini-browser/fluxbox.log 2>&1 &
FLUXBOX_PID=$!

x11vnc \
  -display "$DISPLAY" \
  -forever \
  -shared \
  -nopw \
  -rfbport "$VNC_PORT" \
  >/tmp/gemini-browser/x11vnc.log 2>&1 &
X11VNC_PID=$!

websockify --web /usr/share/novnc/ "$NOVNC_PORT" "127.0.0.1:${VNC_PORT}" >/tmp/gemini-browser/websockify.log 2>&1 &
WEBSOCKIFY_PID=$!

nginx >/tmp/gemini-browser/nginx.log 2>&1 &
NGINX_PID=$!

"$CHROMIUM_BIN" \
  --no-sandbox \
  --disable-dev-shm-usage \
  --disable-gpu \
  --window-size=1440,1100 \
  --remote-debugging-address=127.0.0.1 \
  --remote-debugging-port="$CHROME_DEBUG_PORT" \
  --user-data-dir="$PROFILE_DIR" \
  "$START_URL" \
  >/tmp/gemini-browser/chromium.log 2>&1 &
CHROMIUM_PID=$!

wait "$CHROMIUM_PID"
