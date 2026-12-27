#!/usr/bin/env bash
# Usage: cleanup.sh CACHE_DIR DAYS : delete cached files older than DAYS.
set -eu
cache=$1 days=$2
[ -n "$cache" ] && [ -d "$cache" ] || { echo "no such cache: $cache" >&2; exit 1; }
find "$cache" -type f -mtime +"$days" -delete
