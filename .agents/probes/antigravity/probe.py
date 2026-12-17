"""One probe per invocation: python3 probe.py <case> > <case>.log.

Timestamps are seconds since start. Byte strings use Python repr (including LF).
The driver removes its temporary tree on exit. Only the storage test reopens it.
See commands.txt for the signed-in runs and five one-off login setup attempts.
"""
import json
import os
from pathlib import Path
import re
import select
import shutil
import signal
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time

case = sys.argv[1]
start = time.monotonic()
agy = shutil.which('agy')
model = 'gemini-4-hydrogen-low'

def log(*args):
    # Byte counts include the original tier; the logs omit its account details.
    text = ' '.join(map(str, args))
    print(f'{time.monotonic() - start:.3f}', re.sub(r'"tier":\{[^{}]+\}', '"tier":"[redacted]"', text), flush=True)

def rpc(method, params, id=None):
    msg = dict(jsonrpc='2.0', method=method, params=params)
    if id is not None:
        msg['id'] = id
    return json.dumps(msg, separators=(',', ':')).encode() + b'\n'

def paths():
    log('generated paths', sorted(str(p.relative_to(root)) for p in root.rglob('*') if p.is_file() and 'builtin' not in p.parts))

def run(*args, data=b''):
    log('agy', *args)
    if data:
        log('stdin', repr(data))
    ret = subprocess.run([agy, *args], cwd=project, env=env, input=data, capture_output=True, timeout=45)
    log('stdout', repr(ret.stdout))
    log('stderr', repr(ret.stderr))
    log('exit', ret.returncode)

def acp(*args, resume=None):
    log('agy acp', *args)
    proc = subprocess.Popen([agy, 'acp', *args], cwd=project, env=env,
                            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    def send(data):
        log('stdin', repr(data))
        proc.stdin.write(data)
        proc.stdin.flush()
    def receive(id, on_update=None):
        while True:
            raw = proc.stdout.readline()
            if not raw:
                return None
            log('stdout', len(raw), repr(raw))
            m = json.loads(raw)
            if m.get('id') == id:
                return m
            if on_update:
                on_update(m)
    init = rpc('initialize', dict(protocolVersion=1, clientCapabilities={}, clientInfo=dict(name='probe', version='1')), 1)
    try:
        if case == 'pipe':
            proc.stdout.close()
            log('client closed stdout reader')
            send(init)
            log('exited before EOF', bool(proc.poll() is not None or select.select([proc.stderr], [], [], 2)[0]))
            return
        if case == 'framing':
            log('ready before input', bool(select.select([proc.stdout, proc.stderr], [], [], 0.5)[0]))
            send(b'{broken}\n\n' + init[:-1])
            log('ready before LF', bool(select.select([proc.stdout, proc.stderr], [], [], 0.5)[0]))
            send(b'\n')
        elif case == 'preinit':
            send(rpc('session/new', dict(cwd=str(project), mcpServers=[]), 2))
            receive(2)
            return
        else:
            send(init)
        if not receive(1):
            return
        if case in ['sigterm', 'sigint']:
            sig = getattr(signal, case.upper())
            log('signal', sig.name)
            proc.send_signal(sig)
            proc.wait(timeout=15)
            return
        if case == 'framing':
            send(rpc('probe/one', {}, 'first') + rpc('probe/two', {}, 3))
            for _ in range(2):
                line = proc.stdout.readline()
                log('stdout', len(line), repr(line))
            return
        if resume:
            send(rpc('session/load', dict(sessionId=resume, cwd=str(project), mcpServers=[]), 2))
            receive(2)
            return
        send(rpc('session/new', dict(cwd=str(project), mcpServers=[]), 2))
        res = receive(2)
        if not res or 'error' in res:
            return
        sid = res['result']['sessionId']
        send(rpc('session/set_model', dict(sessionId=sid, modelId=model), 3))
        if 'error' in receive(3):
            return
        def prompt(text, id, on_update=None):
            send(rpc('session/prompt', dict(sessionId=sid, prompt=[dict(type='text', text=text)]), id))
            return receive(id, on_update)
        if case in ['storage', 'provider']:
            prompt('Reply only plum. No tools.', 4)
        if case == 'cancel':
            sent = False
            def cancel(m):
                nonlocal sent
                if not sent and m.get('params', {}).get('update', {}).get('sessionUpdate') == 'agent_message_chunk':
                    send(rpc('session/cancel', dict(sessionId=sid)))
                    sent = True
            prompt('Print all numbers from 1 to 1000, one integer per line, no tools, no omissions or other text.', 4, cancel)
            prompt('Stop counting. Reply only plum. No tools.', 5)
        if case == 'delegate':
            def allow(m):
                if m.get('method') == 'session/request_permission':
                    call = m['params']['toolCall']
                    allow = call['name'] == 'invoke_subagent' or call['args'].get('CommandLine') == 'printf plum'
                    reply = dict(jsonrpc='2.0', id=m['id'], result=dict(outcome=dict(outcome='selected', optionId='allow' if allow else 'deny')))
                    send(json.dumps(reply).encode()+b'\n')
            prompt('Use invoke_subagent exactly once to delegate this task to a general purpose subagent: use run_command exactly once to run `printf plum` in this project, then return its stdout. Wait for it and repeat only its answer. Do not run the command yourself or use other tools except for waiting.', 4, allow)
        return sid
    finally:
        log('close stdin')
        proc.stdin.close()
        if not proc.stdout.closed:
            for line in proc.stdout:
                log('stdout', len(line), repr(line))
        log('stderr', repr(proc.stderr.read()))
        rc = proc.wait(timeout=15)
        log('exit', rc, 'shell status', 128 - rc if rc < 0 else rc)

with tempfile.TemporaryDirectory(dir='/private/tmp', prefix='agy-') as tmp:
    root = Path(tmp)
    home, config, project, scratch = (root / d for d in ['home', 'config', 'project', 'tmp'])
    for d in [home, config, project, scratch]:
        d.mkdir()
    state = home / '.gemini/antigravity-cli'
    env = dict(HOME=str(home), XDG_CONFIG_HOME=str(config), TMPDIR=str(scratch) + '/',
               PATH='/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin')
    log(case, env, 'cwd', project)
    if case in ['env', 'env-models']:
        overrides = dict(ANTIGRAVITY_GEMINI_DIR='alternate', ANTIGRAVITY_APP_DATA_DIR='probe-state',
                         ANTIGRAVITY_CONFIG_REL_DIR='probe-config')
        env.update(overrides)
        log('additional env', overrides)
    if case == 'no-update':
        env['AGY_CLI_DISABLE_AUTO_UPDATE'] = 'true'
        log('AGY_CLI_DISABLE_AUTO_UPDATE=true')
        run('models')
        paths()
    elif case == 'acp-path':
        run('acp', '--app-data-dir', str(root / 'testdata'), data=rpc('initialize', dict(protocolVersion=1,clientCapabilities={}), 1))
        paths()
    elif case in ['headless-underscore', 'headless-app-data']:
        flag = '--gemini_dir' if case == 'headless-underscore' else '--app_data_dir'
        run(flag, str(root / 'testdata'), '--input-format', 'stream-json', '--output-format', 'stream-json', '--model', model, '--effort', 'low')
        paths()
    elif case in ['dirs', 'dirs-headless', 'dirs-relative', 'dirs-relative-headless']:
        path = root / 'testdata'
        if 'relative' in case:
            path = Path('..') / 'testdata'
        flags = ['--gemini-dir', str(path), '--app-data-dir', 'probe-state']
        if 'headless' in case:
            run(*flags, '--input-format', 'stream-json', '--output-format', 'stream-json', '--model', model, '--effort', 'low')
        else:
            acp(*flags)
        paths()
    elif case in ['normal-login', 'storage', 'cancel', 'delegate', 'provider']:
        if case == 'provider':
            # No server: keep the ephemeral port bound but never call listen().
            sock = socket.socket()
            sock.bind(('127.0.0.1', 0))
            env['HTTPS_PROXY'] = 'http://127.0.0.1:' + str(sock.getsockname()[1])
            log('HTTPS_PROXY', env['HTTPS_PROXY'])
        env['HOME'] = str(Path.home())
        log('HOME changed back to login home; config and data redirected')
        flags = ['--gemini-dir', str(home / '.gemini'), '--app-data-dir', 'antigravity-cli']
        signal.alarm(120)
        session = acp(*flags)
        paths()
        if session and case == 'storage':
            for db in [state / 'conversation_summaries.db', state / 'conversations' / (session + '.db')]:
                log('sqlite read-only', db)
                with sqlite3.connect(f'file:{db}?mode=ro', uri=True) as conn:
                    log('tables', conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall())
                    for (table,) in conn.execute("SELECT name FROM sqlite_master WHERE type='table'"):
                        columns = [col[1] for col in conn.execute(f'PRAGMA table_info("{table}")')]
                        log(table, columns, conn.execute(f'SELECT COUNT(*) FROM "{table}"').fetchone())
                        for col in columns:
                            rows = conn.execute(f'SELECT "{col}" FROM "{table}" WHERE "{col}"=?', (session,)).fetchall()
                            if rows:
                                log(table, col, rows)
            acp(*flags, resume=session)
    elif case in ['paths', 'env-models']:
        run('models')
        paths()
    elif case == 'help':
        run('--help')
    elif case == 'version':
        run('--version')
    elif case == 'acp-help':
        run('acp', '--help')
    elif case == 'flags':
        run('acp', '--mode', 'plan')
    elif case == 'invalid':
        run('acp', data=b'{broken}\n')
    elif case == 'stdin-eof':
        run('acp')
    elif case == 'tools':
        env['HOME'] = str(Path.home())
        log('HOME changed back to login home; config and data redirected')
        run('--gemini_dir', str(home / '.gemini'), '--input-format', 'stream-json', '--output-format', 'stream-json',
            '--model', model, '--effort', 'low', data=b'{"event":"user","message":{"content":"Reply only oat, no tools."}}\n')
        paths()
    elif case == 'headless':
        run('--input-format', 'stream-json', '--output-format', 'stream-json', '--model', model, '--effort', 'low')
    elif case in ['env', 'auth', 'preinit', 'framing', 'sigint', 'sigterm', 'pipe']:
        signal.alarm(100)
        acp()
        if case in ['env', 'auth']:
            paths()
    else:
        raise ValueError(case)
