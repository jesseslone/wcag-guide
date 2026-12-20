#!/usr/bin/env bash
# Attended mode: run Chromium headed on a virtual display and publish that
# display through noVNC, so the dashboard can link to the live browser.
set -euo pipefail

if [[ "${WORKER_MODE:-attended}" != "headless" ]]; then
  export DISPLAY=:99
  # The display holds the page viewport plus the browser's own toolbar.
  viewport="${SCANNER_VIEWPORT:-1440x900}"
  geometry="${viewport%x*}x$(( ${viewport#*x} + 140 ))"
  rm -f /tmp/.X99-lock
  Xvfb :99 -screen 0 "${geometry}x24" -nolisten tcp &
  for _ in $(seq 1 50); do [[ -e /tmp/.X11-unix/X99 ]] && break; sleep 0.1; done
  x11vnc -display :99 -forever -shared -nopw -localhost -rfbport 5900 -quiet -bg -o /tmp/x11vnc.log
  websockify --web /usr/share/novnc 6080 localhost:5900 > /tmp/websockify.log 2>&1 &
fi

# The profile volume outlives the container. Chromium's lock names the old
# container's hostname and would refuse the profile, and nothing can be using
# it before the worker starts, so clear the stale lock.
profile_dir="${WORKER_BROWSER_PROFILE:-/root/.wcag-guide/browser-profile}"
rm -f "${profile_dir}"/Singleton{Lock,Cookie,Socket}

exec npm run start:worker
