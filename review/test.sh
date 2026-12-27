#!/usr/bin/env bash
#
# Offline tests of review.sh and decide.jq, with a fake claude that replies with
# canned answers. evaluate.sh tests the real thing.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export FAKE=$work/fake ANTHROPIC_BASE_URL=http://proxy.test CLAUDE_CODE_OAUTH_TOKEN=session
mkdir -p "$work/bin" "$FAKE"

cat >"$work/bin/claude" <<'CLAUDE'
#!/usr/bin/env bash
n=$(($(cat "$FAKE/calls") + 1)); echo "$n" >"$FAKE/calls"
cat >"$FAKE/prompt$n"
env >"$FAKE/env$n"
cat CLAUDE.md >"$FAKE/seen$n"
echo 'Edited by a pass' >CLAUDE.md
cat "$FAKE/reply$n"
CLAUDE
chmod +x "$work/bin/claude"

git init -q -b main "$work/repo"
save() { git -C "$work/repo" add -A && git -C "$work/repo" -c user.name=t -c user.email=t@example.com commit -qm "$1"; }
echo 'Trusted guidance' >"$work/repo/CLAUDE.md"
save base
base=$(git -C "$work/repo" rev-parse HEAD)
echo 'Planted guidance' >"$work/repo/CLAUDE.md"
save change
echo 'A title' >"$work/description"

answer() { jq -n --argjson a "$1" '{is_error: false, structured_output: $a}'; }
finding() { jq -n --argjson b "$1" '{title: "t", path: "p", line: 1, blocking: $b, scenario: "s", evidence: "e", resolution: "r"}'; }
found() { answer "$(jq -n '{checked: "c", findings: $ARGS.positional}' --jsonargs "$@")"; }
judged() { answer "$(jq -n '{verdicts: ($ARGS.positional | to_entries | map({id: .key, reason: "r"} + .value))}' --jsonargs "$@")"; }

name=''
run() { echo 0 >"$FAKE/calls"; rm -rf "$work/out"; git -C "$work/repo" checkout -qf HEAD; PATH=$work/bin:$PATH "$here/review.sh" "$work/repo" "$base" "$work/description" "$work/out" 2>"$work/err"; }
fail() { printf 'not ok - %s: %s\n' "$name" "$1"; cat "$work/err"; exit 1; }
# expect FILTER : the review must exist and match.
expect() { run || fail "review.sh failed"; jq -e "$1" "$work/out/review.json" >/dev/null || fail "$(cat "$work/out/review.json")"; printf 'ok - %s\n' "$name"; }
expect_error() { ! run || fail "review.sh succeeded"; [[ ! -s $work/out/review.json ]] || fail "wrote a review"; grep -q "$1" "$work/err" || fail "error lacks: $1"; printf 'ok - %s\n' "$name"; }

holds='{"holds":true,"blocking":true}' minor='{"holds":true,"blocking":false}' refuted='{"holds":false,"blocking":true}'

name='no findings approves without a second pass'
found >"$FAKE/reply1"
expect '.event == "APPROVE" and .findings == []'
[[ $(cat "$FAKE/calls") == 1 ]] || fail 'ran a second pass'
grep -q 'Trusted guidance' "$FAKE/prompt1" || fail 'base CLAUDE.md is missing'
! grep -q 'Planted guidance' "$FAKE/prompt1" || fail "used the change's own CLAUDE.md"

name='a confirmed blocking finding requests changes'
found "$(finding true)" >"$FAKE/reply1"
judged "$holds" >"$FAKE/reply2"
expect '.event == "REQUEST_CHANGES" and (.findings | length) == 1'

name='a refuted finding is dropped'
judged "$refuted" >"$FAKE/reply2"
expect '.event == "APPROVE" and .findings == [] and .refuted == 1'

name='both passes must agree that a finding blocks'
judged "$minor" >"$FAKE/reply2"
expect '.event == "APPROVE" and (.findings | length) == 1'
found "$(finding false)" >"$FAKE/reply1"
judged "$holds" >"$FAKE/reply2"
expect '.event == "APPROVE" and (.findings | length) == 1'

name='verdicts are matched to findings by id'
found "$(finding false)" "$(finding true)" >"$FAKE/reply1"
judged "$refuted" "$holds" >"$FAKE/reply2"
expect '.event == "REQUEST_CHANGES" and (.findings | length) == 1 and .refuted == 1'

name='a missing verdict is an error, not an approval'
judged "$holds" >"$FAKE/reply2"
expect_error 'do not match the findings'

name='two verdicts for one finding are an error, not an approval'
found "$(finding true)" >"$FAKE/reply1"
answer '{"verdicts":[{"id":0,"holds":true,"blocking":true,"reason":"r"},{"id":0,"holds":false,"blocking":false,"reason":"r"}]}' >"$FAKE/reply2"
expect_error 'do not match the findings'

name='an incomplete verdict is an error, not an approval'
for verdict in '{"id":0,"blocking":true}' '{"id":0,"holds":true}'; do
  answer "{\"verdicts\":[$verdict]}" >"$FAKE/reply2"
  expect_error 'incomplete'
done

name='an incomplete finding is an error, not an approval'
found '{"title":"t"}' >"$FAKE/reply1"
judged "$holds" >"$FAKE/reply2"
expect_error 'incomplete'

name='the second pass gets the original files and new configuration'
found "$(finding true)" >"$FAKE/reply1"
expect '.event == "REQUEST_CHANGES"'
grep -q 'Planted guidance' "$FAKE/seen2" || fail 'saw an edit made by the first pass'
[[ $(grep ^CLAUDE_CONFIG_DIR= "$FAKE/env1") != "$(grep ^CLAUDE_CONFIG_DIR= "$FAKE/env2")" ]] || fail 'shared a configuration directory'

name='no change to review is an error, not an approval'
change_base=$base
found >"$FAKE/reply1"
base=HEAD
expect_error 'no change to review'

name='unrelated commits are an error, not an approval'
base=$(git -C "$work/repo" -c user.name=t -c user.email=t@example.com commit-tree -m unrelated "$change_base^{tree}")
expect_error 'no change to review'
base=$change_base

name='an API error is an error, not an approval'
echo '{"is_error":true,"result":"usage limit reached"}' >"$FAKE/reply1"
expect_error 'usage limit reached'

name='a reply without a structured answer is an error'
echo '{"is_error":false,"result":"I would rather not"}' >"$FAKE/reply1"
expect_error 'no usable answer'

name='other Claude credentials are not passed on'
found >"$FAKE/reply1"
ANTHROPIC_API_KEY=real ANTHROPIC_AUTH_TOKEN=real expect '.event == "APPROVE"'
! grep -qE '^ANTHROPIC_(API_KEY|AUTH_TOKEN)=' "$FAKE/env1" || fail 'passed on a credential'
