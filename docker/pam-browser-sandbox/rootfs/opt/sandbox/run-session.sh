#!/bin/sh
# The desktop session for a browser-isolation sandbox, run as the unprivileged 'infisical'
# user. It brings up a headless X server, a bare window manager, and a kiosk browser, then
# execs FreeRDP's shadow server which serves that display over RDP (NLA) to the gateway.
set -u

# shellcheck disable=SC1091
[ -f /opt/sandbox/session.env ] && . /opt/sandbox/session.env

TARGET_URL="${TARGET_URL:-about:blank}"
EGRESS_PROXY="${EGRESS_PROXY:-}"

export HOME=/home/infisical
export DISPLAY=:0
export XDG_RUNTIME_DIR=/run/infisical
export XAUTHORITY=/run/infisical/Xauthority
mkdir -p "$XDG_RUNTIME_DIR"

# Headless X server the desktop renders into. -ac disables host access control (the display is
# only reachable inside this container's network namespace). The shadow server captures it via
# XDamage/XShm and injects input via XTest.
Xvfb :0 -screen 0 1920x1080x24 -nolisten tcp -ac +extension DAMAGE +extension RANDR &
XVFB_PID=$!

# Stop the container if the X server dies.
trap 'kill "$XVFB_PID" 2>/dev/null || true' TERM INT

# Wait for the X server to accept connections before starting anything that draws to it.
i=0
while [ "$i" -lt 100 ]; do
  if xset q >/dev/null 2>&1; then
    break
  fi
  i=$((i + 1))
  sleep 0.1
done

# Per-session D-Bus so openbox/chromium have a session bus (no system bus is used).
if [ -z "${DBUS_SESSION_BUS_ADDRESS:-}" ]; then
  eval "$(dbus-launch --sh-syntax)"
  export DBUS_SESSION_BUS_ADDRESS DBUS_SESSION_BUS_PID
fi

# Blank the screensaver / disable power management so the desktop never shows anything but the page.
xset s off || true
xset -dpms || true
xset s noblank || true

# Minimal WM with no keybindings/menus (see openbox rc.xml) so there is no way to reach a
# shell, file manager, or another window from inside the session.
openbox --config-file /etc/xdg/openbox/rc.xml &

# Force all browser egress through the egress agent when one is configured; the agent enforces
# the per-account allowed-hosts list. Without it (pure local dev) the browser talks directly.
PROXY_FLAG=""
if [ -n "$EGRESS_PROXY" ]; then
  PROXY_FLAG="--proxy-server=${EGRESS_PROXY}"
fi

# Relaunch loop: if the page/browser is ever closed or crashes, immediately bring it back so
# the user is never dropped onto an empty, potentially-interactive desktop.
(
  while true; do
    chromium \
      --kiosk \
      --incognito \
      --no-first-run \
      --no-default-browser-check \
      --disable-translate \
      --disable-infobars \
      --disable-session-crashed-bubble \
      --disable-pinch \
      --overscroll-history-navigation=0 \
      --noerrdialogs \
      --check-for-update-interval=31536000 \
      --disable-background-networking \
      --no-sandbox \
      --window-size=1920,1080 \
      ${PROXY_FLAG} \
      "$TARGET_URL" || true
    sleep 1
  done
) &

# Foreground: the RDP server.
#   /sec:nla  force NLA/CredSSP as the ONLY security protocol. The gateway injects the session
#             password over CredSSP, which only happens when the server selects HYBRID; without
#             forcing it FreeRDP negotiates down to plain TLS and the injection never runs.
#   +auth     require clients to authenticate (validated against the SAM database below).
#   /sam-file the NTLM SAM the entrypoint built from the session password.
# When it exits the container exits and the sandbox is discarded.
exec freerdp-shadow-cli \
  /bind-address:0.0.0.0 \
  /port:3389 \
  /sec:nla \
  +auth \
  /sam-file:/run/infisical/SAM
