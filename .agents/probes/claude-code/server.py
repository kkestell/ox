"""Stdio MCP fixture; append both directions to a separate timed log."""
import json
from pathlib import Path
import sys
import threading
import time

case, filename = sys.argv[1:]
lock = threading.Lock()
started = threading.Event()


def record(direction, line):
    with Path(filename).open('a') as f:
        print(f'{time.monotonic():.6f}\t{direction}\t{line}', file=f)


def reply(msg_id, result):
    line = json.dumps(dict(jsonrpc='2.0', id=msg_id, result=result))
    with lock:
        record('server', line)
        print(line, flush=True)


def call(msg):
    name = msg['params']['name']
    if name == 'slow':
        started.wait(20)
        time.sleep(1)
    elif name == 'fast':
        started.set()
    else:
        time.sleep(int(case[3:]))
    reply(msg['id'], {'content': [{'type': 'text', 'text': name + ' done'}]})


for line in sys.stdin:
    with lock:
        record('client', line.rstrip('\n'))
    msg = json.loads(line)
    if 'id' not in msg:
        continue
    method = msg.get('method')
    if method == 'initialize':
        reply(msg['id'], dict(protocolVersion=msg['params']['protocolVersion'],
                              capabilities={'tools': {}}, serverInfo=dict(name='probe', version='1.0')))
    elif method == 'tools/list':
        names = ['slow', 'fast'] if case == 'parallel' else ['wait']
        reply(msg['id'], {'tools': [dict(name=name, description='Return a test string.',
            annotations={'readOnlyHint': True}, inputSchema={'type': 'object', 'properties': {}})
            for name in names]})
    elif method == 'tools/call':
        threading.Thread(target=call, args=(msg,)).start()
    else:
        reply(msg['id'], {})
