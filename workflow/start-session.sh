#!/usr/bin/env bash
#
# Starts this run's session with the proxy, which says what to review.
. "$(dirname "$0")/lib.sh"

because 'An unexpected error.'
echo '{}' >"$state/empty.json"
status=$(call_proxy /v1/sessions "$state/empty.json" "$state/session.json")
[[ $status == 200 ]] || die "The proxy did not start a session: HTTP $status, $(jq -r .error.message "$state/session.json" || true)"
echo "::add-mask::$(jq -r .token "$state/session.json")"
jq -r '"commit=\(.commit)"' "$state/session.json" >>"$GITHUB_OUTPUT"
jq '{commit, base, expires_at}' "$state/session.json"
