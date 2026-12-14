"""Load a screenshot scene and serve its disposable Ox instance."""

import argparse
import contextlib
import copy
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import select
import shlex
import signal
import subprocess
import sys
import tempfile
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parents[1]
SCENES_DIR = ROOT / "docs" / "screenshots"
SCHEMES = ("light", "dark")
# Stamps sit half a minute inside the minute they name, so a capture that
# starts within half a minute of its clock shows the same ages and times left.
MARGIN = timedelta(seconds=30)


def stamp(now, minutes_ago):
    return (now - timedelta(minutes=minutes_ago) - MARGIN).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def stamp_ahead(now, minutes):
    """Returns the time minutes from now, or minutes before it when negative, as oxd writes times."""
    margin = MARGIN if minutes >= 0 else -MARGIN
    return (now + timedelta(minutes=minutes) + margin).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def compile_history(steps, start_minutes_ago, now):
    entries = []
    minutes = float(start_minutes_ago)
    turn = None
    tools = 0

    def add(kind, **fields):
        nonlocal minutes
        entry = dict(type=kind, time=stamp(now, minutes), **fields)
        if turn and kind not in ("usage", "context"):
            entry["message_id"] = turn
        entries.append(entry)
        minutes = max(minutes - 0.2, 0.0)

    for step in steps:
        kind = step["type"]
        if kind == "prompt":
            turn = f"msg-{len(entries)}"
            extra = {k: v for k, v in step.items() if k not in ("type", "text")}
            add("prompt", text=step["text"], **extra)
        elif kind == "message":
            turn = f"msg-{len(entries)}"
            add("prompt", text=step["text"], **{"from": step["from"], "from_label": step["from_label"]})
        elif kind == "reports":
            turn = f"msg-{len(entries)}"
            add("prompt", text="", reports=step["reports"])
        elif kind == "reasoning":
            add("reasoning_delta", text=step["text"])
        elif kind == "text":
            add("text_delta", text=step["text"])
        elif kind == "call":
            tools += 1
            tool_id = f"toolu_{tools:04d}"
            add("tool_use", tool_use_id=tool_id, tool_name=step["tool"], input=step.get("input", {}))
            if "result" in step and step["result"] is not None:
                images = {"images": step["images"]} if "images" in step else {}
                add("tool_result", tool_use_id=tool_id,
                    result=dict(text=step["result"], is_error=bool(step.get("error", False))), **images)
        elif kind == "done":
            add("result", result=dict(text=step.get("text", ""), is_error=bool(step.get("error", False))))
            turn = None
        elif kind == "exited":
            add("exited", error=step["error"])
        elif kind == "parked":
            add("parked")
            turn = None
        elif kind == "context":
            add("context", context=dict(tokens=step["tokens"], window=step["window"]))
        elif kind == "usage":
            windows = [
                dict(interval_seconds=w["interval_seconds"], used_percent=w["used_percent"],
                     resets_at=stamp_ahead(now, w["resets_in_minutes"]))
                for w in step["windows"]
            ]
            add("usage", usage=windows)
        else:
            raise ValueError(f"unknown history step type: {kind}")
    return entries


def example_steps(prompt, reply, running=False):
    steps = [{"type": "prompt", "text": prompt}, {"type": "text", "text": reply}]
    if not running:
        steps.append({"type": "done"})
    return steps


# MERGED_KEYS are the scene fields a scene adds entries to instead of
# replacing. Their objects merge at every depth; their lists replace.
MERGED_KEYS = ("histories", "approvals", "images", "session_overrides", "directories")


def merge_objects(base, override):
    result = copy.deepcopy(base)
    for k, v in override.items():
        if isinstance(v, dict) and isinstance(result.get(k), dict):
            result[k] = merge_objects(result[k], v)
        else:
            result[k] = copy.deepcopy(v)
    return result


def deep_merge(base, override):
    result = copy.deepcopy(base)
    for k, v in override.items():
        if isinstance(v, dict) and isinstance(result.get(k), dict) and k in MERGED_KEYS:
            result[k] = merge_objects(result[k], v)
        else:
            result[k] = copy.deepcopy(v)
    return result


def load_scene(path):
    raw = json.loads(Path(path).read_text())
    if "base" in raw:
        base = load_scene(Path(path).parent / raw["base"])
        merged = deep_merge(base, raw)
        merged.pop("base", None)
        return merged
    return raw


def platforms_of(scene):
    return scene.get("platforms", ["desktop"])


def default_settings(harness):
    model = "claude-sonnet-5-5" if harness == "claude" else "openai/gpt-6.2-sol"
    return dict(model=model, effort="medium" if harness == "claude" else "high", permission_mode="auto")


def render_image(spec):
    """Returns PNG bytes ImageMagick draws from spec, such as {"size": "640x400", "fill": "gradient:#f6d365-#fda085"}."""
    return subprocess.run(["magick", "-size", spec["size"], spec["fill"], "png:-"],
                          check=True, capture_output=True).stdout


def stop(process, timeout=5):
    """Stops process and its group, killing it when it outlives timeout."""
    with contextlib.suppress(ProcessLookupError):
        os.killpg(process.pid, signal.SIGTERM)
    try:
        process.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        with contextlib.suppress(ProcessLookupError):
            os.killpg(process.pid, signal.SIGKILL)
        process.wait()


def run(*args, **kwargs):
    return subprocess.run(args, check=True, **kwargs)


def discover_scenes(names):
    if names:
        paths = []
        for n in names:
            p = Path(n) if n.endswith(".json") else SCENES_DIR / f"{n}.json"
            if not p.exists():
                raise SystemExit(f"scene not found: {p}")
            paths.append(p)
        return paths
    return sorted(p for p in SCENES_DIR.glob("*.json") if not p.name.startswith("_"))


def inside(root, name):
    path = Path(name)
    if path.is_absolute() or '..' in path.parts or '.git' in path.parts:
        raise ValueError(f"not a scene-relative path: {name}")
    return root / path


def seed(scene, root, env, now):
    images = {}

    def image(spec):
        key = spec['size'], spec['fill']
        if key not in images:
            images[key] = render_image(spec)
        return images[key][:8] if spec.get('corrupt') else images[key]

    def write(path, data):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)

    def git(path, *args):
        run('git', '-C', path, '-c', 'user.name=Sam', '-c', 'user.email=sam@example.invalid',
            '-c', 'core.hooksPath=/dev/null', *args, env=env, stdout=subprocess.DEVNULL)

    def files(directory, spec):
        for folder, entries in spec.get('files', {}).items():
            for name, is_dir in entries:
                path = inside(inside(directory, folder), name)
                if is_dir:
                    path.mkdir(parents=True, exist_ok=True)
                else:
                    write(path, b'')
        contents = {name: text.encode() for name, text in spec.get('file_contents', {}).items()}
        contents.update({name: image(im) for name, im in spec.get('file_images', {}).items()})
        contents.update({name: b'\0' for name in spec.get('file_errors', {})})
        for name, data in contents.items():
            write(inside(directory, name), data)
        changes = spec.get('changes')
        if changes is None:
            return
        for change in changes['files']:
            path = inside(directory, change['path'])
            if change['status'] == 'added':
                path.unlink(missing_ok=True)
            else:
                write(path, b'// Previous implementation.\n' * change['removed'])
        git(directory, 'add', '.')
        git(directory, 'commit', '-q', '--allow-empty', '-m', 'Example files')
        for change in changes['files']:
            path = inside(directory, change['path'])
            if change['status'] == 'deleted':
                path.unlink()
            else:
                write(path, contents.get(change['path'], b'// Example implementation.\n' * change['added']))

    attachments = {}
    for name, spec in scene.get('images', {}).items():
        path = inside(root / 'images', name + '.png')
        write(path, image(spec))
        attachments[name] = str(path)
    for skill in scene.get('skills', []):
        fields = ''.join(f'{k.replace("_", "-")}: {json.dumps(v)}\n' for k, v in skill.items())
        write(inside(root / 'skills', skill['name']) / 'SKILL.md', f'---\n{fields}---\n'.encode())

    workspaces, sessions = [], []
    for ws in scene['workspaces']:
        repo = inside(root / 'Developer', ws['name'])
        repo.mkdir(parents=True)
        wid = 'ws-' + ws['name']
        if wid not in scene.get('plain_folders', []):
            git(repo, 'init', '-q', '-b', 'main')
            git(repo, 'commit', '-q', '--allow-empty', '-m', 'Baseline')
        workspaces.append(dict(ID=wid, Path=str(repo), CreatedAt=stamp(now, ws['ago'])))

        def add(spec, directory, harness='claude', parent=None):
            sid = spec['id']
            spec = spec | scene.get('session_overrides', {}).get(sid, {})
            harness = spec.get('harness', harness)
            record = dict(ID=sid, Harness=harness, CreatedAt=stamp(now, spec['ago']), Title=spec['label'])
            folder = scene.get('directories', {}).get(sid, {})
            if spec.get('worktree'):
                directory = inside(root / 'worktrees', sid)
                branch = folder.get('changes', {}).get('branch', 'ox/' + sid)
                git(repo, 'worktree', 'add', '-q', '-b', branch, directory)
                record['Worktree'] = str(directory)
            if spec.get('missing_directory'):
                directory = directory / 'removed'
            if parent:
                record['Child'] = dict(parent_id=parent, name=spec.get('name', sid.lower()), title=record.pop('Title'))
            files(directory, folder)
            settings = default_settings(harness) | spec
            record.update(Directory=str(directory), Model=settings['model'], Effort=settings['effort'],
                          PermissionMode=settings['permission_mode'])
            state = spec['state']
            steps = scene.get('histories', {}).get(sid)
            if steps is None:
                steps = example_steps(spec['label'] + '.', "On it. I'll report back once I have something concrete.",
                                      running=state in ('running', 'requires_action'))
            if spec.get('unread') and not any(u['type'] in ('done', 'exited') for u in steps):
                steps = example_steps('Check the current status.', 'Ready.') + steps
            history = compile_history(steps, spec.get('history_ago', spec['ago']), now)
            row = dict(Record=record, Workspace=wid, History=history, Archived=spec.get('archived', False),
                       Pinned=spec.get('pinned', False), Paused=spec.get('paused', False), Unread=bool(spec.get('unread')))
            if state != 'parked' and not row['Archived'] and history:
                last_prompt = max(i for i, u in enumerate(history) if u['type'] == 'prompt')
                start = max((i + 1 for i, u in enumerate(history[:last_prompt]) if u['type'] in ('result', 'parked')), default=0)
                row['History'], row['Turn'] = history[:start], history[start:]
                row.update(Background=state == 'background', Pending=spec.get('pending'), Queued=spec.get('queued', []),
                           FollowUps=spec.get('follow_ups', []),
                           Processes=stamp(now, 0) if spec.get('example_processes') else None)
                if state == 'requires_action':
                    row['Approval'] = scene.get('approvals', {}).get(sid, dict(tool='Read', input={'file_path': 'README.md'}))
            sessions.append(row)
            for child in spec.get('children', []):
                add(child, directory, harness, sid)
        for spec in ws.get('sessions', []):
            add(spec, repo)

    catalog = scene['catalog']
    remote = urlparse(scene.get('remote_pairing', {}).get('code', ''))
    (root / 'scene.json').write_text(json.dumps(dict(Workspaces=workspaces, Sessions=sessions,
        Catalog={k: catalog[k] for k in ('defaults', 'harnesses')}, Skills=[h for h, spec in catalog['harnesses'].items() if spec.get('skills')],
        Host=remote.hostname, Port=remote.port, Key=scene.get('openrouter_key', False), KeyError=scene.get('openrouter_error', ''))))
    return attachments


def build_helper(directory):
    binary = directory / 'scene-server'
    run('go', 'test', '-c', '-o', binary, './internal/server', cwd=ROOT)
    return binary


@contextlib.contextmanager
def serve_scene(binary, scene, root, now, claude=None):
    """Seeds scene into the empty directory root, with ages counting back from now, and
    serves it. Yields the socket and the scene's attachment paths."""
    # Git registers physical paths; Ox compares them with its stored worktree paths.
    root = Path(root).resolve()
    env = dict(PATH=os.environ['PATH'], HOME=str(root), TMPDIR=str(root), GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL=os.devnull)
    attachments = seed(scene, root, env, now)
    args = [binary, '-test.run=^TestScene$', '-test.timeout=0', '-scene', root]
    if claude:
        args.extend(['-scene-claude', claude])
    with subprocess.Popen(args, cwd=root, env=env,
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, start_new_session=True) as proc:
        try:
            ready, _, _ = select.select([proc.stdout], [], [], 20)
            line = proc.stdout.readline().strip() if ready else ''
            if line != str(root / 'oxd.sock'):
                raise RuntimeError(f'scene startup failed: {line or "no socket reported"}')
            yield line, attachments
        finally:
            proc.stdin.close()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                stop(proc)
                raise RuntimeError('scene server did not stop')
            if proc.returncode:
                raise RuntimeError(f'scene server exited {proc.returncode}: {proc.stdout.read().strip()}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    serve = parser.add_subparsers(required=True).add_parser('serve')
    serve.add_argument('scene', help='scene name or JSON path')
    serve.add_argument('--server', type=Path, help='prebuilt scene server')
    serve.add_argument('--relay', type=Path, help='prebuilt relay')
    serve.add_argument('--claude', type=Path, help='local executable for scripted Claude sessions')
    args = parser.parse_args()
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
    try:
        scene = load_scene(discover_scenes([args.scene])[0])
        with tempfile.TemporaryDirectory(prefix='ox-serve.', dir='/tmp') as tmp:
            relay = args.relay or Path(tmp) / 'ox'
            if not args.relay:
                run('make', 'build-web', cwd=ROOT, stdout=sys.stderr)
                run('go', 'build', '-o', relay, './cmd/ox', cwd=ROOT)
            root = Path(tmp) / 'scene'
            root.mkdir()
            with serve_scene(args.server or build_helper(Path(tmp)), scene, root, datetime.now(timezone.utc),
                             args.claude) as (path, _):
                print(f'oxd: {path}')
                print('relay:', shlex.join([str(relay), '-socket', path, '-config', str(Path(path).parent / 'config.json'),
                                            '-web-address', '127.0.0.1:0']))
                if scene.get('select'):
                    print(f"page: #{scene['select']}")
                sys.stdout.flush()
                sys.stdin.read()
    except KeyboardInterrupt:
        sys.exit(130)
