#!/bin/sh
# Required: CLAUDE_CODE_OAUTH_TOKEN from the subscription, and CLAUDE_BIN.
set -eu
: "${CLAUDE_CODE_OAUTH_TOKEN:?}" "${CLAUDE_BIN:?}"
cd "$(dirname "$0")"
set -C
for case in mcp900 hold600 mcp300 hold240 mcp150 interrupt parallel; do
    python3 run.py "$case" > "$case.tsv" &
done
wait
