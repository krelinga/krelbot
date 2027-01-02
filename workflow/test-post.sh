#!/usr/bin/env bash
#
# Offline tests of post-review.sh, start-session.sh and make-secret.sh, with a fake curl
# that gives canned answers.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/bin"
printf '#!/bin/sh\n' >"$work/bin/sleep"
# Gives the next status in $FAKE/answers. Keeps what was sent.
cat >"$work/bin/curl" <<'CURL'
#!/usr/bin/env bash
read -r answer <"$FAKE/answers"
sed -i 1d "$FAKE/answers"
previous=
for argument; do
  [[ $argument != @*.json ]] || jq -r 'if .failed then "comment: \(.failed)" elif .cancelled then "cancelled" elif .pull then "pull \(.pull)" else "review" end' "${argument#@}" >>"$FAKE/sent"
  [[ $argument != @/dev/fd/* ]] || cat "${argument#@}" >"$FAKE/headers"
  [[ $previous != -o ]] || echo '{"token":"42-1-1-t","commit":"c0ffee","base":"ba5e","expires_at":"x"}' >"$argument"
  previous=$argument
done
[[ $answer != dropped ]] || exit 56
printf %s "$answer"
CURL
chmod +x "$work"/bin/*
export FAKE=$work/fake PROXY=http://proxy.test GH_TOKEN=job-token GITHUB_REPOSITORY_ID=42 GITHUB_RUN_ATTEMPT=3 JOB_STATUS=success PULL=7 \
  GITHUB_SERVER_URL=https://github.test GITHUB_REPOSITORY=o/r GITHUB_RUN_ID=1 RUNNER_TEMP=$work/fake/temp

script=post-review.sh
# check NAME finished|failed WANTED_EXIT WANTED_SENT ANSWER...
check() {
  local name=$1 review=$2 wanted_exit=$3 wanted=$4 status=0 sent
  shift 4
  rm -rf "$FAKE"
  mkdir -p "$RUNNER_TEMP/krelbot"
  touch "$FAKE/sent"
  [[ $name == *'without a secret'* ]] || printf 5ec4e7 >"$RUNNER_TEMP/krelbot/secret"
  printf '%s\n' "$@" >"$FAKE/answers"
  echo 'It broke.' >"$RUNNER_TEMP/krelbot/reason"
  [[ $review == failed ]] || echo '{"checked":"c","findings":[]}' >"$RUNNER_TEMP/krelbot/review.json"
  PATH=$work/bin:$PATH "$here/$script" >"$work/log" 2>&1 || status=$?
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
[[ $(<"$FAKE/headers") == $'Authorization: Bearer 42-1-3.5ec4e7\nX-GitHub-Token: job-token' ]] || { echo 'not ok - the proof'; exit 1; }
echo 'ok - sends the proof'
check 'nothing is sent without a secret' finished 1 ''
check 'a refused report of a session that never started is not tried again' failed 1 'comment: It broke. See *runs/1).' 401
JOB_STATUS=cancelled
check 'a cancelled run only says so' finished 0 cancelled 200
check 'a cancelled run tries again' failed 0 cancelled,cancelled 502 200
JOB_STATUS=success

script=start-session.sh
export GITHUB_OUTPUT=$work/output
check 'a session starts' finished 0 'pull 7' 200
grep -qx commit=c0ffee "$GITHUB_OUTPUT"
check 'starting a session is tried again' finished 0 'pull 7,pull 7,pull 7' 403 dropped 200
check 'a refused session fails the run' finished 1 'pull 7,pull 7,pull 7' 403 403 403
check 'a session that was lost is not tried again' finished 1 'pull 7,pull 7' dropped 409
! grep -F 42-1-1-t "$work/log" || { echo 'not ok - keeps the token of a lost session out of the log'; exit 1; }
echo 'ok - keeps the token of a lost session out of the log'

script=make-secret.sh
check 'makes a secret' finished 0 ''
secret=$(<"$RUNNER_TEMP/krelbot/secret")
[[ $secret =~ ^[0-9a-f]{64}$ ]] && grep -qx "artifact=krelbot-$(printf %s "$secret" | sha256sum | cut -d' ' -f1)" "$GITHUB_OUTPUT" ||
  { echo 'not ok - names the artifact after the hash'; exit 1; }
echo 'ok - names the artifact after the hash'
