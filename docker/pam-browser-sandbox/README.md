# PAM Browser Isolation Sandbox

A hardened, ephemeral container that renders an internal web application inside a
locked-down kiosk browser and exposes it over **RDP only**. It backs the PAM
**Web Application** account type's Remote Browser Isolation (RBI) model:

- The gateway proxies (and records) the RDP stream exactly as it does for Windows PAM
  targets, so the recording is produced server-side and is tamper-proof.
- The end user only ever receives **pixels** and sends **input** — no page content,
  cookies, or assets reach their machine, and there is no client-side software.

## What's inside

| Component | Purpose |
| --- | --- |
| `freerdp-shadow-cli` | RDP server that serves the X display over RDP with **NLA/CredSSP** |
| `Xvfb` | Headless X server the kiosk desktop renders into |
| `openbox` | Minimal WM with **no** keybindings/menus (see `rootfs/etc/xdg/openbox/rc.xml`) |
| `chromium` | The kiosk browser, launched full-screen and relaunched if closed |

NLA (not plain TLS) is mandatory because the Infisical gateway's RDP bridge injects the session
password over CredSSP; a TLS-only server (e.g. `xrdp`) can't complete that handshake. NLA is
forced with `/sec:nla` and validated against an NTLM SAM database generated at startup from
`RDP_PASSWORD` with `winpr-hash` (see `rootfs/usr/local/bin/sandbox-entrypoint.sh`).

### Hardening

- **No RDP side channels**: the shadow server exposes only screen + keyboard/mouse; clipboard,
  drive/USB redirection, printing, and audio redirection are not wired up.
- **Browser lockdown** (`chromium` managed policy): downloads blocked, dev tools disabled,
  file/`chrome://`/`devtools://` URLs blocklisted, printing/guest/autofill/password-manager
  off, camera/mic/screen-capture/geolocation denied.
- **No desktop escape**: openbox exposes no keybindings or context menus, and the browser is
  relaunched in a loop so the user is never dropped onto an interactive desktop.
- **Ephemeral**: intended to run once per session and be destroyed on session end. The RDP
  password is injected per session via `RDP_PASSWORD` and never baked into the image.
- **Egress lockdown**: when `EGRESS_PROXY` is set, all browser traffic is forced through the
  egress agent, which enforces the account's allowed-hosts list (see PR4). Without it (pure
  local dev) the browser talks directly.

## Runtime configuration

| Env var | Required | Default | Description |
| --- | --- | --- | --- |
| `TARGET_URL` | yes | — | The internal web app the kiosk browser opens |
| `RDP_PASSWORD` | yes | — | Ephemeral NLA password the gateway authenticates with |
| `RDP_USERNAME` | no | `infisical` | NLA username (only `infisical` is supported) |
| `EGRESS_PROXY` | no | _(direct)_ | http(s) proxy all browser traffic is forced through |

## Local dev

Bring up a static sandbox plus a stand-in internal web app via the `rbi` compose profile:

```bash
docker compose -f docker-compose.dev.yml --profile rbi up --build
```

Then configure the backend (in `.env`) to use it:

```bash
PAM_BROWSER_SANDBOX_DRIVER=static
# host:port the *gateway* connects to (the gateway records the RDP stream). In local dev the
# relay/gateway run on your host via `go run`, so use the published sandbox port on localhost.
PAM_BROWSER_SANDBOX_STATIC_ENDPOINT=127.0.0.1:13389
PAM_BROWSER_SANDBOX_RDP_USERNAME=infisical
PAM_BROWSER_SANDBOX_RDP_PASSWORD=infisical-dev
```

<!-- The endpoint is passed through to the gateway, which is what dials the sandbox's RDP port
to tap the session. It must therefore be reachable from wherever the gateway runs (your host
in local dev), not from the backend container. -->

Launching a Web Application account also requires a gateway and S3 session recording to be
configured on the account's template, exactly like a Windows RDP account.

### Quick smoke test (no backend needed)

Build and run the image, then connect with any NLA-capable RDP client to `localhost:13389`
(user `infisical`, password `infisical-dev`, e.g. `xfreerdp /v:localhost:13389 /u:infisical
/p:infisical-dev /sec:nla /cert:ignore`) and confirm the test app renders and is interactive,
and that clipboard/downloads do not work:

```bash
docker build -t pam-browser-sandbox docker/pam-browser-sandbox
docker run --rm -p 13389:3389 \
  -e TARGET_URL=https://example.com \
  -e RDP_PASSWORD=infisical-dev \
  pam-browser-sandbox
```
