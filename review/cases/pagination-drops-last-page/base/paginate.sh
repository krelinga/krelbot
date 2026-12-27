#!/usr/bin/env bash
# Usage: paginate.sh PAGE SIZE <items : print one page of lines, counting from 1.
set -euo pipefail
page=$1 size=$2
mapfile -t items
start=$(((page - 1) * size))
printf '%s\n' "${items[@]:start:size}"
