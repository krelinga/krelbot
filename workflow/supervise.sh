# Runs the command $1, in the dev container. Stops it and everything it started when
# standard input closes, because nothing outside the container can. Also stops what it
# left running when it ends, except for services that have detached themselves.
set -m # Gives each background job its own process group.
bash -c "$1" </dev/null 2>&1 &
command=$!
{ read -r _; kill -KILL -- "-$command"; } >/dev/null 2>&1 &
watcher=$!
wait "$command"
status=$?
kill -KILL -- "-$command" "-$watcher" 2>/dev/null
exit "$status"
