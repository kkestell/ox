#!/usr/bin/env python3
# Approves the session's first waiting approval, then waits for a background
# process. Usage: proc-approve.py SESSION_ID
import json, subprocess, sys, time, os
rpc = os.path.join(os.path.dirname(__file__), 'oxrpc.py')
def call(m, p): return json.loads(subprocess.check_output(['python3', rpc, m, json.dumps(p)]))
sid = sys.argv[1]
approved = False
while True:
    s = call('session/get', {'session_id': sid})
    if any(p['state'] == 'background' for p in s.get('processes', [])):
        print(json.dumps(s['processes'], indent=1)); break
    if not approved and s.get('approvals'):
        a = s['approvals'][0]
        print('approving', a['request']['tool_name'], json.dumps(a['request']['input'])[:200])
        call('session/approve', {'session_id': sid, 'request_id': a['request_id'], 'response': {'behavior': 'allow', 'updatedInput': a['request']['input']}})
        approved = True
    time.sleep(1)
