#!/usr/bin/env bash
#
# Reviews the commit checked out in REPO against BASE and writes
# OUT_DIR/review.json. Fails, rather than guessing, if any step goes wrong.
#
# Usage: review.sh REPO BASE DESCRIPTION_FILE OUT_DIR
# Needs ANTHROPIC_BASE_URL (the proxy) and CLAUDE_CODE_OAUTH_TOKEN (its session
# token, not a real Claude token). KRELBOT_FIRST_PASS can name a file with a
# ready-made answer for the first pass, to test the second.
#
# Claude Code runs without permission checks, so run this only where the code under
# review may do anything it likes. See "Permission checks" in docs/design.md.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
readonly here
readonly MODEL=${KRELBOT_MODEL:-claude-opus-5-6}
readonly TIMEOUT=${KRELBOT_TIMEOUT:-20m}
readonly BUDGET=${KRELBOT_MAX_USD:-10}

die() { printf 'review.sh: %s\n' "$*" >&2; exit 1; }

[[ $# == 4 ]] || die "usage: review.sh REPO BASE DESCRIPTION_FILE OUT_DIR"
: "${ANTHROPIC_BASE_URL:?must point at the proxy}" "${CLAUDE_CODE_OAUTH_TOKEN:?must hold the session token}"
repo=$(cd "$1" && pwd)
base=$(git -C "$repo" rev-parse --verify "$2^{commit}")
description=$(<"$3")
mkdir -p "$4"
out=$(cd "$4" && pwd)

config=$(mktemp -d)
trap 'rm -rf "$config"' EXIT

# ask NAME SCHEMA_FILE <PROMPT : run one pass and write its answer to OUT_DIR/NAME.json.
# Each pass starts fresh, with none of the repository's own Claude configuration.
ask() {
  local name=$1 schema
  schema=$(jq -c . "$here/$2")
  (
    cd "$repo"
    # These would take precedence over the session token.
    unset ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN
    export CLAUDE_CONFIG_DIR=$config CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1
    timeout "$TIMEOUT" claude -p --safe-mode --setting-sources user --strict-mcp-config \
      --tools Bash,Read,Grep,Glob --permission-mode bypassPermissions --no-session-persistence \
      --model "$MODEL" --max-budget-usd "$BUDGET" \
      --output-format json --json-schema "$schema"
  ) >"$out/$name.raw.json" || die "the $name pass failed: $(jq -r '.result? // "no output"' "$out/$name.raw.json" 2>/dev/null || true)"
  jq -e 'select(.is_error | not) | .structured_output | select(. != null)' \
    "$out/$name.raw.json" >"$out/$name.json" ||
    die "the $name pass gave no usable answer: $(jq -r '.result? // "no output"' "$out/$name.raw.json")"
}

context() {
  cat "$here/prompts/rules.md"
  printf '\n<project_guidance>\n'
  git -C "$repo" show "$base:CLAUDE.md" 2>/dev/null || echo "None."
  printf '</project_guidance>\n\n<pull_request_description>\n%s\n</pull_request_description>\n' "$description"
  printf '\nTo see the change, run: git diff %s...HEAD\n\n' "$base"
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
