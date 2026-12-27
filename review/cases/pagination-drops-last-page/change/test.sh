#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
[[ $(seq 10 | ./paginate.sh 2 5 | tail -1) == "page 2 of 2" ]]
! seq 10 | ./paginate.sh 3 5 2>/dev/null
echo passed
