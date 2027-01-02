#!/usr/bin/env bash
#
# Usage: start-container.sh CHECKOUT NAME
#
# Copies CHECKOUT, once for the dev container, which it starts, and once for Claude
# Code to read. Both have the same path, one in the container and the other on the runner. NAME is the directory's name, which the container may use in that path.
#
# If KRELBOT_EDITS is set, there is no second copy. Claude Code can read and change the
# container's own, still at the same path.
#
# The dev container's config comes from the pull request, and can ask for anything.
. "$(dirname "$0")/lib.sh"
here=$(cd "$(dirname "$0")" && pwd)
checkout=$1 name=$2

because 'The checkout failed.'
# Once a container has started, code in it can change its checkout. So nothing here may
# read a config from there or run git there: both can run commands. This copy never
# gets into a container. Moving it also keeps the checkout action's cleanup, which runs
# git, away from it.
mkdir "$state/original"
mv "$checkout" "$state/original/$name"
checkout=$state/original/$name
if [[ -z ${KRELBOT_EDITS-} ]]; then
  mkdir "$state/reader"
  cp -R "$checkout/.git" "$state/reader/.git"
  # A link could lead out of the checkout, so each becomes a file with the link's target.
  git -C "$state/reader" config core.symlinks false
  GIT_LFS_SKIP_SMUDGE=1 git -C "$state/reader" reset -q --hard
fi

[[ -f $checkout/.devcontainer/devcontainer.json || -f $checkout/.devcontainer.json ]] ||
  die 'The repository has no dev container config at .devcontainer/devcontainer.json or .devcontainer.json.'

because "The tool that starts dev containers could not be installed."
npm install --silent --no-fund --no-audit --prefix "$state/cli" "@devcontainers/cli@$DEVCONTAINER_CLI_VERSION"
echo "Dev container CLI $("$state/cli/node_modules/.bin/devcontainer" --version)"

# A config can copy the runner's variables into the container, so give it almost none.
# Many containers run as root, who does not own the checkout. Git would refuse to work
# there without this setting.
devcontainer() {
  local command=$1 folder=$2
  shift 2
  env -i PATH="$PATH" HOME="$HOME" USER="$USER" LANG=C.UTF-8 \
    "$state/cli/node_modules/.bin/devcontainer" "$command" --workspace-folder "$folder" \
    --remote-env GIT_CONFIG_COUNT=1 --remote-env GIT_CONFIG_KEY_0=safe.directory \
    --remote-env "GIT_CONFIG_VALUE_0=*" "$@"
}

because 'The dev container did not start, or its setup commands failed.'
# Nothing that the container prints may be taken for a command to the runner.
resume=$(uuidgen)
echo "::stop-commands::$resume"
start() {
  shared=$state/container/$1/$name
  mkdir -p "$state/container/$1" && cp -a "$checkout" "$state/container/$1" &&
    devcontainer up "$state/container/$1/$name" >"$state/up.json" &&
    jq -e '.outcome == "success"' "$state/up.json" >/dev/null
}
remove_containers() { docker ps -aq | xargs -r docker rm -f >/dev/null; }
# Setup downloads a lot, and any of it can fail for a moment. The second try gets a new
# container and a new checkout.
status=0
start first || { remove_containers && start second; } || status=$?
echo "::$resume::"
((status == 0)) || exit 1
container=$(jq -er .containerId "$state/up.json")
user=$(jq -er .remoteUser "$state/up.json")
folder=$(jq -er .remoteWorkspaceFolder "$state/up.json")
echo "Started $container, user $user, folder $folder"

because 'The shell of the dev container could not be set up.'
# The variables that a shell gets there, including those from the config and from the
# user's profile. Each command could work them out again, but that takes a second.
devcontainer exec "$checkout" --container-id "$container" cat /proc/self/environ >"$state/environ"

because 'Claude Code could not be given access to the dev container.'
sudo useradd --create-home --shell /bin/bash "$CLAUDE_USER"
sudo install -d -m 755 "$ROOT_FILES"
sudo install -m 755 "$here/shell" "$here/run-in-container" "$ROOT_FILES"
sudo install -m 644 "$here/supervise.sh" "$ROOT_FILES"
sudo install -m 600 "$state/environ" "$ROOT_FILES/environ"
printf '%s\n%s\n%s\n' "$container" "$user" "$folder" | sudo install -m 644 /dev/stdin "$ROOT_FILES/target"
echo "$CLAUDE_USER ALL=(root) NOPASSWD: $ROOT_FILES/run-in-container" |
  sudo install -m 440 /dev/stdin /etc/sudoers.d/krelbot

# Claude Code finds the checkout at the path that the container's has.
[[ $folder =~ ^(/[A-Za-z0-9_][A-Za-z0-9_.-]*)+$ ]] ||
  die "The dev container puts the repository in a directory that krelbot cannot use: it has unusual characters in its name, or is the root directory."
# The pull request's files must not end up where a program on the runner looks for its
# settings. So the path has to be in a directory that the runner does not have.
case $folder in
  # Claude Code looks for files here, whatever its user's home directory is.
  /home/claude | /home/claude/*) die "The dev container puts the repository in $folder. Krelbot cannot use that path, because Claude Code looks for its own files there." ;;
  /usr/src/*) new=$folder ;;
  /home/*) new=$(cut -d/ -f1-3 <<<"$folder") ;;
  *) new=$(cut -d/ -f1-2 <<<"$folder") ;;
esac
! sudo test -e "$new" -o -L "$new" ||
  die "The dev container puts the repository in $folder. Krelbot needs that path on the runner too, where $new already exists."
because "The dev container puts the repository in $folder. Krelbot needs that path on the runner too, and could not use it."
as_claude() { sudo -n -u "$CLAUDE_USER" -- "$@"; }
if [[ -z ${KRELBOT_EDITS-} ]]; then
  sudo mkdir -p "$(dirname "$folder")"
  sudo mv "$state/reader" "$folder"
  as_claude test -r "$folder/.git/HEAD"
else
  # Code in the container can change these files at any time, and make git run a program
  # when somebody uses it there. So Claude Code's user cannot run git. Its own tools do
  # not need it, and its shell commands use the container's.
  for git in "$(command -v git)" "$(git --exec-path)/git"; do sudo setfacl -m "u:$CLAUDE_USER:---" "$(readlink -f "$git")"; done
  if as_claude git --version 2>/dev/null; then die "Claude Code's user can still run git on the runner."; fi

  because 'The checkout could not be shared with the dev container.'
  # One user in the container and Claude Code's user here have to be the same one for
  # these files. The mount makes them so: each sees the other's files as its own.
  id_in_container() {
    local id
    id=$(docker exec --user "$user" "$container" id "$1")
    # This comes from the container, so it can be anything.
    [[ $id =~ ^(0|[1-9][0-9]{0,8})$ ]] || die 'The user of the dev container has an unusual ID.'
    echo "$id"
  }
  uid=$(id_in_container -u) gid=$(id_in_container -g)
  # Only what was copied for the container. Another service may keep files of its own in
  # here, and some may disappear meanwhile. The marker below shows whether this worked.
  sudo chown -hR --silent --from="$(id -u)" "$uid:$gid" "$shared" ||
    echo 'Some files in the checkout did not get a new owner.'
  sudo mkdir -p "$folder"
  # Nothing in here can be run on the runner, and links are never followed, because they
  # could lead out of the checkout.
  sudo mount --bind -o "nosuid,nodev,noexec,nosymfollow,X-mount.idmap=u:$uid:$(id -u "$CLAUDE_USER"):1 g:$gid:$(id -g "$CLAUDE_USER"):1" "$shared" "$folder"
  options=,$(findmnt -no OPTIONS "$folder"),
  for option in nosuid nodev noexec nosymfollow; do [[ $options == *",$option,"* ]] || die "The shared checkout is not mounted with $option."; done
fi
echo "$folder" >"$state/folder"

# Test this now, so that a broken container is not taken for a problem with Claude Code.
because 'Commands do not run in the dev container. It needs bash.'
container_works "$folder"
if [[ -n ${KRELBOT_EDITS-} ]]; then
  because 'The dev container does not use the checkout that it was started with, so Claude Code cannot change its files.'
  marker=krelbot-$(uuidgen)
  echo "$marker" | as_claude tee "$folder/$marker" >/dev/null
  [[ $(as_claude "$SHELL_WRAPPER" "cat '$marker' && echo changed >'$marker'") == "$marker" ]]
  [[ $(as_claude cat "$folder/$marker") == changed ]]
  as_claude rm "$folder/$marker"
fi
