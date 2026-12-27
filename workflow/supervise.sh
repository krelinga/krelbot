# Runs the command $1, in the dev container. Stops it and everything it started when
# standard input closes, because nothing outside the container can. Also stops what it
# left running when it ends, except for services that have detached themselves.
set -m # Gives each background job its own process group.
bash -c -- "$1" </dev/null 2>&1 &
command=$!
exec 2>/dev/null # Bash would add messages about its jobs to the command's output.
{ read -r _; kill -KILL -- "-$command"; } &
watcher=$!
wait "$command"
status=$?
kill -KILL -- "-$command" "-$watcher"
exit "$status"
