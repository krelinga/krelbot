#!/usr/bin/env bash
#
# Offline tests for github-identity.sh. A fake curl stands in for GitHub, so
# these check the script's own logic, not GitHub's behavior.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/bin"

printf '#!/bin/sh\nexit 0\n' >"$work/bin/sleep"

# The fake keeps the PR in pr.json and the valid token in valid-token. Scenarios
# change its behavior through the other files that scenario() creates.
cat >"$work/bin/curl" <<'FAKE'
#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' "$*" >>"$FAKE/argv"
url=${*: -1} body='' auth=''
for arg in "$@"; do
  case $arg in
    @-) body=$(cat; echo x) body=${body%x} ;;
    @/dev/fd/*) auth=$(cat "${arg#@}") ;;
  esac
done
reply() { printf '%s\n%s' "$2" "$1"; exit 0; }
# A stray newline would become part of the last form field.
[[ $url != */login/* || $body != *$'\n' ]] || reply 400 '{"error":"newline in form body"}'
edit_pr() { jq "$@" "$FAKE/pr.json" >"$FAKE/pr.new"; mv "$FAKE/pr.new" "$FAKE/pr.json"; }
issue() {
  n=$(($(cat "$FAKE/count") + 1)); echo "$n" >"$FAKE/count"
  echo "ghu_secret$n" >"$FAKE/valid-token"
  reply 200 "{\"access_token\":\"ghu_secret$n\",\"refresh_token\":\"ghr_secret$n\",\"expires_in\":28800}"
}
case $url in
  */login/device/code)
    reply 200 '{"device_code":"dev_secret","user_code":"ABCD-1234","verification_uri":"https://github.com/login/device","expires_in":900,"interval":5}' ;;
  */login/oauth/access_token)
    if [[ $body == *grant_type=refresh_token* ]]; then
      [[ $body == *"refresh_token=ghr_secret$(cat "$FAKE/count")" ]] || reply 200 '{"error":"bad_refresh_token"}'
      issue
    fi
    [[ -e $FAKE/polled ]] || { touch "$FAKE/polled"; reply 200 '{"error":"authorization_pending"}'; }
    issue ;;
esac
[[ $auth == "Authorization: Bearer $(cat "$FAKE/valid-token")" || -e $FAKE/old-tokens-work ]] || reply "$(cat "$FAKE/rejected-status")" '{"message":"Bad credentials"}'
case $url in
  */user) reply 200 "{\"login\":\"$(cat "$FAKE/login")\"}" ;;
  */graphql)
    [[ ! -e $FAKE/outage ]] || reply 502 '<html>Bad Gateway</html>'
    if [[ -e $FAKE/flaky ]]; then
      mv "$FAKE/flaky" "$FAKE/flaky-next"
      reply 502 '<html>Bad Gateway</html>'
    fi
    [[ ! -e $FAKE/flaky-next ]] || mv "$FAKE/flaky-next" "$FAKE/flaky"
    # The owner re-requests the review some time after changes are requested.
    if [[ -e $FAKE/changes-posted ]]; then
      polls=$(($(cat "$FAKE/polls") + 1)); echo "$polls" >"$FAKE/polls"
      ((polls != $(cat "$FAKE/rerequest-after"))) || edit_pr '.reviewRequests.nodes = [{requestedReviewer:{login:"krelbot"}}]'
    fi
    reply 200 "$(jq -c '{data:{repository:{pullRequest:.}}}' "$FAKE/pr.json")" ;;
  */repos/owner/repo/pulls/7/reviews)
    [[ $(jq -r .commit_id <<<"$body") == abc123 ]] || reply 422 '{"message":"wrong commit"}'
    case $(jq -r .event <<<"$body") in
      REQUEST_CHANGES) edit_pr -f "$FAKE/on-changes.jq"; touch "$FAKE/changes-posted" ;;
      APPROVE) edit_pr -f "$FAKE/on-approval.jq"; rm -f "$FAKE/changes-posted"
        [[ ! -e $FAKE/outage-after-approval ]] || touch "$FAKE/outage" ;;
      *) reply 422 '{"message":"unexpected event"}' ;;
    esac
    reply 200 "{\"user\":{\"login\":\"$(cat "$FAKE/reviewer")\"}}" ;;
esac
reply 404 '{"message":"Not Found"}'
FAKE
chmod +x "$work/bin/curl" "$work/bin/sleep"

passed=0
# scenario NAME : start from a clean, correct fake GitHub.
scenario() {
  name=$1
  export FAKE=$work/$name KRELBOT_STATE_DIR=$work/$name/state
  mkdir -p "$FAKE"
  echo 0 >"$FAKE/count"
  echo 0 >"$FAKE/polls"
  echo krelbot >"$FAKE/login"
  : >"$FAKE/valid-token"
  echo krelbot >"$FAKE/reviewer"
  echo 5 >"$FAKE/rerequest-after"
  echo 401 >"$FAKE/rejected-status"
  echo '.reviewDecision = "CHANGES_REQUESTED" | .reviewRequests.nodes = []' >"$FAKE/on-changes.jq"
  echo '.reviewDecision = "APPROVED" | .mergeStateStatus = "CLEAN" | .reviewRequests.nodes = []' >"$FAKE/on-approval.jq"
  cat >"$FAKE/pr.json" <<'JSON'
{"state":"OPEN","isDraft":false,"isCrossRepository":false,"headRefOid":"abc123",
 "mergeable":"MERGEABLE","mergeStateStatus":"BLOCKED","reviewDecision":"REVIEW_REQUIRED",
 "author":{"login":"owner"},"reviewRequests":{"nodes":[{"requestedReviewer":null},{"requestedReviewer":{"login":"krelbot"}}]}}
JSON
}
script() { PATH=$work/bin:$PATH "$here/github-identity.sh" "$@" >"$FAKE/out" 2>&1; }
fail() { printf 'not ok - %s: %s\n' "$name" "$1"; cat "$FAKE/out"; exit 1; }
# expect STATUS TEXT ARGS... : run the script, check its exit status and output.
expect() {
  local want=$1 text=$2 got=0
  shift 2
  script "$@" || got=$?
  [[ $got == "$want" ]] || fail "$1 exited $got, expected $want"
  grep -qF -- "$text" "$FAKE/out" || fail "output lacks: $text"
}
# expect_failures COUNT DESCRIPTION ARGS... : exactly COUNT checks fail, all matching DESCRIPTION.
expect_failures() {
  local count=$1 description=$2
  shift 2
  expect 1 "$count check(s) failed" "$@"
  [[ $(grep -c "^FAIL  $description" "$FAKE/out") == "$count" ]] || fail "expected $count failures of: $description"
}
ok() { passed=$((passed + 1)); printf 'ok - %s\n' "$name"; }

scenario happy-path
expect 0 'Logged in as krelbot' login Iv1.abc
[[ $(stat -c %a "$KRELBOT_STATE_DIR/token.json") == 600 ]] || fail 'token file is not private'
expect 0 'All checks passed.' run owner/repo 7
expect 0 'All checks passed.' refresh
! grep -q secret "$FAKE/argv" || fail 'a secret was passed as a curl argument'
! grep -q secret "$FAKE/out" || fail 'a secret was printed'
ok

scenario wrong-account
echo someone-else >"$FAKE/login"
expect 1 'authorized as someone-else' login Iv1.abc
[[ ! -e $KRELBOT_STATE_DIR/token.json ]] || fail 'saved the wrong account'"'"'s token'
ok

scenario expired-token-is-refreshed
expect 0 'Logged in' login Iv1.abc
jq '.expires_at = 0' "$KRELBOT_STATE_DIR/token.json" >"$FAKE/t" && mv "$FAKE/t" "$KRELBOT_STATE_DIR/token.json"
echo expired >"$FAKE/valid-token"
expect 0 'All checks passed.' run owner/repo 7
ok

scenario expired-token-does-not-fake-a-rejection
expect 0 'Logged in' login Iv1.abc
echo expired >"$FAKE/valid-token"
expect 0 'All checks passed.' refresh
[[ $(cat "$FAKE/count") == 3 ]] || fail 'did not start from a live token'
ok

scenario old-token-still-works
expect 0 'Logged in' login Iv1.abc
touch "$FAKE/old-tokens-work"
expect_failures 1 'the old token is rejected' refresh
ok

scenario temporary-errors-are-retried
expect 0 'Logged in' login Iv1.abc
touch "$FAKE/flaky"
expect 0 'All checks passed.' run owner/repo 7
ok

scenario outage-during-refresh-is-inconclusive
expect 0 'Logged in' login Iv1.abc
echo 502 >"$FAKE/rejected-status"
expect 1 'inconclusive' refresh
! grep -q '^FAIL' "$FAKE/out" || fail 'reported an outage as a failed check'
ok

scenario outage-during-run-is-inconclusive
expect 0 'Logged in' login Iv1.abc
touch "$FAKE/outage-after-approval"
expect 1 'inconclusive' run owner/repo 7
! grep -q '^FAIL' "$FAKE/out" || fail 'reported an outage as a failed check'
ok

scenario changes-do-not-register
expect 0 'Logged in' login Iv1.abc
echo '.reviewRequests.nodes = []' >"$FAKE/on-changes.jq"
echo 15 >"$FAKE/rerequest-after"
expect_failures 1 'the PR shows changes requested' run owner/repo 7
ok

scenario first-request-not-cleared
expect 0 'Logged in' login Iv1.abc
echo '.reviewDecision = "CHANGES_REQUESTED"' >"$FAKE/on-changes.jq"
expect_failures 1 'the pending review request is cleared' run owner/repo 7
ok

scenario second-request-not-cleared
expect 0 'Logged in' login Iv1.abc
echo '.reviewDecision = "APPROVED" | .mergeStateStatus = "CLEAN"' >"$FAKE/on-approval.jq"
expect_failures 1 'the second review request is cleared' run owner/repo 7
ok

scenario approval-does-not-count
expect 0 'Logged in' login Iv1.abc
echo '.mergeStateStatus = "CLEAN" | .reviewRequests.nodes = []' >"$FAKE/on-approval.jq"
expect_failures 1 'the approval satisfies the branch rule' run owner/repo 7
ok

scenario approved-but-still-blocked
expect 0 'Logged in' login Iv1.abc
echo '.reviewDecision = "APPROVED" | .reviewRequests.nodes = []' >"$FAKE/on-approval.jq"
expect_failures 1 'the PR can now merge' run owner/repo 7
ok

scenario wrong-review-author
expect 0 'Logged in' login Iv1.abc
echo 'krelbot-reviews[bot]' >"$FAKE/reviewer"
expect_failures 2 'the review is from krelbot' run owner/repo 7
ok

scenario no-branch-rule
expect 0 'Logged in' login Iv1.abc
jq '.reviewDecision = null | .mergeStateStatus = "CLEAN"' "$FAKE/pr.json" >"$FAKE/t" && mv "$FAKE/t" "$FAKE/pr.json"
expect 1 'Check the branch rule' run owner/repo 7
ok

scenario not-requested
expect 0 'Logged in' login Iv1.abc
jq '.reviewRequests.nodes = []' "$FAKE/pr.json" >"$FAKE/t" && mv "$FAKE/t" "$FAKE/pr.json"
expect 1 'request a review from krelbot first' run owner/repo 7
ok

printf '%s scenarios passed\n' "$passed"
