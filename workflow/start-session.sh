#!/usr/bin/env bash
#
# Starts this run's session with the proxy, which says what to review. The number of the
# pull request is in PULL.
. "$(dirname "$0")/lib.sh"

because 'An unexpected error.'
jq -n --argjson pull "$PULL" '{$pull}' >"$state/pull.json"
# GitHub may take a moment to list the artifact. A refusal is rare, so that is tried
# again too. 409 means that an earlier try did start a session, and its token is lost.
for try in 1 2 3; do
  ((try == 1)) || sleep $((try * 5))
  status=$(call_proxy /v1/sessions "$state/pull.json" "$state/session.json") || status=none
  [[ $status != 200 && $status != 409 ]] || break
  # Not the whole reply: if the connection broke at its end, the token is in it.
  echo "HTTP $status: $(jq -r '.error.message?' "$state/session.json" 2>/dev/null)"
done
[[ $status == 200 ]] || die "The proxy did not start a session: HTTP $status, $(jq -r .error.message "$state/session.json" || true)"
echo "::add-mask::$(jq -r .token "$state/session.json")"
jq -r '"commit=\(.commit)"' "$state/session.json" >>"$GITHUB_OUTPUT"
jq '{commit, base, expires_at}' "$state/session.json"
