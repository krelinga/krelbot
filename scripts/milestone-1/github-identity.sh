#!/usr/bin/env bash
#
# Milestone 1: prove that a review posted through the GitHub App on behalf of
# the krelbot user behaves the way docs/design.md assumes.
#
# Setup steps: docs/milestone-1.md
set -euo pipefail
umask 077

readonly EXPECTED_LOGIN=krelbot
readonly WEB=https://github.com
readonly API=https://api.github.com
readonly STATE_DIR=${KRELBOT_STATE_DIR:-$HOME/.config/krelbot-milestone-1}
readonly TOKEN_FILE=$STATE_DIR/token.json

usage() {
  cat <<'USAGE'
Usage:
  github-identity.sh login CLIENT_ID      Authorize the app as krelbot and save the token
  github-identity.sh run OWNER/REPO PR    Post both verdicts and check their effect
  github-identity.sh refresh              Rotate the token and check the old one stops working
USAGE
}

die() { printf 'error: %s\n' "$*" >&2; exit 1; }
say() { printf '%s\n' "$*"; }

failures=0
# check DESCRIPTION COMMAND... : report whether COMMAND succeeds, and keep going.
check() {
  local description=$1
  shift
  if "$@"; then
    say "PASS  $description"
  else
    say "FAIL  $description"
    failures=$((failures + 1))
  fi
}

finish() {
  ((failures == 0)) || die "$failures check(s) failed"
  say "All checks passed."
}

# --- HTTP ---------------------------------------------------------------
# Secrets reach curl through file descriptors, never through its arguments,
# which other local processes could read.

STATUS='' BODY=''
split_response() { STATUS=${1##*$'\n'} BODY=${1%$'\n'*}; }

# oauth PATH FORM_BODY
oauth() {
  local response
  # printf, not a here-string, which would append a newline to the last field.
  response=$(printf %s "$2" | curl -sS --max-time 30 -X POST -H 'Accept: application/json' \
    --data-binary @- -w '\n%{http_code}' "$WEB$1") || die "could not reach $WEB"
  split_response "$response"
  if [[ $STATUS != 200 ]] || ! jq -e 'type == "object"' >/dev/null 2>&1 <<<"$BODY"; then
    die "POST $WEB$1 returned HTTP $STATUS ($(jq -r '.error? // "no reason given"' 2>/dev/null <<<"$BODY")). Check the client ID and that Device Flow is enabled."
  fi
}

# api TOKEN METHOD PATH [JSON_BODY] : STATUS is 000 if GitHub could not be reached.
api() {
  local response
  local args=(-sS --max-time 30 -X "$2" -w '\n%{http_code}'
    -H 'Accept: application/vnd.github+json' -H 'X-GitHub-Api-Version: 2022-11-28')
  [[ -z ${4-} ]] || args+=(--data-binary @-)
  response=$(curl "${args[@]}" -H @<(printf 'Authorization: Bearer %s\n' "$1") \
    "$API$3" <<<"${4-}") || response=$'{"message":"could not reach GitHub"}\n000'
  split_response "$response"
}

api_error() { jq -r '.message // "no message"' 2>/dev/null <<<"$BODY" || say "unreadable response"; }

# --- Tokens -------------------------------------------------------------

token_field() { jq -er --arg f "$1" '.[$f]' "$TOKEN_FILE"; }

# save_token CLIENT_ID : store the token response held in BODY.
save_token() {
  jq -e '.access_token and .refresh_token and .expires_in' >/dev/null <<<"$BODY" ||
    die 'GitHub returned a token that does not expire. Turn on expiring user authorization tokens in the app settings, then log in again.'
  mkdir -p "$STATE_DIR"
  jq --arg client_id "$1" '{client_id: $client_id, access_token, refresh_token,
    expires_at: (now + .expires_in | floor)}' <<<"$BODY" >"$TOKEN_FILE.new"
  mv "$TOKEN_FILE.new" "$TOKEN_FILE"
}

rotate_token() {
  local client_id refresh_token error
  client_id=$(token_field client_id)
  refresh_token=$(token_field refresh_token)
  oauth /login/oauth/access_token \
    "client_id=$client_id&grant_type=refresh_token&refresh_token=$refresh_token"
  error=$(jq -r '.error // empty' <<<"$BODY")
  [[ -z $error ]] || die "GitHub refused to refresh the token ($error). Run login again."
  save_token "$client_id"
}

TOKEN=''
load_token() {
  [[ -f $TOKEN_FILE ]] || die "not logged in; run: $0 login CLIENT_ID"
  local expires_at
  expires_at=$(token_field expires_at)
  # Leave time for a whole run, including its 10-minute wait.
  ((expires_at > $(date +%s) + 1800)) || rotate_token
  TOKEN=$(token_field access_token)
}

cmd_login() {
  local client_id=$1 device_code interval expires_in waited=0 error login
  [[ $client_id =~ ^[A-Za-z0-9._-]+$ ]] || die "that does not look like a client ID"

  oauth /login/device/code "client_id=$client_id"
  error=$(jq -r '.error // empty' <<<"$BODY")
  [[ -z $error ]] || die "GitHub refused to start the login ($error). Check the client ID and that Device Flow is enabled."
  device_code=$(jq -er .device_code <<<"$BODY")
  interval=$(jq -er '.interval // 5' <<<"$BODY")
  expires_in=$(jq -er .expires_in <<<"$BODY")

  say "In a browser signed in as $EXPECTED_LOGIN, open $(jq -r .verification_uri <<<"$BODY")"
  say "and enter this code: $(jq -r .user_code <<<"$BODY")"

  while :; do
    ((waited < expires_in)) || die "the code expired; run login again"
    sleep "$interval"
    waited=$((waited + interval))
    oauth /login/oauth/access_token \
      "client_id=$client_id&device_code=$device_code&grant_type=urn:ietf:params:oauth:grant-type:device_code"
    error=$(jq -r '.error // empty' <<<"$BODY")
    case $error in
      '') break ;;
      authorization_pending) ;;
      slow_down) interval=$(jq -r --argjson old "$interval" '.interval // ($old + 5)' <<<"$BODY") ;;
      *) die "authorization failed ($error)" ;;
    esac
  done

  # Check who authorized before saving, so the wrong account's token is never used.
  local token_response=$BODY
  api "$(jq -er .access_token <<<"$BODY")" GET /user
  [[ $STATUS == 200 ]] || die "could not read the authorized user: HTTP $STATUS, $(api_error)"
  login=$(jq -er .login <<<"$BODY")
  [[ $login == "$EXPECTED_LOGIN" ]] ||
    die "authorized as $login, not $EXPECTED_LOGIN. Nothing was saved. Revoke it at $WEB/settings/apps/authorizations, then log in again."
  BODY=$token_response
  save_token "$client_id"
  say "Logged in as $login. Token saved to $TOKEN_FILE"
}

# try_token TOKEN : set STATUS to 200 if GitHub accepts it, or 401 if not. Anything
# else, such as an outage, says nothing about the token.
try_token() {
  api "$1" GET /user
  [[ $STATUS == 200 || $STATUS == 401 ]] ||
    die "inconclusive: GitHub returned HTTP $STATUS, $(api_error). Try again."
}

cmd_refresh() {
  [[ -f $TOKEN_FILE ]] || die "not logged in; run: $0 login CLIENT_ID"
  local old
  old=$(token_field access_token)
  try_token "$old"
  if [[ $STATUS == 401 ]]; then
    # Already expired, so its rejection would prove nothing. Start from a live token.
    rotate_token
    old=$(token_field access_token)
    try_token "$old"
  fi
  [[ $STATUS == 200 ]] || die "could not confirm the current token works: HTTP $STATUS, $(api_error)"
  rotate_token
  TOKEN=$(token_field access_token)
  try_token "$TOKEN"
  check "the new token works" test "$STATUS" = 200
  try_token "$old"
  check "the old token is rejected" test "$STATUS" = 401
  finish
}

# --- Pull request state -------------------------------------------------

# shellcheck disable=SC2016 # $owner and friends are GraphQL variables
readonly PR_QUERY='query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) {
    state isDraft isCrossRepository headRefOid mergeable mergeStateStatus reviewDecision
    author { login }
    reviewRequests(first: 100) { nodes { requestedReviewer { ... on User { login } } } }
  } } }'

PR=''
# Returns 1 on a temporary failure, so that callers can retry.
fetch_pr() {
  local body
  body=$(jq -n --arg query "$PR_QUERY" --arg owner "${REPO%/*}" --arg name "${REPO#*/}" \
    --argjson number "$NUMBER" '{$query, variables: {$owner, $name, $number}}')
  api "$TOKEN" POST /graphql "$body"
  [[ $STATUS != 000 && $STATUS != 5?? ]] || return 1
  [[ $STATUS == 200 ]] || die "could not read the PR: HTTP $STATUS, $(api_error)"
  PR=$(jq -e '.data.repository.pullRequest | select(. != null) |
    .requested = [.reviewRequests.nodes[].requestedReviewer.login? // empty]' <<<"$BODY") ||
    die "could not read $REPO#$NUMBER: $(jq -r '.errors[0].message? // "not found"' <<<"$BODY")"
}

# pr_is FILTER : test the last fetched PR. $me is krelbot's login.
pr_is() { jq -e --arg me "$EXPECTED_LOGIN" "$1" >/dev/null <<<"$PR"; }

# pr_becomes TRIES SECONDS FILTER : GitHub updates PR state asynchronously, so poll.
pr_becomes() {
  local try fetched
  for ((try = 1; try <= $1; try++)); do
    fetched=''
    if fetch_pr; then
      fetched=1
      ! pr_is "$3" || return 0
    fi
    sleep "$2"
  done
  [[ -n $fetched ]] || die "inconclusive: GitHub stopped responding. Try again with a new PR."
  return 1
}

show_pr() {
  jq -r '"      reviewDecision=\(.reviewDecision) mergeStateStatus=\(.mergeStateStatus) requested=\(.requested | join(","))"' <<<"$PR"
}

# post_review EVENT BODY
post_review() {
  local body
  body=$(jq -n --arg event "$1" --arg body "$2" --arg commit_id "$HEAD" '{$event, $body, $commit_id}')
  api "$TOKEN" POST "/repos/$REPO/pulls/$NUMBER/reviews" "$body"
  [[ $STATUS == 200 ]] ||
    die "could not post the review: HTTP $STATUS, $(api_error). Is the app installed on $REPO, and is $EXPECTED_LOGIN a collaborator?"
  check "the review is from $EXPECTED_LOGIN" test "$(jq -r .user.login <<<"$BODY")" = "$EXPECTED_LOGIN"
}

require() { pr_is "$1" || { show_pr; die "$2"; }; }

# shellcheck disable=SC2016 # $me is a jq variable
cmd_run() {
  REPO=$1 NUMBER=$2
  [[ $REPO =~ ^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$ ]] || die "expected OWNER/REPO, got $REPO"
  [[ $NUMBER =~ ^[1-9][0-9]*$ ]] || die "expected a PR number, got $NUMBER"
  load_token

  # Start from a state where only a missing approval blocks the PR. Otherwise the
  # later checks could pass or fail for unrelated reasons.
  pr_becomes 10 3 '.mergeable != "UNKNOWN" and .mergeStateStatus != "UNKNOWN"' ||
    die "GitHub has not finished checking whether the PR can merge; try again"
  require '.state == "OPEN" and (.isDraft | not)' "the PR must be open and not a draft"
  require '.isCrossRepository | not' "the PR must not come from a fork"
  require '.author.login != $me' "the PR must not be written by $EXPECTED_LOGIN"
  require '.mergeable == "MERGEABLE"' "the PR must not have merge conflicts"
  require '.reviewDecision == "REVIEW_REQUIRED" and .mergeStateStatus == "BLOCKED"' \
    "the PR must be blocked waiting for a required approval. Check the branch rule, and use a PR nobody has reviewed."
  require '.requested | index($me)' "request a review from $EXPECTED_LOGIN first"
  HEAD=$(jq -er .headRefOid <<<"$PR")

  say "1. Requesting changes"
  post_review REQUEST_CHANGES 'Krelbot milestone 1 test: requesting changes. No action needed.'
  check "the PR shows changes requested and is blocked" \
    pr_becomes 10 3 '.reviewDecision == "CHANGES_REQUESTED" and .mergeStateStatus == "BLOCKED"'
  check "the pending review request is cleared" pr_becomes 10 3 '.requested | index($me) | not'
  show_pr

  say "2. Re-request a review from $EXPECTED_LOGIN on $WEB/$REPO/pull/$NUMBER (waiting up to 10 minutes)"
  pr_becomes 120 5 '.requested | index($me)' || die "no new review request arrived"

  say "3. Approving"
  post_review APPROVE 'Krelbot milestone 1 test: approving.'
  check "the approval satisfies the branch rule" pr_becomes 10 3 '.reviewDecision == "APPROVED"'
  check "the PR can now merge" \
    pr_becomes 10 3 '.mergeStateStatus | IN("CLEAN", "HAS_HOOKS", "UNSTABLE")'
  check "the second review request is cleared" pr_becomes 10 3 '.requested | index($me) | not'
  show_pr
  finish
}

for tool in curl jq; do
  command -v "$tool" >/dev/null || die "$tool is required"
done

case ${1-}:$# in
  login:2) cmd_login "$2" ;;
  run:3) cmd_run "$2" "$3" ;;
  refresh:1) cmd_refresh ;;
  *) usage >&2; exit 2 ;;
esac
