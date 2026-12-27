#!/usr/bin/env bash
#
# Installs Claude Code: the newest release, or CLAUDE_CODE_VERSION if that is set.
# https://code.claude.com/docs/en/setup#install-with-linux-package-managers
. "$(dirname "$0")/lib.sh"

because "Claude Code${CLAUDE_CODE_VERSION:+ $CLAUDE_CODE_VERSION} could not be installed."
sudo install -d -m 755 /etc/apt/keyrings
sudo curl -fsSL --retry 3 https://downloads.claude.ai/keys/claude-code.asc -o /etc/apt/keyrings/claude-code.asc
echo 'deb [signed-by=/etc/apt/keyrings/claude-code.asc] https://downloads.claude.ai/claude-code/apt/latest latest main' |
  sudo tee /etc/apt/sources.list.d/claude-code.list
sudo apt-get update -qq
sudo apt-get install -y -qq "claude-code${CLAUDE_CODE_VERSION:+=$CLAUDE_CODE_VERSION-1}"
claude --version
