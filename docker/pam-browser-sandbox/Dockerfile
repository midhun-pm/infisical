# Hardened, ephemeral remote-browser-isolation sandbox for the PAM "Web Application"
# account type. It exposes a single RDP endpoint whose only content is a locked-down
# kiosk browser pointed at an internal web app. The gateway proxies (and records) the
# RDP stream exactly as it does for Windows PAM targets, so nothing about the page ever
# reaches the end user's machine except pixels, and the recording is produced
# server-side and is tamper-proof.
#
# The RDP front door is FreeRDP's shadow server, which serves an existing X11 display
# over RDP with NLA/CredSSP security. NLA is required because the Infisical gateway's RDP
# bridge injects the session password over CredSSP; a server that only spoke plain TLS
# (e.g. xrdp) can't complete that handshake.
#
# This image is intended to be run once per session and destroyed on session end.
FROM debian:bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive

# xvfb: headless X server the kiosk desktop renders into.
# freerdp2-shadow-x11: `freerdp-shadow-cli`, an RDP server that captures the X display and
#   speaks NLA (CredSSP) so the gateway can inject the ephemeral session password.
# winpr-utils: `winpr-hash`, used to build the NLA SAM database from the session password.
# openbox: a minimal window manager (no taskbar/menus to escape into).
# chromium: the browser rendered to the user.
# dbus-x11 / x11-xserver-utils: session plumbing chromium/openbox expect.
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    xvfb \
    freerdp2-shadow-x11 \
    winpr-utils \
    openbox \
    chromium \
    dbus-x11 \
    x11-xserver-utils \
    ca-certificates \
    fonts-liberation \
    tini \
  && apt-get clean \
  && rm -rf /var/lib/apt/lists/*

# The unprivileged user the X server, desktop session, browser, and RDP server all run as.
# NLA authenticates against a SAM database (not this system account); the account only exists
# so nothing in the session runs as root.
RUN useradd --create-home --shell /usr/sbin/nologin infisical \
  && mkdir -p /run/infisical \
  && chown -R infisical:infisical /home/infisical /run/infisical

# Static configuration baked into the image (kiosk session, chromium policy, openbox config).
COPY rootfs/ /

RUN chmod +x /usr/local/bin/sandbox-entrypoint.sh /opt/sandbox/run-session.sh

# Runtime configuration (overridable at launch by the orchestrator/driver):
#   TARGET_URL     the internal web app the kiosk browser opens (required)
#   RDP_USERNAME   NLA username the gateway connects with (default: infisical)
#   RDP_PASSWORD   NLA password the gateway connects with (required)
#   EGRESS_PROXY   optional http(s) proxy (the egress agent) all browser traffic is forced through
ENV TARGET_URL="" \
    RDP_USERNAME="infisical" \
    RDP_PASSWORD="" \
    EGRESS_PROXY=""

EXPOSE 3389

# tini reaps zombies (the session spawns Xvfb, openbox, chromium helpers); the entrypoint
# wires up NLA + the desktop and execs the shadow server in the foreground so the container
# lifetime == the RDP server lifetime.
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/sandbox-entrypoint.sh"]
