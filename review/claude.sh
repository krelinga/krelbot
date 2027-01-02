# How Claude Code is started, both for a review and for the check before it. Sourced.
#
# If KRELBOT_CLAUDE_USER is set, Claude Code runs as that user, who needs no access to
# anything except the checkout and the directory that holds the diff. KRELBOT_MODEL
# chooses another model. If KRELBOT_EDITS is set, Claude Code can also change files.

# as_claude COMMAND... : run a command as that user. sudo passes on only these variables.
as_claude() {
  if [[ -z ${KRELBOT_CLAUDE_USER-} ]]; then
    "$@"
  else
    sudo -n -u "$KRELBOT_CLAUDE_USER" -H --preserve-env="ANTHROPIC_BASE_URL,CLAUDE_CODE_OAUTH_TOKEN,\
CLAUDE_CONFIG_DIR,CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC,CLAUDE_CODE_SHELL_PREFIX,\
CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR,CLAUDE_CODE_DISABLE_BACKGROUND_TASKS,\
GIT_CONFIG_COUNT,GIT_CONFIG_KEY_0,GIT_CONFIG_VALUE_0" -- "$@"
  fi
}

# run_claude REPO CHANGE_DIR SHELL_WRAPPER TIMEOUT SCHEMA [OPTION...] <PROMPT
# Each run gets new Claude configuration, never the repository's own.
run_claude() (
  repo=$1 change=$2 wrapper=$3 timeout=$4 schema=$5
  shift 5
  cd "$repo" || exit
  # These would take precedence over the session token.
  unset ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN
  CLAUDE_CONFIG_DIR=$(as_claude mktemp -d) || exit
  trap 'as_claude rm -rf "$CLAUDE_CONFIG_DIR"' EXIT
  export CLAUDE_CONFIG_DIR CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1
  # Claude Code cannot follow a command's cd or manage its background processes,
  # because both happen where the wrapper runs it.
  export CLAUDE_CODE_SHELL_PREFIX=$wrapper CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR=1
  export CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1
  # Git refuses to work in another user's checkout otherwise.
  export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=safe.directory GIT_CONFIG_VALUE_0=$repo
  tools=Bash,Read,Grep,Glob
  [[ -z ${KRELBOT_EDITS-} ]] || tools+=,Edit,Write
  # --restricted keeps the file tools inside the checkout and the diff's directory.
  # The setting that does the same also refuses most shell commands.
  as_claude timeout "$timeout" claude -p --safe-mode --restricted --strict-mcp-config --add-dir "$change" \
    --tools "$tools" --allowedTools "$tools" \
    --permission-mode dontAsk --no-session-persistence --model "${KRELBOT_MODEL:-claude-opus-5-6}" \
    --output-format json --json-schema "$schema" "$@"
)
