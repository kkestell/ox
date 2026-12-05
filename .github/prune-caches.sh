#!/bin/sh
# prune-caches.sh PREFIX KEY deletes this ref's Actions caches whose keys start
# with PREFIX, except KEY, the one the job just saved. Each cache family then
# holds one entry, so the repository's caches stay within GitHub's 10 GB.
set -eu
gh cache list --ref "$GITHUB_REF" --key "$1" --limit 100 --json id,key \
    --jq ".[] | select(.key != \"$2\") | .id" |
    while read -r id; do gh cache delete "$id"; done
