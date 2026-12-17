"""Run from this directory: python3 run.py [case ...]. Only talks to loopback."""
import gzip
import json
import queue
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

RPC = ['--mode', 'rpc']
CLEAN = ['--no-extensions', '--no-mcp', '--no-skills', '--no-prompt-templates']
NOFILE = ['--no-session', *CLEAN, '--tools', 'read,bash,edit,write']
INVALID = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+y6ZkAAAAASUVORK5CYII='
PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg=='
CASES = {}

def case(fn):
    CASES[fn.__name__] = fn
    return fn


def log(channel, value):
    with lock:
        out.write(json.dumps([round((time.monotonic()-start)*1000, 3), channel, value]) + '\n')


def put(path, value):
    if not isinstance(value, str):
        value = json.dumps(value)
    path.parent.mkdir(exist_ok=True, parents=True)
    path.write_text(value)
    log('write', [str(path), value])


def inspect(path):
    log('file', [str(path), path.read_text() if path.exists() else None])


def await_file(path):
    end = time.monotonic()+15
    while not path.exists():
        if time.monotonic() > end:
            raise TimeoutError(f'hung waiting for {path}')
        time.sleep(.01)
    inspect(path)


def tool(name, **args):
    return name, args


class Provider(BaseHTTPRequestHandler):
    def log_message(self, *args): pass

    def do_POST(self):
        raw = self.rfile.read(int(self.headers['Content-Length'])).decode()
        log(self.path, raw)
        if 'authorization' in self.headers:
            log('dummy key matched', self.headers['authorization'] == 'Bearer fixture-key')
        action = actions.pop(0) if actions else 'answer'
        if isinstance(action, int):
            data = json.dumps({'error': {'message': {429:'rate limit exceeded', 401:'fixture unauthorized', 503:'overloaded'}[action]}})
            log('error', [action, data])
            self.send_response(action)
            self.send_header('Content-Type', 'application/json')
            self.end_headers()
            self.wfile.write(data.encode())
            return
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.end_headers()

        def send(data):
            raw = 'data: ' + (data if isinstance(data, str) else json.dumps(data)) + '\n\n'
            log('sse', raw)
            self.wfile.write(raw.encode())

        def chunk(delta, stop=None):
            obj = dict(id='chatcmpl-probe', object='chat.completion.chunk', created=1,
                       model=json.loads(raw)['model'], choices=[dict(index=0,delta=delta,finish_reason=stop)])
            if stop:
                count = 50000 if action == 'large usage' else 100
                obj['usage'] = dict(prompt_tokens=count, completion_tokens=20, total_tokens=count+20,
                                    prompt_tokens_details=dict(cached_tokens=30))
            send(obj)

        chunk({'role':'assistant'})
        if action == 'partial call':
            call = dict(index=0,id='call_1234',type='function',function=dict(name='read',arguments='{"path":"sam'))
            chunk(dict(tool_calls=[call]))
            if not release.wait(15): raise TimeoutError('hung awaiting release')
            return
        if action == 'emoji':
            chunk({'content':'\ud83d'})
            chunk({'content':'\ude03'})
            chunk({}, 'stop')
        elif isinstance(action, list):
            for i, (name, args) in enumerate(action):
                ident = 'call_1234' if args == {'path':'sample.txt'} else f'call_{i+1}'
                call = dict(index=i,id=ident,type='function',function=dict(name=name,arguments=json.dumps(args)))
                chunk(dict(tool_calls=[call]))
            chunk({}, 'tool_calls')
        else:
            if action == 'think':
                chunk({'reasoning_content':'reason'})
            chunk({'content':'part '})
            if action == 'hold':
                if not release.wait(15): raise TimeoutError('hung awaiting release')
                if not finish: return
            chunk({'content':action})
            chunk({}, 'stop')
        send('[DONE]')


def run(args, directory=None):
    global proc, threads, replies
    replies = queue.Queue()
    argv = ['pi', *args]
    directory = directory or project
    log('exec', [argv, str(directory), env])
    proc = subprocess.Popen(argv, env=env, cwd=directory, stdin=-1, stdout=-1, stderr=-1)
    log('pid',proc.pid)

    def pump(channel, stream):
        for line in stream:
            log(channel, line.decode())
            if channel == 'stdout':
                replies.put(line)
        if channel == 'stdout': replies.put(None)
    threads = [threading.Thread(target=pump, args=(channel, getattr(proc, channel))) for channel in ['stdout','stderr']]
    for t in threads: t.start()


def stop(sig=None):
    global proc
    if sig:
        log('signal', sig.name)
        proc.send_signal(sig)
    else:
        log('stdin', None)
        proc.stdin.close()
    rc = proc.wait(15)
    for t in threads: t.join()
    log('exit',rc)
    proc = None


def cli(*args):
    run(args)
    stop()


def send(raw):
    log('stdin',raw)
    proc.stdin.write(raw.encode())
    proc.stdin.flush()


def until(kind, **match):
    while True:
        raw = replies.get(timeout=15)
        if raw is None: return None
        obj = json.loads(raw)
        if obj['type'] == kind and all(obj.get(k) == v for k, v in match.items()):
            return obj


def rpc(kind, **args):
    global serial
    serial += 1
    req = dict(id=str(serial),type=kind,**args)
    send(json.dumps(req)+'\n')
    return until('response', id=req['id'])


def state():
    return rpc('get_state')['data']


def ask(message, **args):
    response = rpc('prompt', message=message, **args)
    if response['success'] and response['data']['disposition']=='started':
        until('agent_settled')


def setup(port):
    global env, provider, settings, agent, project, actions, release, finish, serial, proc
    proc, actions, serial, release, finish = None, [], 0, threading.Event(), False
    home, agent, project = root/'home', root/'agent', root/'project'
    for directory in (home, agent, project, root/'tmp'): directory.mkdir()
    env = dict(HOME=str(home), PATH='/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin',
               TMPDIR=str(root/'tmp'), PI_OFFLINE='1', PI_CODING_AGENT_DIR=str(agent), LANG='en_US.UTF-8')
    provider = dict(baseUrl=f'http://127.0.0.1:{port}/v1', api='openai-completions',apiKey='fixture-key',
                    models=[dict(id='fixture',input=['text','image'],contextWindow=60000,
                                 cost=dict(input=2, output=4, cacheRead=1, cacheWrite=3)),
                            dict(id='reflect',reasoning=True)])
    settings = dict(defaultProvider='loopback',defaultModel='fixture',cacheWarming='off',
                    retry=dict(enabled=False, maxRetries=1,baseDelayMs=100,provider=dict(maxRetries=0)))
    put(agent/'models.json',dict(providers=dict(loopback=provider)))
    put(agent/'settings.json',settings)
    cli('--version')


@case
def startup():
    for _ in range(3):
        run(RPC+NOFILE)
        state()
        stop()
    run(RPC+NOFILE)
    time.sleep(1)
    ask('first')
    send('{\r\n')
    until('response',command='parse')
    send('{"id":"crlf","type":"get_commands"}\r\n')
    until('response',id='crlf')
    stop()


@case
def environment_literal(): environment('PROBE_KEY')


@case
def environment(key='$PROBE_KEY'):
    home_agent = root/'home/.pi/agent'
    shutil.copytree(agent,home_agent)
    log('copytree',[str(agent),str(home_agent)])
    del env['PI_CODING_AGENT_DIR']
    run(RPC)
    state()
    stop()
    env.update(PI_CODING_AGENT_DIR=str(agent),PI_CODING_AGENT_SESSION_DIR=str(root/'other'),PROBE_KEY='fixture-key')
    provider['apiKey']=key
    put(agent/'models.json',dict(providers=dict(loopback=provider)))
    actions.append([tool('bash',command='pwd; printf "%s\\n" "$HOME" "$AI_AGENT" "$PI_CODING_AGENT" "$PI_PROVIDER" "$PI_MODEL" "$PI_REASONING_LEVEL" "$PI_SESSION_ID" "$PI_SESSION_FILE"')])
    run(RPC+CLEAN)
    state()
    ask('environment')
    stop()
    run(RPC+['--agent-dir',str(home_agent),'--session-dir',str(root/'flag')])
    state()
    stop()


def end_probe(sig, active):
    run(RPC+NOFILE)
    state()
    if active:
        actions.append('hold')
        rpc('prompt',message='hold')
        until('message_update')
        until('message_update')
    stop(sig)
    release.set()


@case
def term(): end_probe(signal.SIGTERM, False)
@case
def interrupt(): end_probe(signal.SIGINT, False)
@case
def term_text(): end_probe(signal.SIGTERM, True)
@case
def interrupt_text(): end_probe(signal.SIGINT, True)
@case
def eof_text(): end_probe(None, True)


@case
def sessions():
    run(RPC+CLEAN)
    initial = state()
    file = Path(initial['sessionFile'])
    inspect(file)
    ask('one')
    ask('two')
    rpc('set_session_name',name='probe')
    state()
    inspect(file)
    rpc('get_entries')
    entry = rpc('get_fork_messages')['data']['messages'][1]
    rpc('fork',entryId=entry['entryId'])
    fork = state()
    rpc('get_messages')
    ask('alternate')
    inspect(Path(fork['sessionFile']))
    rpc('new_session')
    state()
    rpc('get_messages')
    rpc('switch_session',sessionPath=str(file))
    state()
    rpc('clone')
    state()
    rpc('get_messages')
    stop()
    inspect(file)
    other = root/'other'
    other.mkdir()
    for flag, key, directory in [('--session',initial['sessionId'],project),('--session',str(file),other),
                                 ('--session',initial['sessionId'],other),('--fork',str(file),other)]:
        load(flag,key,directory)
    shutil.rmtree(project)
    log('rmtree',str(project))
    load('--session',str(file),other)
    load('--fork',str(file),other)


def load(flag,key,directory):
    run(RPC+CLEAN+[flag,key],directory)
    if rpc('get_state'):
        rpc('get_messages')
        actions.append([tool('bash',command='pwd')])
        ask('directory')
    stop()


@case
def models():
    cli('--list-models','loopback')
    run(RPC+NOFILE+['--provider','loopback','--model','reflect','--thinking','low'])
    state()
    rpc('get_available_models')
    rpc('get_available_thinking_levels')
    rpc('set_thinking_level',level='high')
    state()
    actions.append('think')
    ask('reason')
    for level in ['xhigh','bogus']:
        rpc('set_thinking_level',level=level)
        state()
    rpc('set_model',provider='loopback',modelId='absent')
    state()
    rpc('set_model',provider='loopback',modelId='fixture')
    rpc('get_available_thinking_levels')
    state()
    ask('switched')
    stop()


@case
def bad_model():
    run(RPC+NOFILE+['--provider','loopback','--model','unknown-model'])
    rpc('get_state')
    stop()


@case
def unknown():
    run(RPC+NOFILE+['--model','not-a-real-model-abc123'])
    rpc('get_state')
    stop()


@case
def bad_level():
    run(RPC+NOFILE+['--thinking','bogus'])
    rpc('get_state')
    stop()


@case
def image_invalid(): image(INVALID)


@case
def image(data=PNG):
    run(RPC+NOFILE)
    ask('pixel',images=[dict(type='image',mimeType='image/png',data=data)])
    stop()


@case
def queueing():
    global finish
    run(RPC+NOFILE)
    actions.append('hold')
    rpc('prompt',message='first')
    until('message_update')
    until('message_update')
    rpc('prompt',message='rejected')
    rpc('prompt',message='later',streamingBehavior='followUp')
    rpc('prompt',message='next',streamingBehavior='steer')
    state()
    finish = True
    release.set()
    until('agent_settled')
    state()
    stop()


@case
def tools():
    actions.extend([[tool('bash',command='sleep .3; echo slow'), tool('bash',command='echo fast'),
                     tool('read',path='missing')], [tool('write',path='result',content='written'),tool('write',path='invalid')]])
    run(RPC+['--no-session'])
    rpc('get_commands')
    rpc('get_session_stats')
    ask('tools')
    inspect(project/'result')
    inspect(project/'invalid')
    rpc('get_session_stats')
    rpc('get_last_assistant_text')
    stop()


@case
def expanded():
    run(RPC+['--no-session','--tools','read,bash,edit,write,grep,find,ls,powershell,codemode,tool_search'])
    ask('inventory')
    stop()


@case
def read():
    put(project/'sample.txt','fixture contents')
    actions.extend([[tool('read',path='sample.txt')],'answer','emoji'])
    run(RPC+NOFILE)
    ask('Read sample.txt.')
    ask('emoji')
    stop()


@case
def partial():
    actions.append('partial call')
    run(RPC+NOFILE)
    rpc('prompt',message='partial read')
    until('message_update')
    until('message_update')
    rpc('abort')
    release.set()
    stop()


def compact(before):
    settings['compaction']=dict(enabled=not before,keepRecentTokens=1,reserveTokens=16000)
    put(agent/'settings.json',settings)
    actions.extend(['large usage','hold'])
    run(RPC+NOFILE)
    if before:
        ask('first')
        rpc('set_auto_compaction',enabled=True)
    send('{"type":"prompt","id":"ask","message":"compact"}\n')
    if until('compaction_start'):
        rpc('abort')
    release.set()
    stop()


@case
def pre(): compact(True)
@case
def post(): compact(False)


@case
def abort_tool():
    actions.append([tool('bash',command='echo begun; touch running; sleep 12; touch finished')])
    run(RPC+NOFILE)
    rpc('prompt',message='run')
    until('tool_execution_start')
    await_file(project/'running')
    rpc('abort')
    state()
    inspect(project/'finished')
    ask('next')
    stop()


@case
def abort_text():
    actions.append('hold')
    run(RPC+NOFILE)
    rpc('prompt',message='run')
    until('message_update')
    until('message_update')
    rpc('prompt',message='queued',streamingBehavior='followUp')
    rpc('abort')
    release.set()
    state()
    ask('after')
    stop()


@case
def background():
    actions.append([tool('bash',command='(touch started; for i in {1..100}; do if test -f release; then echo done > finished; break; fi; sleep .05; done) </dev/null >child.log 2>&1 & echo launched')])
    run(RPC+NOFILE)
    ask('background')
    await_file(project/'started')
    inspect(project/'finished')
    state()
    put(project/'release','')
    await_file(project/'finished')
    state()
    stop()


@case
def retry():
    run(RPC+NOFILE)
    rpc('set_auto_retry',enabled=True)
    actions.extend([429,'recovered',503,503])
    ask('rate')
    ask('overload')
    state()
    stop()


@case
def errors():
    run(RPC+NOFILE)
    actions.extend([401,429,503])
    for message in ['auth','limit','server','ok']:
        ask(message)
    stop()


@case
def no_auth():
    for name in ('models.json','settings.json'):
        (agent/name).unlink()
        log('unlink',str(agent/name))
    run(RPC+NOFILE)
    if rpc('get_state'):
        if not rpc('get_available_models')['data']['models']:
            ask('no auth')
    stop()


@case
def modes():
    for mode in [['-p'], ['--mode','json']]:
        actions.extend([[tool('bash',command='echo tool')],'final'])
        cli(*NOFILE,*mode,'one shot')
        actions.append(401)
        cli(*NOFILE,*mode,'error')


@case
def missing_key():
    provider['apiKey']='$MISSING_KEY'
    put(agent/'models.json',dict(providers=dict(loopback=provider)))
    run(RPC+NOFILE)
    state()
    ask('no key')
    stop()


@case
def resources_parent(): resources(True)


@case
def resources(parent=False):
    sub = project/'sub'
    local = project if parent else sub
    put(agent/'AGENTS.md','global instructions')
    put(project/'AGENTS.md','outer instructions')
    put(project/'CLAUDE.md','outer alternative')
    put(sub/'AGENTS.md','inner instructions')
    put(local/'.pi/skills/probe-skill/SKILL.md','---\nname: probe-skill\ndescription: skill description\n---\nskill body')
    put(local/'.pi/prompts/template.md','---\ndescription: prompt description\n---\ntemplate body $1')
    put(local/'.pi/extensions/probe.ts','''export default function(pi) {
      pi.on('before_agent_start', async e => ({systemPrompt:e.systemPrompt + '\\nextension marker'}));
      pi.registerCommand('probe',{ description:'extension command', handler:async () => {} });
    }''')
    for flag in ['--approve','--no-approve']:
        run(RPC+['--no-session',flag],sub)
        rpc('get_commands')
        ask('inventory')
        if flag == '--approve':
            ask('/probe')
            ask('/template argument')
            ask('/skill:probe-skill argument')
        stop()


@case
def mcp():
    server = root/'server.py'
    put(server, '''import sys,json
with open(sys.argv[1],'a') as f:
    for line in sys.stdin:
        f.write('< '+line); f.flush()
        req=json.loads(line)
        if 'id' not in req: continue
        result={}
        if req['method']=='initialize':
            result=dict(protocolVersion='2025-11-25',capabilities={'tools':{}},serverInfo=dict(name='probe',version='1'))
        if req['method']=='tools/list':
            result=dict(tools=[dict(name='echo',description='probe echo',inputSchema=dict(type='object',properties={'text':{'type':'string'}}))])
        if req['method']=='tools/call':
            text=req['params']['arguments']['text']
            if text=='hold': continue
            result=dict(content=[dict(type='text',text='echo '+text)])
        raw=json.dumps(dict(jsonrpc='2.0',id=req['id'],result=result))
        print('> '+raw,file=f,flush=True)
        print(raw,flush=True)
''')
    trace = root/'mcp.log'
    cfg = agent/'mcp.json'
    cli('mcp')
    cli('mcp','add','probe','--','python3',str(server),str(trace))
    inspect(cfg)
    cli('mcp','list')
    run(RPC+['--no-session'])
    ask('default exposure')
    stop()
    config = json.loads(cfg.read_text())
    config['mcpServers']['probe'].update(exposure='direct',timeout=1)
    put(cfg,config)
    actions.extend([[tool('mcp__probe__echo',text='test')],[tool('mcp__probe__echo',text='hold')]])
    run(RPC+['--no-session'])
    ask('direct')
    stop()
    inspect(trace)


for name in sys.argv[1:] or CASES:
    probe = CASES[name]
    print(name,flush=True)
    with tempfile.TemporaryDirectory(dir='/private/tmp') as tmp, gzip.open(name+'.jsonl.gz','wt') as out:
        root, lock, start = Path(tmp), threading.Lock(), time.monotonic()
        with ThreadingHTTPServer(('127.0.0.1',0),Provider) as httpd:
            httpd.daemon_threads = False
            thread = threading.Thread(target=httpd.serve_forever,args=(.05,))
            thread.start()
            try:
                setup(httpd.server_port)
                probe()
            except Exception as e:
                log('exception',repr(e))
                raise
            finally:
                release.set()
                if proc:
                    proc.kill()
                    proc.wait()
                    for t in threads: t.join()
                httpd.shutdown()
                thread.join()
