"""Run one isolated case. Input: a subscription login via CLAUDE_CODE_OAUTH_TOKEN."""
import asyncio
import json
import os
from pathlib import Path
import platform
import shutil
import sys
import tempfile
import time
import uuid

here = Path(__file__).resolve().parent
case = sys.argv[1]
assert case in ('mcp900', 'mcp300', 'mcp150', 'parallel', 'interrupt', 'hold600', 'hold240')
binary = os.environ['CLAUDE_BIN']


def record(source, line):
    assert os.environ['CLAUDE_CODE_OAUTH_TOKEN'] not in line
    # Omit private account information (subscription windows and account profile).
    if source == 'stdout':
        obj = json.loads(line)
        if obj.get('type') == 'rate_limit_event':
            line = '{"type":"rate_limit_event","rate_limit_info":"[redacted]"}'
        elif obj.get('response', {}).get('request_id') == 'init':
            data = obj['response'].get('response', {})
            if 'account' in data:
                data['account'] = '[redacted]'
                line = json.dumps(obj, separators=(',', ':'))
    print(f'{time.monotonic():.6f}\t{source}\t{line}', flush=True)


async def probe(root):
    project = root / 'project'
    env = dict(HOME=str(root), PATH='/opt/homebrew/bin:/usr/bin:/bin',
               CLAUDE_CONFIG_DIR=str(root / '.claude'), TMPDIR=str(root / 'tmp'),
               XDG_RUNTIME_DIR=str(root / 'run'), CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS='1',
               CLAUDE_CODE_OAUTH_TOKEN=os.environ['CLAUDE_CODE_OAUTH_TOKEN'])
    for path in (project, root / '.claude', root / 'tmp', root / 'run'):
        path.mkdir()
    args = [binary, '-p', '--input-format', 'stream-json', '--output-format', 'stream-json',
            '--verbose', '--include-partial-messages', '--replay-user-messages',
            '--permission-mode', 'manual', '--permission-prompt-tool', 'stdio',
            '--model', 'haiku', '--effort', 'low', '--strict-mcp-config',
            '--settings', '{"crossSessionInbound":"refuse"}']
    if case.startswith('mcp') or case == 'parallel':
        log = here / (case + '.mcp.tsv')
        log.touch(exist_ok=False)
        shutil.copyfile(here / 'server.py', root / 'server.py')
        config = {'mcpServers': {'probe': dict(command=sys.executable, alwaysLoad=True,
                    args=[str(root / 'server.py'), case, str(log)])}}
        args += ['--mcp-config', json.dumps(config), '--tools', '']
        if case == 'parallel':
            args += ['--allowedTools=mcp__probe__slow,mcp__probe__fast']
            prompt = 'Call mcp__probe__slow first and mcp__probe__fast second in parallel in the SAME response. Exactly one call to each. Then report both results briefly.'
        else:
            args += ['--allowedTools=mcp__probe__wait']
            prompt = 'Call mcp__probe__wait exactly once. Then report its result briefly. Do not retry on error.'
    else:
        args += ['--tools', 'Write']
        prompt = 'Use Write once to create probe.txt in the current directory containing only hello. Then report the outcome in one word. Do not retry.'
    record('host', f'macOS {platform.mac_ver()[0]} {platform.machine()}')
    version = await asyncio.create_subprocess_exec(binary, '--version', cwd=project, env=env, stdout=-1)
    record('version', (await version.communicate())[0].decode().strip())
    record('argv', json.dumps(args))
    proc = await asyncio.create_subprocess_exec(*args, cwd=project, env=env, stdin=-1, stdout=-1, stderr=-1, limit=2**24)

    async def stderr():
        async for line in proc.stderr:
            record('stderr', line.decode().rstrip('\n'))

    async def send(msg):
        line = json.dumps(msg, separators=(',', ':'))
        record('stdin', line)
        proc.stdin.write((line + '\n').encode())
        await proc.stdin.drain()

    async def user(text):
        await send(dict(type='user', uuid=str(uuid.uuid4()), session_id='', parent_tool_use_id=None,
                        message=dict(role='user', content=text)))

    async def allow(msg):
        await asyncio.sleep(int(case[4:]))
        req = msg['request']
        await send(dict(type='control_response', response=dict(subtype='success', request_id=msg['request_id'],
                   response=dict(behavior='allow', updatedInput=req['input'], toolUseID=req['tool_use_id'],
                                 decisionClassification='user_temporary'))))

    err = asyncio.create_task(stderr())
    held = None
    count = 0
    await send(dict(type='control_request', request_id='init', request=dict(subtype='initialize')))
    try:
        async for line in proc.stdout:
            record('stdout', line.decode().rstrip('\n'))
            msg = json.loads(line)
            kind = msg['type']
            if kind == 'control_response' and msg['response']['request_id'] == 'init':
                await user(prompt)
            elif kind == 'control_request':
                assert msg['request']['tool_name'] == 'Write'
                assert Path(msg['request']['input']['file_path']).resolve() == project / 'probe.txt'
                if case == 'interrupt':
                    await send(dict(type='control_request', request_id='stop', request=dict(subtype='interrupt')))
                else:
                    assert held is None
                    held = asyncio.create_task(allow(msg))
            elif kind == 'result':
                count += 1
            elif msg.get('subtype') == 'session_state_changed' and msg.get('state') == 'idle' and count:
                if case == 'interrupt' and count == 1:
                    await user('Reply exactly READY without using tools.')
                else:
                    record('host', 'close stdin')
                    proc.stdin.close()
        await err
        record('exit', str(await proc.wait()))
        if case.startswith('hold') or case == 'interrupt':
            path = project / 'probe.txt'
            record('probe.txt', repr(path.read_text()) if path.exists() else 'absent')
        if held and held.done():
            await held
    finally:
        if proc.returncode is None:
            proc.terminate()
            await proc.wait()


with tempfile.TemporaryDirectory(dir='/private/tmp', prefix='probe-') as temp:
    asyncio.run(asyncio.wait_for(probe(Path(temp)), timeout=1100))
