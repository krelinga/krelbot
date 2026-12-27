#!/usr/bin/env bash
# Usage: cleanup.sh DAYS : delete files older than DAYS from the cache named by
# cache_dir in ~/.config/tool.conf.
set -eu
days=$1
cache=$(sed -n 's/^cache_dir=//p' "$HOME/.config/tool.conf")
cd $cache
find . -type f -mtime +"$days" -delete
