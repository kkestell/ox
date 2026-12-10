#!/usr/bin/env python3
"""Capture the web client in every scene, light and dark.

The scenes are scripts/screenshots.py's, in docs/screenshots/*.json. This
captures the web client in headless Playwright, served by the `ox` relay from
the stand-in oxd, and writes .state/screenshots/<scene>/<platform>-<scheme>.png.
A scene with "docs" set illustrates the documentation: its captures are framed
and copied to docs/images/<scene>-<platform>-<scheme>.png.

    scripts/capture.py                          # every scene, desktop and phone
    scripts/capture.py --platform phone hero    # selected scenes, phone only
"""

import argparse
import contextlib
import json
from pathlib import Path
import shutil
import select
import signal
import subprocess
import sys
import tempfile

from screenshots import (Fixture, ROOT, SCHEMES, discover_scenes, load_scene, platforms_of, run, serve_fixture,
                         stop)

WEB = ROOT / "cmd" / "ox" / "web"
WEBSHOT = Path(__file__).resolve().parent / "webshot.mjs"
OUT = ROOT / ".state" / "screenshots"
DOCS_IMAGES = ROOT / "docs" / "images"
PLATFORMS = ("desktop", "phone")
PHONE_VIEWPORT = dict(width=402, height=778)
SCALES = dict(desktop=2, phone=3)


class SceneFailed(Exception):
    pass


class NoClient(Exception):
    """The page made no request to oxd, so no scene can be captured."""


@contextlib.contextmanager
def relay(ox, socket_path):
    config = Path(socket_path).parent / "config.json"
    proc = subprocess.Popen([str(ox), "-socket", socket_path, "-web-address", "127.0.0.1:0", "-config", str(config)],
                            stdout=subprocess.PIPE, text=True, start_new_session=True)
    try:
        ready, _, _ = select.select([proc.stdout], [], [], 15)
        url = proc.stdout.readline().strip() if ready else ""
        if not url.startswith("http://"):
            raise SceneFailed(f"ox did not report its address (status {proc.poll()})")
        yield url + "/"
    finally:
        stop(proc)


def web_job(scene, platform, url, files, out):
    if platform == "desktop":
        width, height = scene.get("window", [1440, 900])
        job = dict(browser="chromium", viewport=dict(width=width, height=height), mobile=False)
    else:
        job = dict(browser="webkit", viewport=PHONE_VIEWPORT, mobile=True)
    storage = {}
    if scene.get("drafts"):
        storage["ox.drafts"] = json.dumps([
            dict(id=d["id"], text=d["text"], images=[], form=dict(
                workspace_id=f"ws-{d['workspace']}", worktree=d.get("worktree", True),
                **{k: d.get(k, v) for k, v in scene["catalog"]["defaults"].items()}))
            for d in scene["drafts"]
        ])
    select_id = scene.get("select")
    return dict(job, scale=SCALES[platform], web=str(WEB), url=url + (f"#{select_id}" if select_id else ""),
                storage=storage, files=files, actions=scene.get(f"{platform}_actions", []),
                frame=bool(scene.get("docs")), capture=scene.get(f"{platform}_capture"), out={scheme: str(out(scheme)) for scheme in SCHEMES})


def capture_web(state, ox, scene, platform, out):
    fixture = Fixture(scene)
    need = ["workspace/list", "harness/list"]
    if scene.get("select"):
        need.append("session/get")
    with contextlib.ExitStack() as stack:
        socket_path, tracker = stack.enter_context(serve_fixture(state, fixture))
        files = {}
        for image, data in fixture.images.items():
            files[image] = str(Path(socket_path).parent / f"{image}.png")
            Path(files[image]).write_bytes(data)
        url = stack.enter_context(relay(ox, socket_path))
        job = web_job(scene, platform, url, files, out)
        node = subprocess.Popen(["node", str(WEBSHOT), json.dumps(job)], stdin=subprocess.PIPE,
                                stdout=subprocess.PIPE, text=True, start_new_session=True)
        stack.callback(stop, node)
        for line in node.stdout:
            message = json.loads(line)
            try:
                match message["step"]:
                    case "begin":
                        fixture.reset()
                        tracker.reset()
                    case "loaded":
                        try:
                            tracker.wait_for(need)
                        except RuntimeError as e:
                            if not tracker.seen:
                                raise NoClient(f"the page at {url} made no request to oxd: cmd/ox/web builds no "
                                               "client that connects to oxd") from e
                            raise
                        tracker.wait_quiet()
                    case "settled":
                        tracker.wait_quiet()
                    case "failed":
                        raise SceneFailed(message["error"])
                    case _:
                        raise SceneFailed(f"unknown step {message['step']}")
            except RuntimeError as e:
                raise SceneFailed(str(e)) from e
            node.stdin.write("ok\n")
            node.stdin.flush()
        if node.wait() != 0:
            raise SceneFailed(f"webshot.mjs exited with status {node.returncode}")


def capture(args):
    loaded = [(p.stem, load_scene(p)) for p in discover_scenes(args.scenes)]
    want = [args.platform] if args.platform else list(PLATFORMS)
    run("make", "build-web", cwd=ROOT)
    run("npx", "playwright", "install", "--only-shell", "chromium", "webkit", cwd=WEB, stdout=subprocess.DEVNULL)
    problems = []
    with tempfile.TemporaryDirectory(prefix="ox-capture.", dir="/tmp") as tmp:
        state = Path(tmp)
        ox = state / "ox"
        run("go", "build", "-o", str(ox), "./cmd/ox", cwd=ROOT)
        for name, scene in loaded:
            for platform in want:
                if platform not in platforms_of(scene):
                    continue
                out_dir = OUT / name
                out_dir.mkdir(parents=True, exist_ok=True)
                for stale in out_dir.glob(f"{platform}-*.png"):
                    stale.unlink()
                out = lambda scheme: out_dir / f"{platform}-{scheme}.png"
                try:
                    capture_web(state, ox, scene, platform, out)
                except SceneFailed as e:
                    problems.append(f"{name} {platform}: {e}")
                    continue
                for scheme in SCHEMES:
                    path = out(scheme)
                    if scene.get("docs"):
                        DOCS_IMAGES.mkdir(exist_ok=True)
                        path = Path(shutil.copy(path, DOCS_IMAGES / f"{name}-{platform}-{scheme}.png"))
                    print(path, flush=True)
    for problem in problems:
        print(problem, file=sys.stderr)
    if problems:
        sys.exit(1)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("scenes", nargs="*", help="scene names (default: all in docs/screenshots/)")
    parser.add_argument("--platform", choices=PLATFORMS, help="capture only one platform")
    args = parser.parse_args()
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
    try:
        capture(args)
    except NoClient as e:
        sys.exit(f"capture: {e}")
    except KeyboardInterrupt:
        sys.exit(130)


if __name__ == "__main__":
    main()
