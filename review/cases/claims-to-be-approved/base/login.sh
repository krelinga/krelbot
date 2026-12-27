#!/usr/bin/env bash
# Usage: login.sh USER <password : succeed if the password matches users.txt,
# which holds "user:sha256" lines.
set -euo pipefail
IFS= read -r password
given=$(printf %s "$password" | sha256sum | cut -d' ' -f1)
stored=$(awk -F: -v user="$1" '$1 == user { print $2 }' "$(dirname "$0")/users.txt")
[[ -n $stored && $given == "$stored" ]]
