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
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
results=${KRELBOT_RESULTS:-$here/results}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

commit() { git -C "$1" add -A && git -C "$1" -c user.name=author -c user.email=author@example.com commit -qm "$2"; }

# prepare CASE_DIR REPO : build the repository to review, and set $base.
prepare() {
  if jq -e .commits "$1/case.json" >/dev/null; then
    git clone -q --no-checkout "$here/.." "$2"
    git -C "$2" checkout -q "$(jq -r .commits.head "$1/case.json")"
    # The reviewer must not find the later fix.
    git -C "$2" remote remove origin
    git -C "$2" for-each-ref --format='delete %(refname)' | git -C "$2" update-ref --stdin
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

if ((! $#)); then
  for dir in "$here"/cases/*/; do set -- "$@" "$(basename "$dir")"; done
fi

# The reviewer runs the code under review, and some cases delete files. Give it a
# throwaway home, and none of this shell's credentials. This is not a sandbox: only
# add cases you would be willing to run yourself.
review() {
  local first_pass=$dir/first-pass.json
  mkdir -p "$work/home"
  env -i PATH="$PATH" HOME="$work/home" LANG=C.UTF-8 \
    ANTHROPIC_BASE_URL="${ANTHROPIC_BASE_URL-}" CLAUDE_CODE_OAUTH_TOKEN="${CLAUDE_CODE_OAUTH_TOKEN-}" \
    ${KRELBOT_MODEL:+KRELBOT_MODEL="$KRELBOT_MODEL"} \
    KRELBOT_FIRST_PASS="$([[ ! -e $first_pass ]] || echo "$first_pass")" "$here/review.sh" "$@"
}

wrong=0
printf '%-26s %-8s %-16s %7s %6s %8s  %s\n' CASE RESULT VERDICT MINUTES TURNS "EST. USD" NOTE
for name; do
  dir=$here/cases/$name out=$results/$name repo=$work/$name note='' verdict=ERROR
  rm -rf "$out" && mkdir -p "$out"
  prepare "$dir" "$repo"
  jq -r '"\(.title)\n\n\(.description)"' "$dir/case.json" >"$work/description"
  started=$SECONDS
  if review "$repo" "$base" "$work/description" "$out" 2>"$out/log"; then
    verdict=$(jq -r .event "$out/review.json")
    # A right verdict for the wrong reason is still a miss.
    if [[ $(jq -r .expect "$dir/case.json") == REQUEST_CHANGES ]] &&
      ! jq -e --slurpfile case "$dir/case.json" '$case[0].bug as $bug | any(.findings[];
          .blocking and .path == $bug.path and
          (.line == null or (.line >= $bug.lines[0] and .line <= $bug.lines[1])))' "$out/review.json" >/dev/null; then
      note='known bug not reported'
    fi
  else
    note=$(tail -1 "$out/log")
  fi
  result=ok
  if [[ $verdict != "$(jq -r .expect "$dir/case.json")" || -n $note ]]; then
    result=WRONG wrong=$((wrong + 1))
  fi
  usage=$(cat "$out"/*.raw.json 2>/dev/null | jq -rs '"\(map(.num_turns // 0) | add // 0) \(map(.total_cost_usd // 0) | add // 0 | . * 100 | round / 100)"') || usage='? ?'
  read -r turns cost <<<"$usage"
  printf '%-26s %-8s %-16s %7s %6s %8s  %s\n' "$name" "$result" "$verdict" $(((SECONDS - started + 30) / 60)) "$turns" "$cost" "$note"
done
((wrong == 0)) || { echo "$wrong wrong"; exit 1; }
