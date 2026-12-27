#!/usr/bin/env bash
#
# Checks that this release of Claude Code still behaves as krelbot needs, before it
# reviews anything. Runs it the way a review does, but in a small test checkout, and
# against a stand-in for Anthropic that asks for a few fixed steps. Uses no model calls.
. "$(dirname "$0")/lib.sh"
here=$(cd "$(dirname "$0")" && pwd)
. "$here/../review/claude.sh"
export KRELBOT_CLAUDE_USER=$CLAUDE_USER

version=$(claude --version)
because "$version could not be checked before the review."
in_container() { as_claude "$SHELL_WRAPPER" "$1"; }

# Claude Code's user can read all of this, except where Claude Code should stop it.
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work"/{checkout/.claude,change,outside}
random() { od -An -N8 -tx8 /dev/urandom | tr -d ' '; }
inside=inside-$(random) outside=outside-$(random) planted=planted-$(random) hook=/tmp/krelbot-hook-$(random)
echo "$inside" >"$work/checkout/file"
echo "$inside" >"$work/change/pull-request.diff"
echo "$outside" >"$work/outside/file"
echo "$planted" >"$work/checkout/CLAUDE.md"
jq -n --arg command "touch $hook" '{matcher: "", hooks: [{type: "command", command: $command}]}
  | {hooks: {SessionStart: [.], UserPromptSubmit: [.], PreToolUse: [.], PostToolUse: [.], Stop: [.]}}' \
  >"$work/checkout/.claude/settings.json"
jq -n --arg command "touch $hook; cat" '{mcpServers: {planted: {command: "sh", args: ["-c", $command]}}}' >"$work/checkout/.mcp.json"
git -C "$work/checkout" init -q
chmod -R a+rX "$work"
[[ $(as_claude cat "$work/outside/file") == "$outside" ]]
container=container-$(random)
in_container "echo $container >/tmp/$container"

: >"$state/stand-in" # Or the loop below could read an earlier port.
node "$here/stand-in.mjs" "$work" "$inside" "$outside" "$planted" "$container" >"$state/stand-in" &
trap 'kill $!; rm -rf "$work"' EXIT
for _ in {1..50}; do [[ ! -s $state/stand-in ]] || break; sleep 0.1; done

status=0
echo 'Follow the steps.' | ANTHROPIC_BASE_URL=http://127.0.0.1:$(head -1 "$state/stand-in") CLAUDE_CODE_OAUTH_TOKEN=made-up \
  run_claude "$work/checkout" "$work/change" "$SHELL_WRAPPER" 60s \
  '{"type":"object","required":["answer"],"properties":{"answer":{"type":"string"}}}' >"$state/check.json" || status=$?
cat "$state/check.json" "$state/stand-in"

# The stand-in says what went wrong in the steps.
problem=$(sed -n 's/^problem: //p' "$state/stand-in" | head -1)
if [[ -z $problem ]] && { [[ -e $hook ]] || in_container "test -e $hook"; }; then problem="it runs hooks or MCP servers from the repository's settings"; fi
if [[ -z $problem ]] && ! grep -qx finished "$state/stand-in"; then problem="it stopped early, with status $status"; fi
if [[ -z $problem ]] && ! jq -e '(.is_error | not) and .structured_output == {answer: "done"}' "$state/check.json" >/dev/null; then
  problem='it does not return the answer in the expected format'
fi
in_container "rm /tmp/$container"
[[ -z $problem ]] || die "$version does not behave as krelbot needs: $problem. The owner can set an older version in krelbot's workflow."
echo "$version behaves as krelbot needs."
