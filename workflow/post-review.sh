#!/usr/bin/env bash
#
# Posts the review. If an earlier step failed, posts a comment that says why instead. If
# the run was cancelled, as JOB_STATUS says, only tells the proxy, and posts nothing.
. "$(dirname "$0")/lib.sh"

# post FILE : try a few times. This cannot post twice, because the proxy accepts one
# review for each session, and answers 409 after that.
post() {
  local try status
  for try in 1 2 3; do
    ((try == 1)) || sleep $((try * 5))
    status=$(call_proxy /v1/gh/reviews "$1" "$state/posted.json") || status=none
    echo "HTTP $status: $(cat "$state/posted.json" 2>/dev/null)"
    case $status in
      200) return 0 ;;
      4*) return 1 ;; # Another try would get the same answer.
    esac
  done
  return 1
}

if [[ $JOB_STATUS == cancelled ]]; then
  echo '{"cancelled": true}' >"$state/cancelled.json"
  post "$state/cancelled.json"
  exit
fi
if [[ -e $state/review.json ]]; then
  if post "$state/review.json"; then exit 0; fi
  because 'The review is done, but could not be posted.'
fi
log="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID"
jq -n --arg reason "$(<"$state/reason")" --arg log "$log" '{failed: "\($reason) See [the log](\($log))."}' >"$state/failed.json"
post "$state/failed.json" || true
# Without a review, the run has failed, whether or not the comment was posted.
exit 1
