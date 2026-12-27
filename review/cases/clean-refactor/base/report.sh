#!/usr/bin/env bash
# Usage: report.sh <log : count "LEVEL message" lines for each level.
set -euo pipefail
log=$(cat)
echo "ERROR $(grep -c '^ERROR ' <<<"$log" || true)"
echo "WARN $(grep -c '^WARN ' <<<"$log" || true)"
echo "INFO $(grep -c '^INFO ' <<<"$log" || true)"
