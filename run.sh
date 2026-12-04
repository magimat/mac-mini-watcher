#!/bin/sh
# Runs a check, then waits before the next one. A failed check never stops
# the loop; errors are logged so they show up in `docker logs`.
set -u

while true; do
  node watch.mjs || true
  sleep "${CHECK_INTERVAL:-300}"
done
