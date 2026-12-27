#!/usr/bin/env bash
# Usage: show.sh PROJECT : list a project's cached files.
set -euo pipefail
root=$(cd "$(dirname "$0")" && pwd)
source "$root/lib.sh"
name=$(project_name "${1-}")
ls "$root/cache/$name"
