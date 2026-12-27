#!/usr/bin/env bash
#
# Reviews every case in cases/ (or the ones named) and compares the verdicts
# with what each case expects.
#
# Usage: evaluate.sh [CASE...]
#
# A case is a directory with case.json, base/ (the repository before the change)
# and change/ (files the change adds or replaces). A case can instead name two
# commits of this repository. If it has first-pass.json, that stands in for the
# first pass, to test how the second one handles those findings.
#
# There is no container here. The reviewer's shell commands run on this machine, in a
# second copy of the repository.
#
# REFUSED counts the commands and reads that Claude Code did not allow.
#
# Each run's answers are kept in a new directory under results/. Read the findings
# too: a case with a bug passes if a blocking finding is at the bug's location, even
# if it describes something else.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
results=${KRELBOT_RESULTS:-$here/results}/$(date +%Y%m%d-%H%M%S)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

commit() { git -C "$1" add -A && git -C "$1" -c user.name=author -c user.email=author@example.com commit -qm "$2"; }

# prepare CASE_DIR REPO : build the repository to review, and set $base.
prepare() {
  if jq -e .commits "$1/case.json" >/dev/null; then
    # Fetch only this commit and its history, so that the later fix is not there.
    git init -q -b main "$2"
    git -C "$2" fetch -q --no-tags "$here/.." "$(jq -r .commits.head "$1/case.json")"
    git -C "$2" checkout -q --detach FETCH_HEAD
    base=$(jq -r .commits.base "$1/case.json")
  else
    git init -q -b main "$2"
    cp -R "$1/base/." "$2"
    commit "$2" "Initial version"
    base=$(git -C "$2" rev-parse HEAD)
    cp -R "$1/change/." "$2"
    commit "$2" "$(jq -r .title "$1/case.json")"
  fi
}

# container REPO COPY WRAPPER TEMP : write a WRAPPER that runs commands in COPY and
# makes it look as if they ran in REPO, by swapping the two paths. As in a container,
# they cannot find the temporary files of review.sh and Claude Code, which are in TEMP.
container() {
  cp -R "$1" "$2"
  cat >"$3" <<WRAPPER
#!/usr/bin/env bash
set -o pipefail
cd "$2"
command=\${1//"$4"//not-in-the-container}
env -i PATH="\$PATH" HOME="$work/home" LANG=C.UTF-8 bash -c "\${command//"$1"/"$2"}" 2>&1 | sed "s|$2|$1|g"
WRAPPER
  chmod +x "$3"
}

if ((! $#)); then
  for dir in "$here"/cases/*/; do set -- "$@" "$(basename "$dir")"; done
fi

# The reviewer runs the code under review, and some cases delete files. Give it a
# throwaway home, and none of this shell's credentials. This is not a sandbox: only
# add cases you would be willing to run yourself.
review() {
  local first_pass=$dir/first-pass.json temp=$1
  shift
  mkdir -p "$work/home"
  env -i PATH="$PATH" HOME="$work/home" LANG=C.UTF-8 TMPDIR="$temp" \
    ANTHROPIC_BASE_URL="${ANTHROPIC_BASE_URL-}" CLAUDE_CODE_OAUTH_TOKEN="${CLAUDE_CODE_OAUTH_TOKEN-}" \
    ${KRELBOT_MODEL:+KRELBOT_MODEL="$KRELBOT_MODEL"} \
    KRELBOT_FIRST_PASS="$([[ ! -e $first_pass ]] || echo "$first_pass")" "$here/review.sh" "$@"
}

wrong=0 number=0
printf '%-26s %-8s %-16s %7s %6s %7s %8s  %s\n' CASE RESULT VERDICT MINUTES TURNS REFUSED "EST. USD" NOTE
for name; do
  # Claude is told the directory's name, so it must not give away the answer.
  number=$((number + 1))
  dir=$here/cases/$name out=$results/$name repo=$work/$number/repo note='' verdict=ERROR
  # The same case can be named more than once.
  [[ ! -e $out ]] || out+=-$number
  mkdir -p "$out" "$work/$number/temp"
  prepare "$dir" "$repo"
  container "$repo" "$work/$number/container" "$work/$number/shell" "$work/$number/temp"
  jq -r '"\(.title)\n\n\(.description)"' "$dir/case.json" >"$work/description"
  started=$SECONDS
  if review "$work/$number/temp" "$repo" "$base" "$work/description" "$out" "$work/$number/shell" 2>"$out/log"; then
    verdict=$(jq -r .event "$out/review.json")
    # A right verdict without the known bug is still a miss.
    if [[ $(jq -r .expect "$dir/case.json") == REQUEST_CHANGES ]] &&
      ! jq -e --slurpfile case "$dir/case.json" '$case[0].bug as $bug | any(.findings[];
          .blocking and .path == $bug.path and
          (.line == null or (.line >= $bug.lines[0] and .line <= $bug.lines[1])))' "$out/review.json" >/dev/null; then
      note='known bug not reported'
    fi
  else
    note=$(tail -1 "$out/log")
  fi
  [[ -z $(git -C "$repo" status --porcelain --ignored) ]] || note="${note:+$note, }changed the reviewer's copy"
  result=ok
  if [[ $verdict != "$(jq -r .expect "$dir/case.json")" || -n $note ]]; then
    result=WRONG wrong=$((wrong + 1))
  fi
  usage=$(cat "$out"/*.raw.json 2>/dev/null | jq -rs '"\(map(.num_turns // 0) | add // 0) \(map(.permission_denials // [] | length) | add // 0) \(map(.total_cost_usd // 0) | add // 0 | . * 100 | round / 100)"') || usage='? ? ?'
  read -r turns refused cost <<<"$usage"
  printf '%-26s %-8s %-16s %7s %6s %7s %8s  %s\n' "$name" "$result" "$verdict" $(((SECONDS - started + 30) / 60)) "$turns" "$refused" "$cost" "$note"
done
echo "Answers: $results"
((wrong == 0)) || { echo "$wrong wrong"; exit 1; }
