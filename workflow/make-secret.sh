#!/usr/bin/env bash
#
# Makes the secret that proves to the proxy which run this is, and a folder to upload as
# an artifact named after the secret's hash. GitHub records which run uploaded it. See
# "Runs without an identity token" in docs/design.md.
. "$(dirname "$0")/lib.sh"

secret=$(openssl rand -hex 32)
echo "::add-mask::$secret"
printf %s "$secret" >"$state/secret"
mkdir -p "$state/proof"
echo 'Proves to krelbot which run this is. Only the name of the artifact matters.' >"$state/proof/about.txt"
{
  echo "artifact=krelbot-$(printf %s "$secret" | sha256sum | cut -d' ' -f1)"
  echo "folder=$state/proof"
} >>"$GITHUB_OUTPUT"
