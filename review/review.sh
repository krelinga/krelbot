#!/usr/bin/env bash
#
# Reviews the commit checked out in REPO against BASE and writes
# OUT_DIR/review.json. Fails, rather than guessing, if any step goes wrong.
#
# Usage: review.sh REPO BASE DESCRIPTION_FILE OUT_DIR SHELL_WRAPPER
#
# Claude Code runs here and reads REPO, which must have no symbolic links. Its shell
# commands do not run here: SHELL_WRAPPER gets each one as a single argument, and
# must run it where the code under review may do anything it likes, in a second
# checkout that appears at REPO's path. Both passes use that second checkout.
#
# Needs ANTHROPIC_BASE_URL (the proxy) and CLAUDE_CODE_OAUTH_TOKEN (its session
# token, not a real Claude token). KRELBOT_FIRST_PASS can name a file with a
# ready-made answer for the first pass, to test the second.
#
# Claude Code allows every shell command except a few that it always checks. See
# "Permission checks" in docs/design.md.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
readonly here
readonly MODEL=${KRELBOT_MODEL:-claude-opus-5-6}
readonly TIMEOUT=${KRELBOT_TIMEOUT:-20m}
readonly BUDGET=${KRELBOT_MAX_USD:-10}

die() { printf 'review.sh: %s\n' "$*" >&2; exit 1; }

[[ $# == 5 ]] || die "usage: review.sh REPO BASE DESCRIPTION_FILE OUT_DIR SHELL_WRAPPER"
: "${ANTHROPIC_BASE_URL:?must point at the proxy}" "${CLAUDE_CODE_OAUTH_TOKEN:?must hold the session token}"
repo=$(cd "$1" && pwd)
base=$(git -C "$repo" rev-parse --verify "$2^{commit}")
head=$(git -C "$repo" rev-parse HEAD)
description=$(<"$3")
mkdir -p "$4"
out=$(cd "$4" && pwd)
wrapper=$(cd "$(dirname "$5")" && pwd)/$(basename "$5")
[[ -f $wrapper && -x $wrapper ]] || die "$5 is not a program"

[[ -z $(find "$repo" -name .git -prune -o -type l -print -quit) ]] || die "$repo has symbolic links"
git -C "$repo" diff --quiet HEAD || die "$repo has uncommitted changes"
# 1 means there are differences. 0 means none, and anything else that git cannot
# compare the commits, for example because the checkout is shallow.
status=0
git -C "$repo" diff --quiet --ignore-submodules=none "$base...$head" || status=$?
((status == 1)) || die "there is no change to review between $base and $head"

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# The diff is made here, because the code under review could replace git where the
# commands run. It must not be able to hide a change either: its .gitattributes could
# make git report a script as a binary file, and its .gitmodules can make git leave
# out submodules.
mkdir "$work/change"
readonly diff=$work/change/pull-request.diff
git -C "$repo" --attr-source="$(git -C "$repo" hash-object -t tree /dev/null)" \
  diff --no-ext-diff --no-textconv --ignore-submodules=none "$base...$head" | LC_ALL=C awk -f "$here/number-diff.awk" >"$diff"

# ask NAME SCHEMA_FILE <PROMPT : run one pass and write its answer to OUT_DIR/NAME.json.
# Each pass gets new Claude configuration, never the repository's own.
ask() {
  local name=$1 schema
  schema=$(jq -c . "$here/$2")
  mkdir "$work/$name"
  (
    cd "$repo"
    # These would take precedence over the session token.
    unset ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN
    # The path would tell the second pass that it is being tested.
    unset KRELBOT_FIRST_PASS
    export CLAUDE_CONFIG_DIR=$work/$name CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1
    # Claude Code cannot follow a command's cd or manage its background processes,
    # because both happen where the wrapper runs it.
    export CLAUDE_CODE_SHELL_PREFIX=$wrapper CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR=1
    export CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1
    # --restricted keeps the file tools inside the checkout and the diff's directory.
    # The setting that does the same also refuses most shell commands.
    timeout "$TIMEOUT" claude -p --safe-mode --restricted --strict-mcp-config --add-dir "$work/change" \
      --tools Bash,Read,Grep,Glob --allowedTools Bash,Read,Grep,Glob \
      --permission-mode dontAsk --no-session-persistence \
      --model "$MODEL" --max-budget-usd "$BUDGET" \
      --output-format json --json-schema "$schema"
  ) >"$out/$name.raw.json" || die "the $name pass failed: $(jq -r '.result? // "no output"' "$out/$name.raw.json" 2>/dev/null || true)"
  jq -e 'select(.is_error | not) | .structured_output | select(. != null)' \
    "$out/$name.raw.json" >"$out/$name.json" ||
    die "the $name pass gave no usable answer: $(jq -r '.result? // "no output"' "$out/$name.raw.json")"
}

context() {
  cat "$here/prompts/rules.md"
  # This goes before any text that the pull request controls, which could name another file.
  printf '\nThe diff from %s to %s is in %s (%s lines).\n' "$base" "$head" "$diff" "$(wc -l <"$diff")"
  printf '\n<project_guidance>\n'
  git -C "$repo" show "$base:CLAUDE.md" 2>/dev/null || echo "None."
  printf '</project_guidance>\n\n<pull_request_description>\n%s\n</pull_request_description>\n\n' "$description"
}

if [[ -n ${KRELBOT_FIRST_PASS-} ]]; then
  cp "$KRELBOT_FIRST_PASS" "$out/find.json"
else
  { context; cat "$here/prompts/find.md"; } | ask find findings.schema.json
fi

if jq -e '.findings == []' "$out/find.json" >/dev/null; then
  echo '{"verdicts":[]}' >"$out/refute.json"
else
  {
    context
    cat "$here/prompts/refute.md"
    printf '\n<findings>\n'
    jq '[.findings | to_entries[] | {id: .key} + .value]' "$out/find.json"
    printf '</findings>\n'
  } | ask refute verdicts.schema.json
fi

jq -n --slurpfile found "$out/find.json" --slurpfile judged "$out/refute.json" \
  '{found: $found[0], judged: $judged[0]}' | jq -f "$here/decide.jq" >"$out/review.json"
