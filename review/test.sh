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
printf '%s\n' "$@" >"$FAKE/args$n"
cp "$(grep -o '[^ ]*/pull-request.diff' "$FAKE/prompt$n")" "$FAKE/diff$n"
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
printf '#!/bin/sh\n' >"$work/shell"
chmod +x "$work/shell"

answer() { jq -n --argjson a "$1" '{is_error: false, structured_output: $a}'; }
finding() { jq -n --argjson b "$1" '{title: "t", path: "p", line: 1, blocking: $b, scenario: "s", evidence: "e", resolution: "r"}'; }
found() { answer "$(jq -n '{checked: "c", findings: $ARGS.positional}' --jsonargs "$@")"; }
judged() { answer "$(jq -n '{verdicts: ($ARGS.positional | to_entries | map({id: .key, reason: "r"} + .value))}' --jsonargs "$@")"; }

name=''
run() { echo 0 >"$FAKE/calls"; rm -rf "$work/out"; PATH=$work/bin:$PATH "$here/review.sh" "$work/repo" "$base" "$work/description" "$work/out" "$work/shell" 2>"$work/err"; }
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

name='both passes get the diff, and each its own configuration'
found "$(finding true)" >"$FAKE/reply1"
expect '.event == "REQUEST_CHANGES"'
for n in 1 2; do
  grep -q '^     1 +Planted guidance' "$FAKE/diff$n" || fail "pass $n did not get the diff"
  grep -qx "CLAUDE_CODE_SHELL_PREFIX=$work/shell" "$FAKE/env$n" || fail "pass $n would run commands here"
  grep -qx -e --restricted "$FAKE/args$n" || fail "pass $n could read any file"
done
[[ $(grep ^CLAUDE_CONFIG_DIR= "$FAKE/env1") != "$(grep ^CLAUDE_CONFIG_DIR= "$FAKE/env2")" ]] || fail 'shared a configuration directory'

name='a missing shell wrapper is an error'
mv "$work/shell" "$work/elsewhere"
expect_error 'not a program'
mv "$work/elsewhere" "$work/shell"

name='the change cannot hide itself with git attributes'
change=$(git -C "$work/repo" rev-parse HEAD)
found >"$FAKE/reply1"
echo '* binary' >"$work/repo/.gitattributes"
save attributes
expect '.event == "APPROVE"'
grep -q '^     1 +Planted guidance' "$FAKE/diff1" || fail 'hid the change'

name='the change cannot hide a submodule'
git -C "$work/repo" checkout -q --detach "$change"
submodule() { git -C "$work/repo" update-index --add --cacheinfo "160000,$(printf "%040d" "$1"),lib"; git -C "$work/repo" -c user.name=t -c user.email=t@example.com commit -qm "submodule $1"; }
printf '[submodule "lib"]\n\tpath = lib\n\turl = ./lib\n\tignore = all\n' >"$work/repo/.gitmodules"
git -C "$work/repo" add .gitmodules
submodule 1
change_base=$base base=$(git -C "$work/repo" rev-parse HEAD)
submodule 2
expect '.event == "APPROVE"'
base=$change_base
grep -q '^     1 +Subproject commit 0*2$' "$FAKE/diff1" || fail 'hid the submodule'

name='the diff is named before any text from the pull request'
lines=$(grep -nE 'pull-request.diff|<project_guidance>|<pull_request_description>' "$FAKE/prompt1" | head -1)
[[ $lines == *pull-request.diff* ]] || fail "$lines comes first"
printf 'ok - %s\n' "$name"

name='the diff shows the line numbers of the new files'
git -C "$work/repo" checkout -q --detach "$change"
seq 30 >"$work/repo/a"
printf 'one\ntwo' >"$work/repo/b"
save numbers
before=$(git -C "$work/repo" rev-parse HEAD)
# Some of these lines look like headers in a diff.
sed -i -e '2d' -e '10s/.*/++ b\/a/' -e '11a @@ -1 +1 @@' -e '25,26d' -e '29a -- x' "$work/repo/a"
printf 'one\nthree' >"$work/repo/b"
printf 'new\n\nfile\n' >"$work/repo/c"
save numbered
change_base=$base base=$before
expect '.event == "APPROVE"'
base=$change_base
for file in a b c; do
  # Every numbered line must be that line of the file.
  awk -v file="$file" '/^diff /{in_file = $4 == "b/" file} in_file && /^ *[0-9]+ [+ ]/' "$FAKE/diff1" >"$work/numbered"
  [[ -s $work/numbered ]] || fail "no numbers in $file"
  while IFS= read -r numbered; do
    read -r number _ <<<"$numbered"
    [[ $(sed -n "${number}p" "$work/repo/$file") == "${numbered:8}" ]] || fail "$file: $numbered"
  done <"$work/numbered"
done
[[ $(grep -c '^     3 +file' "$FAKE/diff1") == 1 ]] || fail 'the numbers of a new file are wrong'

name='a finding on a line that the diff does not show goes in the summary'
printf 'name with space\n' >"$work/repo/a é b"
save space
change_base=$base base=$before
at() { finding true | jq --arg path "$1" --argjson line "$2" '.path = $path | .line = $line'; }
found "$(at c 3)" "$(at c 4)" "$(at a 15)" "$(at a 1)" "$(at 'a é b' 1)" "$(at missing 1)" "$(at c null)" >"$FAKE/reply1"
judged "$holds" "$holds" "$holds" "$holds" "$holds" "$holds" "$holds" >"$FAKE/reply2"
expect '[.findings[].line] == [3, null, null, 1, 1, null, null] and .findings[1].scenario == "Line 4: s" and .findings[6].scenario == "s"'
base=$change_base

name='symbolic links are an error, because they could lead out of the checkout'
ln -s /etc/passwd "$work/repo/link"
save link
expect_error 'symbolic links'
git -C "$work/repo" checkout -q --detach "$change"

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
