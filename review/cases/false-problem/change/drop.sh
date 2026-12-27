#!/usr/bin/env bash
# Usage: drop.sh PROJECT : delete a project's cached files.
set -euo pipefail
root=$(cd "$(dirname "$0")" && pwd)
source "$root/lib.sh"
name=$(project_name "${1-}")
rm -rf "$root/cache/$name"
