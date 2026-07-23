#!/bin/sh
# Prepares NLA authentication and launches the browser-isolation session for a single
# connection. Fails fast if required configuration is missing so a misconfigured sandbox
# never comes up in an insecure/half-configured state.
set -eu

if [ -z "${TARGET_URL:-}" ]; then
  echo "sandbox: TARGET_URL is required" >&2
  exit 1
fi

if [ -z "${RDP_PASSWORD:-}" ]; then
  echo "sandbox: RDP_PASSWORD is required" >&2
  exit 1
fi

RDP_USERNAME="${RDP_USERNAME:-infisical}"

# The desktop session always runs as the fixed 'infisical' account; only the NLA password is
# rotated per session. Reject any other username to avoid a mismatch with the SAM entry below.
if [ "$RDP_USERNAME" != "infisical" ]; then
  echo "sandbox: only the 'infisical' RDP user is supported" >&2
  exit 1
fi

# Build the NLA SAM database the shadow server validates CredSSP against. FreeRDP's SAM must
# hold the plain NT hash (winpr-hash -v 1); -v 2 emits a username/domain-salted NTLMv2 hash the
# server can't validate against (fails the CredSSP MIC check). No domain is used, matching the
# gateway's connector config (no AD domain for Web Application accounts). Only the NT hash is
# persisted, never the plaintext password.
mkdir -p /run/infisical
winpr-hash -u infisical -p "${RDP_PASSWORD}" -f sam -v 1 > /run/infisical/SAM
chmod 0600 /run/infisical/SAM
chown -R infisical:infisical /run/infisical

# Persist the non-secret runtime knobs for the session script (it runs as the infisical user
# and does not inherit this shell's environment). The password is intentionally NOT written to
# disk; it only survives as the NT hash in the SAM file above.
{
  echo "TARGET_URL='${TARGET_URL}'"
  echo "EGRESS_PROXY='${EGRESS_PROXY:-}'"
} > /opt/sandbox/session.env
chmod 0644 /opt/sandbox/session.env

echo "sandbox: starting RDP (freerdp-shadow) for target ${TARGET_URL}" >&2

# Drop privileges: everything from here (X server, WM, browser, RDP server) runs as infisical.
exec runuser -u infisical -- /opt/sandbox/run-session.sh
