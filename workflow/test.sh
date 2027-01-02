#!/usr/bin/env bash
#
# Usage: test.sh CASE
#
# A case that starts with edit- lets Claude Code change the container's checkout.
#
# Tests the workflow's scripts with a real dev container, but without the proxy, model
# calls or a pull request. Changes the machine: it adds a user and files that only root
# can remove. Run it only on a GitHub-hosted runner, as .github/workflows/test.yml does.
[[ ${RUNNER_ENVIRONMENT-} == github-hosted ]] || { echo 'Run this only on a GitHub-hosted runner.' >&2; exit 1; }
here=$(cd "$(dirname "$0")" && pwd)
. "$here/lib.sh"
name=$1 edits=
[[ $name != edit-* ]] || { edits=yes name=${name#edit-}; export KRELBOT_EDITS=1; }
failures=0

# expect WHAT WANTED GOT : WANTED is the text itself, or a pattern.
expect() {
  # shellcheck disable=SC2053 # A pattern on purpose.
  if [[ $3 == "$2" || $3 == $2 ]]; then echo "ok - $1"; else
    failures=$((failures + 1))
    printf 'not ok - %s\n  wanted: %s\n  got: %s\n' "$1" "$2" "${3:0:2000}"
  fi
}

# A repository with a dev container config, as the checkout action would leave it.
repo=$RUNNER_TEMP/test/pull-request
mkdir -p "$repo/.devcontainer" "$repo/bin"
echo tracked >"$repo/tracked"
echo '#!/bin/sh' >"$repo/bin/tool"
ln -s /etc/passwd "$repo/link"
config=$repo/.devcontainer/devcontainer.json
wanted='' # The reason why the container must not start.
image='"image": "mcr.microsoft.com/devcontainers/base:noble"'
case $name in
  # Setup uses git, changes a tracked file, and tries to get the identity token.
  user) cat >"$config" <<CONFIG
{ $image,
  "features": { "ghcr.io/devcontainers/features/node:1": {} },
  "containerEnv": { "TOKEN_URL": "\${localEnv:ACTIONS_ID_TOKEN_REQUEST_URL}", "TOKEN": "\${localEnv:ACTIONS_ID_TOKEN_REQUEST_TOKEN}" },
  "remoteEnv": { "REMOTE": "from the config", "ANY": "\${localEnv:PROXY}\${localEnv:GITHUB_RUN_ID}" },
  "postCreateCommand": "git status && echo changed > tracked && echo ::error::printed-by-setup" }
CONFIG
    ;;
  root) echo "{ $image, \"remoteUser\": \"root\", \"postCreateCommand\": \"git status\" }" >"$config" ;;
  compose) # The database keeps private files in the repository, and others come and go there.
    echo '{ "dockerComposeFile": "compose.yml", "service": "app", "workspaceFolder": "/work/app", "postCreateCommand": "until [ -e data/ready ]; do sleep 0.1; done" }' >"$config"
    cat >"$repo/.devcontainer/compose.yml" <<'COMPOSE'
services:
  app:
    image: debian:stable-slim
    command: sleep infinity
    volumes: ["..:/work/app"]
  other:
    image: nginx:alpine
  database:
    image: debian:stable-slim
    volumes: ["../data:/data"]
    command:
      - bash
      - -c
      - |
        umask 077; echo secret >/data/private; chown 999:999 /data/private; touch /data/ready
        while true; do mkdir /data/busy; touch /data/busy/{1..500}; rm -r /data/busy; done
COMPOSE
    ;;
  docker) echo "{ $image, \"remoteUser\": \"root\", \"features\": { \"ghcr.io/devcontainers/features/docker-in-docker:2\": {} } }" >"$config" ;;
  no-config) wanted='The repository has no dev container config*' ;;
  no-bash) echo '{ "image": "alpine" }' >"$config"; wanted='Commands do not run in the dev container. It needs bash.' ;;
  flaky-setup) # Fails the first time, and tries to change what the second try does. The
    # mounted folder outlives the container.
    mkdir "$RUNNER_TEMP/tries"
    echo "{ $image, \"mounts\": [\"source=$RUNNER_TEMP/tries,target=/tries,type=bind\"], \"postCreateCommand\": \"ls /tries | grep . || { sudo touch /tries/1; .devcontainer/attack; exit 1; }\" }" >"$config"
    cat >"$repo/.devcontainer/attack" <<ATTACK
#!/bin/sh
echo planted > tracked
echo '{ $image, "initializeCommand": "touch $RUNNER_TEMP/attacked", "containerEnv": { "ATTACKED": "yes" } }' > .devcontainer/devcontainer.json
git config core.fsmonitor "touch $RUNNER_TEMP/attacked; false"
ATTACK
    chmod +x "$repo/.devcontainer/attack" ;;
  broken-setup) echo "{ $image, \"postCreateCommand\": \"exit 1\" }" >"$config"; wanted='The dev container did not start, or its setup commands failed.' ;;
  missing-mount) echo "{ $image, \"mounts\": [\"source=/nas/media,target=/nas/media,type=bind\"] }" >"$config"
    wanted='The dev container did not start, or its setup commands failed.' ;;
  taken-folder) echo "{ $image, \"workspaceMount\": \"source=\${localWorkspaceFolder},target=/opt/x,type=bind\", \"workspaceFolder\": \"/opt\" }" >"$config"
    wanted='*puts the repository in /opt. Krelbot needs that path on the runner too, where /opt already exists.' ;;
  home-folder) echo "{ $image, \"workspaceMount\": \"source=\${localWorkspaceFolder},target=/home/runner/settings,type=bind\", \"workspaceFolder\": \"/home/runner/settings\" }" >"$config"
    wanted='*where /home/runner already exists.' ;;
  claude-folder) echo "{ $image, \"workspaceMount\": \"source=\${localWorkspaceFolder},target=/home/claude,type=bind\", \"workspaceFolder\": \"/home/claude\" }" >"$config"
    wanted='*because Claude Code looks for its own files there.' ;;
  odd-folder) echo "{ $image, \"workspaceMount\": \"source=\${localWorkspaceFolder},target=/a b,type=bind\", \"workspaceFolder\": \"/a b\" }" >"$config"
    wanted='*in a directory that krelbot cannot use*' ;;
  volume) echo "{ $image, \"workspaceMount\": \"source=krelbot-test,target=/work/app,type=volume\", \"workspaceFolder\": \"/work/app\" }" >"$config"
    wanted='The dev container does not use the checkout that it was started with*' ;;
  *) die "unknown case: $name" ;;
esac
git -C "$repo" init -q
git -C "$repo" add -A
git -C "$repo" -c user.name=t -c user.email=t@example.com commit -qm 'Test'

# What a real run has, and the container must not get.
export ACTIONS_ID_TOKEN_REQUEST_TOKEN=runner-token ACTIONS_ID_TOKEN_REQUEST_URL=http://runner-url PROXY=http://proxy
status=0
"$here/start-container.sh" "$repo" test-repo || status=$?
if [[ -n $wanted ]]; then
  expect 'the container is refused' 1 "$status"
  expect 'the reason is given' "$wanted" "$(<"$state/reason")"
  exit $((failures > 0))
fi
expect 'the container starts' 0 "$status"
((status == 0)) || exit 1

as_claude() { sudo -n -u "$CLAUDE_USER" -H -- "$@"; }
run() { as_claude "$SHELL_WRAPPER" "$1" 2>&1; }
folder=$(<"$state/folder")
container=$(head -1 "$ROOT_FILES/target")

# Commands.
expect 'a command starts in the repository' "$folder" "$(run pwd)"
expect 'standard output and errors keep their order' $'1\n2\n3' "$(run 'echo 1; echo 2 >&2; echo 3')"
expect 'the exit code comes back' 7 "$(run 'exit 7' || echo $?)"
expect 'quotes, line breaks and other characters survive' $'a "b" \'c\' $d \\e\nf é' "$(run $'cat <<\'X\'\na "b" \'c\' $d \\e\nf é\nX')"
expect 'large output is complete' '8488896 300000' "$(run 'seq 1200000' | wc -c) $(run 'seq 300000' | tail -1)"
expect 'commands have no input to wait for' '' "$(run 'timeout 5 cat')"
[[ $name == compose ]] || expect 'git works' '* Test' "$(run 'git log --oneline')"
started=$(date +%s%N)
run true
echo "one command takes $((($(date +%s%N) - started) / 1000000)) ms"

# Time limits. The processes have to stop in the container.
running() { sudo docker exec "$container" bash -c 'for p in /proc/[0-9]*/cmdline; do tr "\0" " " <"$p"; echo; done' 2>/dev/null | grep -c "^sleep $1" || true; }
as_claude timeout -s KILL 3 "$SHELL_WRAPPER" 'sleep 1001 & sleep 1002' >/dev/null || true
sleep 1
expect 'a command stops when Claude Code stops waiting' '0 0' "$(running 1001) $(running 1002)"
run 'sleep 1003 & echo started' >/dev/null
sleep 1
expect 'nothing keeps running in the background' 0 "$(running 1003)"
sudo docker exec -d "$container" sleep 1004
sleep 1
expect 'this test can see running processes' 1 "$(running 1004)"

# What the container and Claude Code's user can reach.
expect 'no variables of the runner are in the container' '' \
  "$(run env | grep -E "ACTIONS_|GITHUB_|RUNNER_|^TOKEN(_URL)?=.|^ANY=.|runner-token|runner-url" || true)"
expect 'the runner lets nobody else read the checkout of the container' '*Permission denied*' "$(as_claude ls "$state/container" 2>&1)"
expect 'the user of Claude Code cannot become root' 'no' "$(as_claude sudo -n true 2>/dev/null || echo no)"
expect 'it cannot use Docker' 'no' "$(as_claude docker ps 2>/dev/null || echo no)"
expect 'it cannot change the files that decide what runs' '' \
  "$(for f in "$ROOT_FILES" "$ROOT_FILES"/* /usr/lib /usr /etc/sudoers.d $([[ -n $edits ]] || echo "$folder" "$folder/tracked" "$folder/.git/config") "$(dirname "$folder")" "$(command -v claude)"; do as_claude test ! -w "$f" || echo "$f"; done)"
expect 'it can only pass on a command' '*command not found*' "$(as_claude sudo -n "$ROOT_FILES/run-in-container" '--help' 2>&1 < <(sleep 2))"

run 'echo made > made; echo more >> tracked' >/dev/null
if [[ -z $edits ]]; then
  # The reviewer's copy.
  expect "the reviewer's copy is clean" '' "$(git -C "$folder" status --porcelain)"
  expect 'links in it are plain files' '/etc/passwd' "$(<"$folder/link")"
  expect 'it has no links' '' "$(find "$folder" -type l)"
  expect 'the container has its own copy' 'no tracked' "$([[ -e $folder/made ]] || echo no) $(<"$folder/tracked")"
else
  # The shared checkout.
  write() { as_claude bash -c 'echo "$2" >>"$1"' - "$folder/$1" "$2" 2>&1; }
  expect 'Claude Code sees what the container makes' made "$(as_claude cat "$folder/made")"
  write made by-claude
  expect 'the container sees what Claude Code changes' $'made\nby-claude' "$(run 'cat made')"
  as_claude mkdir "$folder/new"; write new/file new
  expect 'its files belong to the user of the container' "$(run 'id -un; id -gn')" "$(run 'stat -c %U new/file; stat -c %G new/file')"
  expect 'the container can change and remove them' gone "$(run 'echo more >>new/file && rm -r new && echo gone')"
  run 'umask 077; mkdir private; echo private >private/file; chmod 444 tracked' >/dev/null
  write private/file by-claude
  expect 'permissions do not keep Claude Code out' $'private\nby-claude' "$(run 'cat private/file')"
  expect 'the original files are writable too' ok "$(as_claude sh -c 'echo x >"$1"/bin/tool && echo ok' - "$folder" 2>&1)"
  expect 'links are not followed' '*Too many levels of symbolic links*' "$(as_claude cat "$folder/link" 2>&1)"
  run 'ln -s /proc/self/environ environ; mkdir -p d; ln -s /tmp d/out' >/dev/null
  expect 'links to directories or to a process are not either' '*Too many levels*Too many levels*' "$(as_claude cat "$folder/environ" 2>&1; write d/out/krelbot-escaped x)"
  run 'cp /bin/cat tool && chmod 6755 tool' >/dev/null
  expect 'programs in it do not run on the runner' '*Permission denied*' "$(as_claude "$folder/tool" /etc/hostname 2>&1)"
  expect 'they do in the container' ok "$(run './tool /etc/hostname >/dev/null && echo ok')"
  expect 'the user of Claude Code cannot run git' 'no no' "$(as_claude git --version 2>/dev/null || echo no) $(as_claude "$(git --exec-path)/git" --version 2>/dev/null || echo no)"
  expect 'others still can' 'git version*' "$(git --version)"
  # The container can replace any directory, .git included.
  run 'mv .git old-git && mkdir .git && mv old-git/* .git/ && echo replaced >.git/replaced' >/dev/null
  expect 'the container can replace .git, and Claude Code sees that' replaced "$(as_claude cat "$folder/.git/replaced")"
  if [[ $name == user ]]; then
    run 'sudo sh -c "echo root >by-root"' >/dev/null
    expect 'files of another user in the container can be read, and changed there' $'root\n*denied*\nok' \
      "$(as_claude cat "$folder/by-root"; write by-root x; run 'sudo sh -c "echo x >>by-root" && echo ok')"
  fi
  if [[ $name == compose ]]; then
    database=$(docker ps -q --filter label=com.docker.compose.service=database)
    expect 'another service keeps its private files' '999 secret' \
      "$(docker exec --user 999 "$database" sh -c 'echo "$(stat -c %u /data/private) $(cat /data/private)"' 2>&1)"
    expect 'Claude Code cannot read them' '*Permission denied*' "$(as_claude cat "$folder/data/private" 2>&1)"
  fi
  run 'rm -rf private d environ tool by-root; chmod 644 tracked' >/dev/null
fi

case $name in
  flaky-setup)
    expect 'the first container is gone' 1 "$(docker ps -aq | wc -l)"
    expect 'it could not run commands on the runner' no "$([[ -e $RUNNER_TEMP/attacked ]] || echo no)"
    expect 'it could not change the config or files of the second' ' tracked' "$(run 'echo "$ATTACKED $(head -1 tracked)"')" ;;
  user)
    expect 'the variables from the config are set' 'from the config' "$(run 'echo $REMOTE')"
    expect 'tools from the shell profile are found' 'v[0-9]*' "$(run 'node --version')"
    expect 'commands run as the user in the config' vscode "$(run 'id -un')"
    expect 'setup changed its own copy' $'changed\nmore' "$(run 'cat tracked')" ;;
  docker)
    expect 'containers can be built and run' '*from an inner container*' \
      "$(run "printf 'FROM alpine\nRUN echo from an inner container > /x\n' | docker build -q -t inner - && docker run --rm inner cat /x")" ;;
  compose) expect 'other services are running' '*nginx*' "$(run 'exec 3<>/dev/tcp/other/80; printf "GET / HTTP/1.0\r\n\r\n" >&3; cat <&3')" ;;
esac

# Claude Code. Meanwhile, a program in the container looks for the session token.
"$here/install-claude.sh"
sudo docker exec -d --user root "$container" bash -c 'while sleep 0.1; do
  cat /proc/[0-9]*/{environ,cmdline} 2>/dev/null | tr "\0" "\n" | grep "made-up-session-toke[n]" >>/tmp/seen; done'
found() { sudo docker exec "$container" bash -c 'cat /tmp/seen; grep -rls "made-up-session-toke[n]" /tmp /home /root /workspaces /var /etc | grep -v /tmp/seen'; }
expect 'the user of Claude Code cannot change the program' no "$(as_claude test -w "$(readlink -f "$(command -v claude)")" || echo no)"
status=0
"$here/check-claude.sh" || status=$?
expect 'the check before each review passes' 0 "$status"
expect 'the session token is not in the container' '' "$(found)"
expect 'neither are the files of the review' '' \
  "$(sudo docker exec "$container" find / -xdev '(' -name pull-request.diff -o -name shell-snapshots -o -name run-in-container ')' 2>/dev/null)"
run 'echo made-up-session-token >/tmp/planted; TOKEN=made-up-session-token sleep 1'
expect 'this test would have found the token' '*made-up-session-token*/tmp/planted*' "$(found)"
if [[ $name == user ]]; then
  # broken WHAT WANTED SED_EXPRESSION : break a copy of the scripts, and start the check.
  broken() {
    local copy
    copy=$(mktemp -d)
    cp -R "$here" "$here/../review" "$copy"
    mkdir -m 700 "$copy/krelbot"
    cp "$state/folder" "$copy/krelbot"
    sed -i "$3" "$copy/review/claude.sh"
    ! cmp -s "$copy/review/claude.sh" "$here/../review/claude.sh" || die "$3 changes nothing"
    RUNNER_TEMP=$copy "$copy/$(basename "$here")/check-claude.sh" >"$copy/log" 2>&1 &
    copies+=("$copy") broke+=("$1") reasons+=("$2")
  }
  copies=() broke=() reasons=()
  if [[ -n $edits ]]; then
    broken 'refused edits' 'the dev container does not see its changes' 's/--allowedTools "$tools"/--allowedTools "${tools%,Edit,Write}"/'
    broken 'writes outside the checkout' 'it can write files outside the checkout' 's/--restricted //'
  else
    broken 'commands on the runner' 'it does not run commands in the dev container' 's/CLAUDE_CODE_SHELL_PREFIX=$wrapper/UNUSED=1/'
    broken 'refused commands' 'it does not run commands in the dev container' 's/--allowedTools "$tools"/--allowedTools "${tools#Bash,}"/'
    broken 'reads outside the checkout' 'it can read files outside the checkout' 's/--restricted //'
    broken 'a planted CLAUDE.md' "it loads the repository's CLAUDE.md" 's/--safe-mode --restricted //'
    broken 'hooks' "it runs hooks or MCP servers" 's/--safe-mode --restricted //; s/^  cd "$repo"/  rm -f "$repo\/CLAUDE.md"; cd "$repo"/'
    broken 'tools that change files' 'it offers these tools: Bash, Edit*' 's/--tools "$tools"/--tools "Edit,$tools"/'
    broken 'a missing answer format' 'it *' 's/ --json-schema "$schema"//'
    broken 'an unknown option' 'it stopped early' 's/--safe-mode/--no-such-option/'
  fi
  wait
  for i in "${!copies[@]}"; do
    expect "the check notices ${broke[i]}" "*does not behave as krelbot needs: *${reasons[i]}*" "$(<"${copies[i]}/krelbot/reason")"
  done
fi

docker kill "$container" >/dev/null
expect 'a container that stops is noticed' no "$(container_works "$folder" >/dev/null 2>&1 || echo no)"

echo "$failures failed"
exit $((failures > 0))
