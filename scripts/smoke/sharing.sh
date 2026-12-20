#!/usr/bin/env bash
# Sharing smoke check: the shared HTTPS entrance turns away callers without a
# session, and an invite link from the local entrance lets one in.
# Run after ./scripts/dev/up.sh --share.
set -euo pipefail

local_url="${API_URL:-http://127.0.0.1:8080}"
shared_url="${SHARED_URL:-https://127.0.0.1:${SHARE_PORT:-8443}}"
jar="$(mktemp)"
trap 'rm -f "$jar"' EXIT

fail() { echo "FAIL: $*" >&2; exit 1; }

status="$(curl -sk -o /dev/null -w '%{http_code} %{redirect_url}' -H 'accept: text/html' "${shared_url}/dashboard" || true)"
[[ "$status" == "302 ${shared_url}/join" ]] || fail "unauthenticated dashboard returned '${status}'"

status="$(curl -sk -o /dev/null -w '%{http_code}' "${shared_url}/scan-runs" || true)"
[[ "$status" == "401" ]] || fail "unauthenticated API returned ${status}"

link="$(curl -fsS -X POST "${local_url}/invites" | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>console.log(JSON.parse(d).link))')"
code="${link#*\?}"

status="$(curl -sk -c "$jar" -o /dev/null -w '%{http_code}' "${shared_url}/join?${code}")"
[[ "$status" == "302" ]] || fail "invite link returned ${status}"

status="$(curl -sk -b "$jar" -o /dev/null -w '%{http_code}' "${shared_url}/scan-runs")"
[[ "$status" == "200" ]] || fail "API with session returned ${status}"

status="$(curl -sk -b "$jar" -o /dev/null -w '%{http_code}' "${shared_url}/live/vnc.html")"
[[ "$status" == "200" ]] || fail "live browser with session returned ${status}"

echo "Sharing OK: ${shared_url} (invite links point at ${link%%/join*})"
