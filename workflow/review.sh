#!/usr/bin/env bash
#
# Reviews the pull request. Its title and description are in TITLE and DESCRIPTION.
. "$(dirname "$0")/lib.sh"

because 'The review crashed or ran out of time.'
# The proxy decides how long a review may take, and setting up has used some of that.
# Each of the two passes gets half of the rest, except a minute for what is in between.
left=$(($(date -d "$(jq -r .expires_at "$state/session.json")" +%s) - $(date +%s) - 60))
((left >= 120)) || die 'Setting up took so long that no time was left for the review.'
export KRELBOT_TIMEOUT=$((left / 2))s
printf '%s\n\n%s\n' "$TITLE" "$DESCRIPTION" >"$state/description"
CLAUDE_CODE_OAUTH_TOKEN=$(jq -r .token "$state/session.json")
export CLAUDE_CODE_OAUTH_TOKEN ANTHROPIC_BASE_URL=$PROXY/anthropic KRELBOT_CLAUDE_USER=$CLAUDE_USER
if ! "$(dirname "$0")/../review/review.sh" "$(<"$state/folder")" "$(jq -r .base "$state/session.json")" \
  "$state/description" "$state/out" "$SHELL_WRAPPER" 2> >(tee "$state/log" >&2); then
  wait $! || true
  reason=$(sed -n 's/^review\.sh: //p' "$state/log" | tail -1)
  [[ -z $reason ]] || because "$reason"
  exit 1
fi
# Without the container, the reviewer could only read.
because 'The dev container stopped working during the review.'
container_works "$(<"$state/folder")"
because 'The result of the review could not be read.'
jq --arg version "$(claude --version)" '.checked += "\n\nReviewed with \($version)."' \
  "$state/out/review.json" >"$state/finished.json"
mv "$state/finished.json" "$state/review.json"
jq . "$state/review.json"
