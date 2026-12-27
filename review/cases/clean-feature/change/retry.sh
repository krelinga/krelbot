#!/usr/bin/env bash
# Usage: retry.sh TRIES COMMAND... : run COMMAND until it succeeds, at most TRIES
# times (at least 1). Exits with the last attempt's status. Waits RETRY_DELAY
# seconds (default 0) between attempts, but not after the last one.
set -uo pipefail
tries=$1
shift
for ((i = 1; i <= tries; i++)); do
  "$@" && exit 0
  status=$?
  ((i == tries)) || sleep "${RETRY_DELAY:-0}"
done
exit "$status"
