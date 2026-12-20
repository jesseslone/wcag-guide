#!/usr/bin/env bash
# Attended-mode smoke check: the worker runs a headed browser on its virtual
# display, and the app serves that display's noVNC client under /live/.
# Run after ./scripts/dev/up.sh (attended, the default).
set -euo pipefail

api_url="${API_URL:-http://127.0.0.1:8080}"

# Reads the whole log before matching: under pipefail, grep -q exiting early
# would fail the pipeline whenever the log is long.
worker_started_attended() {
  local logs
  logs="$(docker compose logs worker 2>&1)"
  grep -q "worker started in attended mode" <<<"$logs"
}

for _ in $(seq 1 30); do
  worker_started_attended && break
  sleep 1
done
if ! worker_started_attended; then
  echo "FAIL: worker is not in attended mode" >&2
  exit 1
fi

status="$(curl -s -o /dev/null -w '%{http_code}' "${api_url}/live/vnc.html")"
if [[ "$status" != "200" ]]; then
  echo "FAIL: ${api_url}/live/vnc.html returned ${status}" >&2
  exit 1
fi

upgrade="$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 \
  -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' \
  -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' "${api_url}/live/websockify" || true)"
if [[ "$upgrade" != "101" ]]; then
  echo "FAIL: live browser websocket upgrade returned ${upgrade}" >&2
  exit 1
fi

# The browser profile volume outlives the container: a recreated worker must
# still be able to open it and scan.
docker compose up -d --force-recreate worker >/dev/null 2>&1
for _ in $(seq 1 30); do
  worker_started_attended && break
  sleep 1
done
run_id="$(curl -fsS -X POST "${api_url}/scan-runs" -H 'content-type: application/json' -d '{
  "scan_target": {"site_key": "demo-site", "environment": "local", "branch": "main", "base_url": "http://demo-site:8081"},
  "scan_options": {"max_pages": 2, "max_depth": 1, "concurrency": 1, "retries": 0, "path_allowlist": [], "path_denylist": [], "query_param_allowlist": []}
}' | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>console.log(JSON.parse(d).run.id))')"
for _ in $(seq 1 60); do
  state="$(curl -fsS "${api_url}/scan-runs/${run_id}" | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>console.log(JSON.parse(d).run.state))')"
  [[ "$state" == "completed" || "$state" == "failed" ]] && break
  sleep 2
done
if [[ "$state" != "completed" ]]; then
  echo "FAIL: attended scan after worker restart ended ${state}" >&2
  exit 1
fi

echo "Live browser OK: ${api_url}/live/vnc.html"
