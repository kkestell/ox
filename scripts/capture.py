#!/usr/bin/env python3
"""Capture the screenshot scenes through Ox in a headless browser, light and dark."""

import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
import contextlib
from datetime import datetime, timezone
import fcntl
import json
import os
from pathlib import Path
import select
import shutil
import signal
import subprocess
import sys
import tempfile

from scene import ROOT, SCHEMES, build_helper, discover_scenes, load_scene, platforms_of, run, serve_scene, stop

WEB = ROOT / 'cmd/ox/web'
OUT = ROOT / '.state/screenshots'
DOCS_IMAGES = ROOT / 'docs/images'
PLATFORMS = ('desktop', 'phone')
# Every capture shows the same times: scenes count their ages back from NOW,
# and the page's clock stands at it.
NOW = datetime(2026, 6, 3, 16, 0, tzinfo=timezone.utc)
# Scenes show their directories, so every capture seeds each scene at the same
# path, one per platform and scheme, and captures on a machine take turns with
# the lock.
ROOTS = Path('/tmp/ox-capture')
LOCK = Path('/tmp/ox-capture.lock')
# Each worker drives a browser, two scene servers, and two relays.
WORKERS = os.cpu_count()


@contextlib.contextmanager
def turn():
    with LOCK.open('w') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            print('capture: waiting for another capture to finish', file=sys.stderr, flush=True)
            fcntl.flock(lock, fcntl.LOCK_EX)
        yield


@contextlib.contextmanager
def empty_directory(path):
    shutil.rmtree(path, ignore_errors=True)
    path.mkdir(parents=True)
    try:
        yield path
    finally:
        shutil.rmtree(path, ignore_errors=True)


@contextlib.contextmanager
def relay(ox, socket_path):
    config = Path(socket_path).parent / 'config.json'
    proc = subprocess.Popen([ox, '-socket', socket_path, '-web-address', '127.0.0.1:0', '-config', config],
                            stdout=subprocess.PIPE, text=True, start_new_session=True)
    try:
        ready, _, _ = select.select([proc.stdout], [], [], 15)
        url = proc.stdout.readline().strip() if ready else ''
        if not url.startswith('http://'):
            raise RuntimeError(f'ox did not report its address (status {proc.poll()})')
        yield url + '/'
    finally:
        stop(proc)


def capture_web(ox, helper, name, scene, platform, out):
    mobile = platform == 'phone'
    width, height = (402, 778) if mobile else scene.get('window', [1440, 900])
    storage = {}
    if scene.get('drafts'):
        storage['ox.drafts'] = json.dumps([
            dict(id=d['id'], text=d['text'], images=[], form=dict(
                workspace_id=f"ws-{d['workspace']}", worktree=d.get('worktree', True),
                **{k: d.get(k, v) for k, v in scene['catalog']['defaults'].items()}))
            for d in scene['drafts']
        ])
    jobs = []
    with contextlib.ExitStack() as stack:
        for scheme in SCHEMES:
            root = stack.enter_context(empty_directory(ROOTS / name / f'{platform}-{scheme}'))
            socket, files = stack.enter_context(serve_scene(helper, scene, root, NOW))
            url = stack.enter_context(relay(ox, socket))
            if scene.get('select'):
                url += '#' + scene['select']
            jobs.append(dict(scheme=scheme, url=url, out=str(out / f'{platform}-{scheme}.png'), files=files))
        job = dict(web=str(WEB), browser='webkit' if mobile else 'chromium', viewport=dict(width=width, height=height),
                   mobile=mobile, scale=3 if mobile else 2, storage=storage, jobs=jobs, now=int(NOW.timestamp() * 1000),
                   actions=scene.get(f'{platform}_actions', []), capture=scene.get(f'{platform}_capture'))
        result = subprocess.run(['node', ROOT / 'scripts/webshot.mjs', json.dumps(job)], text=True, stderr=subprocess.PIPE)
        if result.returncode == 2:
            raise SystemExit(f'capture: the page made no RPC requests: {result.stderr.strip()}')
        if result.returncode:
            raise RuntimeError(result.stderr.strip())


def capture_platform(ox, helper, name, scene, platform):
    """Captures scene on platform, light and dark, and returns the images' paths."""
    out = OUT / name
    out.mkdir(parents=True, exist_ok=True)
    for stale in out.glob(f'{platform}-*.png'):
        stale.unlink()
    capture_web(ox, helper, name, scene, platform, out)
    paths = []
    for scheme in SCHEMES:
        path = out / f'{platform}-{scheme}.png'
        if scene.get('docs'):
            DOCS_IMAGES.mkdir(exist_ok=True)
            path = Path(shutil.copy(path, DOCS_IMAGES / f'{name}-{platform}-{scheme}.png'))
        paths.append(path)
    return paths


def capture(args):
    loaded = [(p.stem, load_scene(p)) for p in discover_scenes(args.scenes)]
    want = [args.platform] if args.platform else PLATFORMS
    run('make', 'build-web', cwd=ROOT)
    run('npx', 'playwright', 'install', '--only-shell', 'chromium', 'webkit', cwd=WEB, stdout=subprocess.DEVNULL)
    problems = []
    with tempfile.TemporaryDirectory(prefix='ox-capture.', dir='/tmp') as tmp:
        ox = Path(tmp) / 'ox'
        run('go', 'build', '-o', ox, './cmd/ox', cwd=ROOT)
        helper = build_helper(Path(tmp))
        with turn(), ThreadPoolExecutor(WORKERS) as pool:
            jobs = {pool.submit(capture_platform, ox, helper, name, scene, platform): f'{name} {platform}'
                    for name, scene in loaded for platform in want if platform in platforms_of(scene)}
            try:
                for job in as_completed(jobs):
                    try:
                        for path in job.result():
                            print(path, flush=True)
                    except (RuntimeError, subprocess.CalledProcessError) as e:
                        problems.append(f'{jobs[job]}: {e}')
            except BaseException:
                pool.shutdown(cancel_futures=True)
                raise
    for problem in problems:
        print(problem, file=sys.stderr)
    if problems:
        sys.exit(1)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('scenes', nargs='*', help='scene names (default: all in docs/screenshots/)')
    parser.add_argument('--platform', choices=PLATFORMS, help='capture only one platform')
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
    try:
        capture(parser.parse_args())
    except KeyboardInterrupt:
        sys.exit(130)
