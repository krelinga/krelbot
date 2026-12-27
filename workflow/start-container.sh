#!/usr/bin/env bash
#
# Usage: start-container.sh CHECKOUT NAME
#
# Turns CHECKOUT into two: one for the dev container, which it starts, and one for
# Claude Code to read. Both have the same path, one in the container and the other on
# the runner. NAME is the directory's name, which the container may use in that path.
#
# The dev container's config comes from the pull request, and can ask for anything.
. "$(dirname "$0")/lib.sh"
here=$(cd "$(dirname "$0")" && pwd)
checkout=$1 name=$2

because 'The checkout failed.'
# Git must not run in the container's checkout once the container has started, because
# code in there could change its git config, which can run commands.
mkdir "$state/reader"
cp -R "$checkout/.git" "$state/reader/.git"
# A link could lead out of the checkout, so each becomes a file with the link's target.
git -C "$state/reader" config core.symlinks false
GIT_LFS_SKIP_SMUDGE=1 git -C "$state/reader" reset -q --hard
# Moving it also keeps the checkout action's cleanup, which runs git, away from it.
mkdir "$state/container"
mv "$checkout" "$state/container/$name"
checkout=$state/container/$name

[[ -f $checkout/.devcontainer/devcontainer.json || -f $checkout/.devcontainer.json ]] ||
  die 'The repository has no dev container config at .devcontainer/devcontainer.json or .devcontainer.json.'

because "The tool that starts dev containers could not be installed."
npm install --silent --no-fund --no-audit --prefix "$state/cli" "@devcontainers/cli@$DEVCONTAINER_CLI_VERSION"

# A config can copy the runner's variables into the container, so give it almost none.
# Many containers run as root, who does not own the checkout. Git would refuse to work
# there without this setting.
devcontainer() {
  local command=$1
  shift
  env -i PATH="$PATH" HOME="$HOME" USER="$USER" LANG=C.UTF-8 \
    "$state/cli/node_modules/.bin/devcontainer" "$command" --workspace-folder "$checkout" \
    --remote-env GIT_CONFIG_COUNT=1 --remote-env GIT_CONFIG_KEY_0=safe.directory \
    --remote-env "GIT_CONFIG_VALUE_0=*" "$@"
}

because 'The dev container did not start, or its setup commands failed.'
# Nothing that the container prints may be taken for a command to the runner.
resume=$(uuidgen)
echo "::stop-commands::$resume"
start() { devcontainer up "$@" >"$state/up.json" && jq -e '.outcome == "success"' "$state/up.json" >/dev/null; }
# Setup downloads a lot, and any of it can fail for a moment. The second try gets a new
# container, because it would not repeat the setup commands in the old one.
status=0
start || start --remove-existing-container || status=$?
echo "::$resume::"
((status == 0)) || exit 1
container=$(jq -er .containerId "$state/up.json")
user=$(jq -er .remoteUser "$state/up.json")
folder=$(jq -er .remoteWorkspaceFolder "$state/up.json")
echo "Started $container, user $user, folder $folder"

because 'The shell of the dev container could not be set up.'
# The variables that a shell gets there, including those from the config and from the
# user's profile. Each command could work them out again, but that takes a second.
devcontainer exec cat /proc/self/environ >"$state/environ"

because 'Claude Code could not be given access to the dev container.'
sudo useradd --create-home --shell /bin/bash "$CLAUDE_USER"
sudo install -d -m 755 "$ROOT_FILES"
sudo install -m 755 "$here/shell" "$here/run-in-container" "$ROOT_FILES"
sudo install -m 644 "$here/supervise.sh" "$ROOT_FILES"
sudo install -m 600 "$state/environ" "$ROOT_FILES/environ"
printf '%s\n%s\n%s\n' "$container" "$user" "$folder" | sudo install -m 644 /dev/stdin "$ROOT_FILES/target"
echo "$CLAUDE_USER ALL=(root) NOPASSWD: $ROOT_FILES/run-in-container" |
  sudo install -m 440 /dev/stdin /etc/sudoers.d/krelbot

# Claude Code reads its own checkout at the path that the container's has.
[[ $folder =~ ^(/[A-Za-z0-9_][A-Za-z0-9_.-]*)+$ ]] ||
  die "The dev container puts the repository in a directory that krelbot cannot use: it has unusual characters in its name, or is the root directory."
! sudo test -e "$folder" -o -L "$folder" ||
  die "The dev container puts the repository in $folder. Krelbot needs that path on the runner too, where it already exists."
because "The dev container puts the repository in $folder. Krelbot needs that path on the runner too, and could not use it."
sudo mkdir -p "$(dirname "$folder")"
sudo mv "$state/reader" "$folder"
echo "$folder" >"$state/folder"
sudo -n -u "$CLAUDE_USER" test -r "$folder/.git/HEAD"

# Test this now, so that a broken container is not taken for a problem with Claude Code.
because 'Commands do not run in the dev container. It needs bash.'
status=0
# shellcheck disable=SC2016 # The container's shell expands this.
answer=$(sudo -n -u "$CLAUDE_USER" "$SHELL_WRAPPER" 'pwd; echo "$((6 * 7))"; exit 3') || status=$?
[[ $answer == "$folder"$'\n42' && $status == 3 ]] || { printf 'Got status %s and: %s\n' "$status" "$answer"; exit 1; }
