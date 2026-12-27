#!/usr/bin/env bash
#
# Installs CLAUDE_CODE_VERSION of Claude Code, which can be "latest".
# https://code.claude.com/docs/en/setup#install-with-linux-package-managers
. "$(dirname "$0")/lib.sh"

because "Claude Code could not be installed (version: $CLAUDE_CODE_VERSION)."
sudo install -d -m 755 /etc/apt/keyrings
sudo curl -fsSL --retry 3 https://downloads.claude.ai/keys/claude-code.asc -o /etc/apt/keyrings/claude-code.asc
echo 'deb [signed-by=/etc/apt/keyrings/claude-code.asc] https://downloads.claude.ai/claude-code/apt/latest latest main' |
  sudo tee /etc/apt/sources.list.d/claude-code.list
sudo apt-get update -qq
package=claude-code
[[ $CLAUDE_CODE_VERSION == latest ]] || package+="=$CLAUDE_CODE_VERSION-1"
sudo apt-get install -y -qq "$package"
claude --version
