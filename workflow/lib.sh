# Shared by the steps of .github/workflows/review.yml. Sourced.
set -euo pipefail

# The user that Claude Code runs as. It has no sudo or Docker access, except for the
# script that runs a command in the dev container.
readonly CLAUDE_USER=krelbot-claude
# Only root can change what is in here.
readonly ROOT_FILES=/usr/lib/krelbot
readonly SHELL_WRAPPER=$ROOT_FILES/shell

# Only the runner's own user can open this.
readonly state=$RUNNER_TEMP/krelbot
mkdir -p -m 700 "$state"

# because REASON : what krelbot's comment says if this step fails from here on.
because() { printf '%s\n' "$1" >"$state/reason"; }
die() { because "$1"; printf '::error::%s\n' "$1"; exit 1; }

# call_proxy PATH BODY_FILE OUT_FILE : prints the HTTP status. Proves which run this is
# with a new identity token from GitHub.
call_proxy() {
  local identity
  identity=$(curl -sSf --retry 3 -H @<(printf 'Authorization: Bearer %s' "$ACTIONS_ID_TOKEN_REQUEST_TOKEN") \
    "$ACTIONS_ID_TOKEN_REQUEST_URL&audience=krelbot-proxy" | jq -r .value)
  curl -sS -o "$3" -w '%{http_code}' -X POST "$PROXY$1" \
    -H @<(printf 'Authorization: Bearer %s' "$identity") -H 'Content-Type: application/json' --data-binary @"$2"
}
