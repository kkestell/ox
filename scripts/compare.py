#!/usr/bin/env python3
"""Compare the web client with Ox.app, scene by scene.

The scenes are scripts/screenshots.py's, in docs/screenshots/*.json, and the
references are Ox.app's captures of them, which `scripts/screenshots.py
references` keeps in a cache every checkout shares. This captures the web
client in headless Playwright, served by the `ox` relay from the same stand-in
oxd, and writes images that set each reference beside its web capture.

    scripts/compare.py                          # every scene, desktop and phone
    scripts/compare.py --platform phone hero    # selected scenes, phone only
"""

import argparse
import contextlib
import json
from pathlib import Path
import select
import signal
import subprocess
import sys
import tempfile

from screenshots import (Fixture, ROOT, SCHEMES, discover_scenes, load_scene, platforms_of, reference_dir,
                         reference_root, run, serve_fixture, stop)

WEB = ROOT / "cmd" / "ox" / "web"
WEBSHOT = Path(__file__).resolve().parent / "webshot.mjs"
OUT = ROOT / ".state" / "compare"
FONT = "/System/Library/Fonts/Helvetica.ttc"
PAIRS = {"desktop": "mac", "phone": "ios"}
PHONE_SIZE = (402, 874)
PHONE_INSETS = (62, 34)
PHONE_SCALE = 3


class SceneFailed(Exception):
    pass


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
        select_id = scene.get("select")
        job = dict(browser="chromium", viewport=dict(width=width, height=height), scale=2, mobile=False)
    else:
        width, height = PHONE_SIZE
        select_id = scene.get("ios_select", scene.get("select"))
        job = dict(browser="webkit", viewport=dict(width=width, height=height - sum(PHONE_INSETS)),
                   scale=PHONE_SCALE, mobile=True)
    storage = {}
    if scene.get("drafts"):
        storage["ox.drafts"] = json.dumps([
            dict(id=d["id"], text=d["text"], images=[], form=dict(
                workspace_id=f"ws-{d['workspace']}", worktree=d.get("worktree", True),
                **{k: d.get(k, v) for k, v in scene["catalog"]["defaults"].items()}))
            for d in scene["drafts"]
        ])
    return dict(job, web=str(WEB), url=url + (f"#{select_id}" if select_id else ""), storage=storage, files=files,
                actions=scene.get(f"{platform}_actions", []), capture=scene.get(f"{platform}_capture"),
                out={scheme: str(out(scheme)) for scheme in SCHEMES})


def capture_web(state, ox, scene, platform, out):
    fixture = Fixture(scene)
    need = ["workspace/list", "harness/list"]
    if scene.get("ios_select" if platform == "phone" else "select", scene.get("select")):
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
                        tracker.wait_for(need)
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


def magick(*args):
    subprocess.run(["magick", "-limit", "thread", "2", *map(str, args)], check=True)


def size(path):
    out = subprocess.run(["magick", "identify", "-format", "%w %h", path], check=True, capture_output=True, text=True)
    return tuple(map(int, out.stdout.split()))


def label(path, text, out):
    magick(path, "-background", "#3a3a3c", "-fill", "white", "-font", FONT, "-pointsize", 26,
           "-gravity", "center", f"label: {text} ", "+swap", "-append", "+repage", "-depth", 8, out)


def normalize(native_png, web_png, platform, scheme, state):
    density = 2 if platform == "desktop" else PHONE_SCALE
    background = "white" if scheme == "light" else "black"
    native, web = state / "native.png", state / "web.png"
    magick(native_png, "-background", background, "-flatten", "-alpha", "off", "-strip", native)
    sizes = {"native": size(native), "web": size(web_png)}
    if platform == "phone":
        width, height = (n * PHONE_SCALE for n in PHONE_SIZE)
        magick("-size", f"{width}x{height}", "xc:#808080", web_png, "-geometry",
               f"+0+{PHONE_INSETS[0] * PHONE_SCALE}", "-composite", "-alpha", "off", "-strip", web)
    else:
        magick(web_png, "-alpha", "off", "-strip", web)
    width = max(size(native)[0], size(web)[0])
    height = max(size(native)[1], size(web)[1])
    for p in (native, web):
        magick(p, "-background", "#808080", "-gravity", "NorthWest", "-extent", f"{width}x{height}", p)
    points = {k: f"{w // density}×{h // density} pt" for k, (w, h) in sizes.items()}
    return native, web, width, height, points


def pair(native, web, labels, out, stack):
    a, b = out.with_suffix(".a.png"), out.with_suffix(".b.png")
    label(native, labels[0], a)
    label(web, labels[1], b)
    magick(a, b, "-background", "#808080", "-append" if stack else "+append", "+repage", "-depth", 8, out)
    a.unlink()
    b.unlink()


def compose(native_png, web_png, platform, scheme, out_dir, state):
    native, web, width, height, points = normalize(native_png, web_png, platform, scheme, state)
    density = 2 if platform == "desktop" else PHONE_SCALE
    stem = f"{platform}-{scheme}"
    labels = (f"Ox.app {'Mac' if platform == 'desktop' else 'iPhone'}, {points['native']}",
              f"Web {platform}, {points['web']}")
    stack = platform == "desktop"
    written = []
    one_x = f"{100 / density:.4f}%"
    small_native, small_web = state / "n1.png", state / "w1.png"
    magick(native, "-resize", one_x, small_native)
    magick(web, "-resize", one_x, small_web)
    overview = out_dir / f"{stem}.png"
    pair(small_native, small_web, labels, overview, stack)
    written.append(overview)
    negate = ["-negate"] if scheme == "dark" else []
    overlay = out_dir / f"{stem}-overlay.png"
    magick("(", small_native, "-colorspace", "gray", *negate, ")",
           "(", small_web, "-colorspace", "gray", *negate, ")",
           "(", small_web, "-colorspace", "gray", *negate, ")",
           "-set", "colorspace", "sRGB", "-combine", overlay)
    label(overlay, "Overlay: cyan Ox.app only, red web only", overlay)
    written.append(overlay)
    tile_native, tile_web = native, web
    if density != 2:
        tile_native, tile_web = state / "n2.png", state / "w2.png"
        magick(native, "-resize", f"{200 / density:.4f}%", tile_native)
        magick(web, "-resize", f"{200 / density:.4f}%", tile_web)
        width, height = width * 2 // density, height * 2 // density
    columns, rows = (2, 2) if platform == "desktop" else (1, 3)
    tile_w, tile_h = -(-width // columns), -(-height // rows)
    for n, (row, column) in enumerate(((r, c) for r in range(rows) for c in range(columns)), start=1):
        crop = f"{tile_w}x{tile_h}+{column * tile_w}+{row * tile_h}"
        a, b = state / "ta.png", state / "tb.png"
        magick(tile_native, "-crop", crop, "+repage", a)
        magick(tile_web, "-crop", crop, "+repage", b)
        tile = out_dir / f"{stem}-{n}.png"
        pair(a, b, labels, tile, stack)
        written.append(tile)
    return written, points


def compare(args):
    if not (WEB / "package.json").exists():
        raise SystemExit(f"this checkout has no web client in {WEB.relative_to(ROOT)}")
    root = reference_root()
    loaded = [(p.stem, load_scene(p)) for p in discover_scenes(args.scenes)]
    want = [args.platform] if args.platform else list(PAIRS)
    run("make", "build-web", cwd=ROOT)
    run("npx", "playwright", "install", "--only-shell", "chromium", "webkit", cwd=WEB, stdout=subprocess.DEVNULL)
    problems = []
    with tempfile.TemporaryDirectory(prefix="ox-compare.", dir="/tmp") as tmp:
        state = Path(tmp)
        ox = state / "ox"
        run("go", "build", "-o", str(ox), "./cmd/ox", cwd=ROOT)
        for name, scene in loaded:
            for platform in want:
                native = PAIRS[platform]
                if native not in platforms_of(scene):
                    continue
                refs = reference_dir(root, name, scene, native)
                out_dir = OUT / name
                out_dir.mkdir(parents=True, exist_ok=True)
                for stale in out_dir.glob(f"{platform}-*.png"):
                    stale.unlink()
                if not all((refs / f"{scheme}.png").is_file() for scheme in SCHEMES):
                    problems.append(f"{name} {platform}: no complete {native} reference for this version of the scene in "
                                    f"{root}; run make compare-references ONLY={name}")
                    continue
                web_out = lambda scheme: out_dir / f"{platform}-{scheme}.web.png"
                try:
                    capture_web(state, ox, scene, platform, web_out)
                except SceneFailed as e:
                    problems.append(f"{name} {platform}: {e}")
                    continue
                print(f"== {name} {platform}", flush=True)
                for scheme in SCHEMES:
                    written, points = compose(refs / f"{scheme}.png", web_out(scheme), platform, scheme, out_dir,
                                              state)
                    for path in written:
                        print(path, flush=True)
                    expected = size(refs / f"{scheme}.png")
                    if platform == "phone" and not scene.get("phone_capture"):
                        expected = (expected[0], expected[1] - sum(PHONE_INSETS) * PHONE_SCALE)
                    if size(web_out(scheme)) != expected:
                        problems.append(f"{name} {platform} {scheme}: the web capture is {points['web']}, "
                                        f"Ox.app's {points['native']} (expected web pixels: {expected})")
    for problem in problems:
        print(problem, file=sys.stderr)
    if problems:
        sys.exit(1)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("scenes", nargs="*", help="scene names (default: all in docs/screenshots/)")
    parser.add_argument("--platform", choices=list(PAIRS), help="compare only one platform")
    args = parser.parse_args()
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
    try:
        compare(args)
    except KeyboardInterrupt:
        sys.exit(130)


if __name__ == "__main__":
    main()
