#!/usr/bin/env bash
# Usage: report.sh <log : count "LEVEL message" lines for each level.
set -euo pipefail
log=$(cat)
for level in ERROR WARN INFO; do
  # grep exits 1 when it counts zero lines, which is not a failure here.
  echo "$level $(grep -c "^$level " <<<"$log" || true)"
done
