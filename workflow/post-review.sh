#!/usr/bin/env bash
#
# Posts the review. If an earlier step failed, posts a comment that says why instead.
. "$(dirname "$0")/lib.sh"

log="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID"
[[ -e $state/review.json ]] ||
  jq -n --arg reason "$(<"$state/reason")" --arg log "$log" '{failed: "\($reason) See [the log](\($log))."}' >"$state/failed.json"
body=$state/review.json
[[ -e $body ]] || body=$state/failed.json
status=$(call_proxy /v1/gh/reviews "$body" "$state/posted.json")
echo "HTTP $status: $(<"$state/posted.json")"
[[ $status == 200 && $body != */failed.json ]]
