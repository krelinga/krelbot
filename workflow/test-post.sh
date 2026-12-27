#!/usr/bin/env bash
#
# Offline tests of post-review.sh, with a fake curl that gives canned answers.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/bin"
printf '#!/bin/sh\n' >"$work/bin/sleep"
# GitHub's identity token, or the next status in $FAKE/answers. Keeps what was sent.
cat >"$work/bin/curl" <<'CURL'
#!/usr/bin/env bash
if [[ $* == *audience=* ]]; then
  [[ ! -e $FAKE/no-identity ]] || exit 22
  echo '{"value":"identity"}'
  exit
fi
read -r answer <"$FAKE/answers"
sed -i 1d "$FAKE/answers"
for argument; do [[ $argument != @*.json ]] || jq -r 'if .failed then "comment: \(.failed)" else "review" end' "${argument#@}" >>"$FAKE/sent"; done
[[ $answer != dropped ]] || exit 56
printf %s "$answer"
CURL
chmod +x "$work"/bin/*
export FAKE=$work/fake PROXY=http://proxy.test ACTIONS_ID_TOKEN_REQUEST_TOKEN=t ACTIONS_ID_TOKEN_REQUEST_URL=http://identity.test/? \
  GITHUB_SERVER_URL=https://github.test GITHUB_REPOSITORY=o/r GITHUB_RUN_ID=1 RUNNER_TEMP=$work/fake/temp

# check NAME finished|failed WANTED_EXIT WANTED_SENT ANSWER...
check() {
  local name=$1 review=$2 wanted_exit=$3 wanted=$4 status=0 sent
  shift 4
  rm -rf "$FAKE"
  mkdir -p "$RUNNER_TEMP/krelbot"
  touch "$FAKE/sent"
  [[ $name != *identity* ]] || touch "$FAKE/no-identity"
  printf '%s\n' "$@" >"$FAKE/answers"
  echo 'It broke.' >"$RUNNER_TEMP/krelbot/reason"
  [[ $review == failed ]] || echo '{"checked":"c","findings":[]}' >"$RUNNER_TEMP/krelbot/review.json"
  PATH=$work/bin:$PATH "$here/post-review.sh" >"$work/log" 2>&1 || status=$?
  sent=$(paste -sd, "$FAKE/sent")
  # shellcheck disable=SC2053 # A pattern on purpose.
  [[ $status == "$wanted_exit" && $sent == $wanted ]] || { printf 'not ok - %s: exit %s, sent %s\n' "$name" "$status" "$sent"; cat "$work/log"; exit 1; }
  printf 'ok - %s\n' "$name"
}

undelivered='comment: The review is done, but could not be posted. See *runs/1).'
check 'a review is posted once' finished 0 review 200
check 'a failed review gets a comment, and fails the run' failed 1 'comment: It broke. See *runs/1).' 200
check 'a passing problem is tried again' finished 0 review,review,review 502 dropped 200
check 'a refused review gets a comment' finished 1 "review,$undelivered" 400 200
check 'a review that never gets through gets a comment' finished 1 "review,review,review,$undelivered" 502 502 503 200
check 'a review that may have been posted is not posted twice' finished 1 "review,review,$undelivered" dropped 409 409
check 'nothing is sent without an identity token' finished 1 ''
