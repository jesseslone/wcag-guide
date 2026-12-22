#!/usr/bin/env bash
set -euo pipefail

# Default: attended scans. The worker runs a headed browser on a virtual
# display; the dashboard links to it live (/live/) so a person can watch a scan
# and clear site checks.
# --headless: the worker runs its own headless browser (smoke tests, CI).
# --share: also open the shared HTTPS entrance (port 8443) to the network, so
# people you invite (link or PIN from the dashboard) can watch and help.
for arg in "$@"; do
  case "$arg" in
    --headless)
      export WORKER_MODE=headless
      export LIVE_BROWSER_URL=""
      ;;
    --share)
      export SHARE_ENABLED=true
      export SHARE_BIND_ADDRESS=0.0.0.0
      export SHARE_URL="${SHARE_URL:-https://$(hostname):${SHARE_PORT:-8443}}"
      ;;
    *)
      echo "Unknown option: $arg (use --headless and/or --share)" >&2
      exit 2
      ;;
  esac
done

docker compose build app worker demo-site
docker compose up -d --renew-anon-volumes db demo-site

for _ in $(seq 1 30); do
  if docker compose exec -T db pg_isready -U wcag_guide -d wcag_guide >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

./scripts/db/migrate.sh
./scripts/dev/seed-demo-target.sh
docker compose up -d --renew-anon-volumes app worker

until curl -fsS http://127.0.0.1:${APP_PORT:-8080}/healthz >/dev/null 2>&1; do
  sleep 1
done

echo "Local stack is ready."
echo "API: http://127.0.0.1:${APP_PORT:-8080}"
echo "Demo target: http://127.0.0.1:${DEMO_SITE_PORT:-8081}"
if [[ "${SHARE_ENABLED:-false}" == "true" ]]; then
  echo "Sharing: ${SHARE_URL} (invite people from the dashboard's Invite button)"
fi
if [[ "${WORKER_MODE:-attended}" == "headless" ]]; then
  echo "Worker: headless. Smoke test: ./scripts/smoke/full-lifecycle.sh"
else
  echo "Worker: attended. Live browser: http://127.0.0.1:${APP_PORT:-8080}/live/vnc.html (linked from active runs)"
  echo "Smoke test needs the headless worker: ./scripts/dev/up.sh --headless"
fi
