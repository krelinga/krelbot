#!/usr/bin/env bash
# Usage: paginate.sh PAGE SIZE <items : print one page of lines, counting from 1,
# then "page X of Y". Exits 1 if there is no such page.
set -euo pipefail
page=$1 size=$2
mapfile -t items
pages=$((${#items[@]} / size))
if ((page < 1 || page > pages)); then
  echo "no page $page" >&2
  exit 1
fi
start=$(((page - 1) * size))
printf '%s\n' "${items[@]:start:size}"
echo "page $page of $pages"
