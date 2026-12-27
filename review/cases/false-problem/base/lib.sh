# Shared by the scripts here. Source it after "set -e".

# project_name NAME : print NAME if it is a valid project name, or fail.
project_name() {
  [[ $1 =~ ^[a-z0-9-]+$ ]] || { echo "invalid project name: $1" >&2; return 1; }
  printf '%s\n' "$1"
}
