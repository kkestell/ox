#!/bin/sh
# Prints the disposable session's listed state and paused flag.
python3 "$(dirname "$0")/oxrpc.py" workspace/list | python3 -c "
import json,sys
for w in json.load(sys.stdin)['workspaces']:
    for s in w['sessions']:
        if s['session_id']==sys.argv[1]: print(s['state'], 'paused' if s.get('paused') else 'unpaused')
" "$1"
