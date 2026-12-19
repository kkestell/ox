#!/usr/bin/env python3
# Sends one JSON-RPC request to the live oxd and prints its result as JSON.
# Usage: oxrpc.py METHOD [PARAMS_JSON]
import json, os, socket, sys

method = sys.argv[1]
params = json.loads(sys.argv[2]) if len(sys.argv) > 2 else {}
with socket.socket(socket.AF_UNIX) as sock:
    sock.settimeout(30)
    sock.connect(os.path.expanduser('~/.local/state/ox/oxd.sock'))
    sock.sendall(json.dumps({'jsonrpc': '2.0', 'id': 1, 'method': method, 'params': params}).encode() + b'\n')
    for line in sock.makefile('rb'):
        reply = json.loads(line)
        if reply.get('id') == 1:
            break
if 'error' in reply:
    sys.exit('error: ' + json.dumps(reply['error']))
print(json.dumps(reply.get('result'), indent=1))
