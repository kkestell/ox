#!/usr/bin/env python3
"""Compare the web client with Ox.app, scene by scene.

The scenes are scripts/screenshots.py's, in docs/screenshots/*.json. Ox.app's
captures are references, taken once per Ox.app source into a cache every
checkout shares. A comparison captures the web client in headless Playwright,
served by the `ox` relay from the same stand-in oxd, and writes images that
set each reference beside its web capture.

    scripts/compare.py references                      # every scene, Mac and iPhone
    scripts/compare.py references --platform ios hero  # selected scenes, iPhone only
    scripts/compare.py web                             # every scene, desktop and phone
    scripts/compare.py web --platform phone hero       # selected scenes, phone only

Platforms pair as mac with desktop (Chromium at the Mac window's size, scale 2)
and ios with phone (WebKit at the iPhone Simulator's safe area, scale 3).
"""

import argparse
import contextlib
import hashlib
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time

import screenshots
from screenshots import Fixture, ROOT, load_scene, discover_scenes, run, serve_fixture

WEB = ROOT / "cmd" / "ox" / "web"
WEBSHOT = Path(__file__).resolve().parent / "webshot.mjs"
OUT = ROOT / ".state" / "compare"
FONT = "/System/Library/Fonts/Helvetica.ttc"
SCHEMES = ("light", "dark")

# PAIRS maps each web platform to the Ox.app platform it is compared with.
PAIRS = {"desktop": "mac", "phone": "ios"}

# The iPhone Simulator device scripts/iphone.py creates, an iPhone 17: its
# screen in points, its safe area's insets, and its scale. Mobile Safari shows
# a page inside the safe area, so the phone viewport is the safe area.
PHONE_SIZE = (402, 874)
PHONE_INSETS = (62, 34)
PHONE_SCALE = 3


def cache_root():
    base = Path(os.environ.get("XDG_CACHE_HOME") or Path.home() / ".cache")
    return base / "ox" / "compare"


def apple_tree():
    """Returns the Git tree of apple/ at HEAD, which names the Ox.app the references show."""
    return subprocess.run(["git", "rev-parse", "--short=12", "HEAD:apple"], cwd=ROOT, check=True,
                          capture_output=True, text=True).stdout.strip()


def scene_digest(scene):
    """Returns a digest of what a reference shows of scene: every field but the web's."""
    native = {k: v for k, v in scene.items() if not k.startswith("web_")}
    return hashlib.sha256(json.dumps(native, sort_keys=True).encode()).hexdigest()


def reference(cache, name, platform, scheme):
    return cache / name / f"{platform}-{scheme}.png"


def platforms_of(scene):
    return scene.get("platforms", ["mac"])


# References


def cmd_references(args):
    dirty = subprocess.run(["git", "status", "--porcelain", "--", "apple"], cwd=ROOT, check=True,
                           capture_output=True, text=True).stdout
    if dirty:
        raise SystemExit("apple/ has uncommitted changes; references name Ox.app by its committed source")
    cache = cache_root() / apple_tree()
    loaded = [(p.stem, load_scene(p)) for p in discover_scenes(args.scenes)]
    want = [args.platform] if args.platform else ["mac", "ios"]
    need_mac = "mac" in want and any("mac" in platforms_of(s) for _, s in loaded)
    need_ios = "ios" in want and any("ios" in platforms_of(s) for _, s in loaded)
    if not args.no_build:
        if need_mac:
            run("make", "build-mac", cwd=ROOT)
        if need_ios:
            run("make", "build-ios", cwd=ROOT)

    def stamp(name, scene, platform):
        (cache / name / f"{platform}.scene").write_text(scene_digest(scene))

    with tempfile.TemporaryDirectory(prefix="ox-refs.", dir="/tmp") as tmp:
        state = Path(tmp)
        if need_ios:
            with screenshots.prepared_simulator(args.simulator) as sim:
                for name, scene in loaded:
                    if "ios" in platforms_of(scene):
                        screenshots.capture_ios(state, sim, scene, Fixture(scene), args.settle + 1.0,
                                                lambda scheme: reference(cache, name, "ios", scheme))
                        stamp(name, scene, "ios")
        if need_mac:
            ax_bin = screenshots.compile_ax(state)
            app_bundle = screenshots.prepare_mac_app(state)
            for name, scene in loaded:
                if "mac" in platforms_of(scene):
                    screenshots.capture_mac(state, ax_bin, app_bundle, scene, Fixture(scene), args.settle,
                                            lambda scheme: reference(cache, name, "mac", scheme), shadow=False)
                    stamp(name, scene, "mac")
    print(f"references: {cache}")


# Web captures


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@contextlib.contextmanager
def relay(ox, socket_path):
    """Runs the ox relay on the stand-in oxd at socket_path, with the default configuration, and yields its URL."""
    port = free_port()
    config = Path(socket_path).parent / "config.json"
    proc = subprocess.Popen([str(ox), "-socket", socket_path, "-web-address", f"127.0.0.1:{port}",
                             "-config", str(config)], stdout=subprocess.DEVNULL)
    try:
        deadline = time.monotonic() + 15
        while True:
            if proc.poll() is not None:
                raise RuntimeError(f"ox exited with status {proc.returncode}")
            with contextlib.suppress(OSError), socket.create_connection(("127.0.0.1", port), timeout=1):
                break
            if time.monotonic() > deadline:
                raise RuntimeError("ox did not listen")
            time.sleep(0.1)
        yield f"http://127.0.0.1:{port}/"
    finally:
        proc.terminate()
        proc.wait()


def web_job(scene, platform, url, files):
    if platform == "desktop":
        width, height = scene.get("window", [1440, 900])
        select = scene.get("select")
        job = dict(browser="chromium", viewport=dict(width=width, height=height), scale=2, mobile=False,
                   actions=scene.get("web_actions", []))
    else:
        width, height = PHONE_SIZE
        select = scene.get("ios_select", scene.get("select"))
        job = dict(browser="webkit", viewport=dict(width=width, height=height - sum(PHONE_INSETS)),
                   scale=PHONE_SCALE, mobile=True, actions=[])
    storage = {}
    if scene.get("drafts"):
        storage["ox.drafts"] = json.dumps([
            dict(workspace_id=f"ws-{d['workspace']}", text=d["text"], worktree=d.get("worktree", True))
            for d in scene["drafts"]
        ])
    return dict(job, web=str(WEB), url=url + (f"#{select}" if select else ""), settle=2,
                storage=storage, files=files)


def capture_web(state, ox, scene, platforms, out_dir):
    """Captures the scene's web platforms and returns {platform: {scheme: path}}."""
    fixture = Fixture(scene)
    server, socket_path, _ = serve_fixture(state, fixture)
    files = {}
    for image, data in fixture.images.items():
        path = Path(socket_path).parent / f"{image}.png"
        path.write_bytes(data)
        files[image] = str(path)
    shots = {}
    try:
        with relay(ox, socket_path) as url:
            for platform in platforms:
                out = {scheme: str(out_dir / f"{platform}-{scheme}.web.png") for scheme in SCHEMES}
                job = dict(web_job(scene, platform, url, files), out=out)
                subprocess.run(["node", str(WEBSHOT)], input=json.dumps(job), text=True, check=True)
                shots[platform] = {scheme: Path(p) for scheme, p in out.items()}
    finally:
        server.shutdown()
    return shots


# Comparison images


def magick(*args):
    subprocess.run(["magick", *map(str, args)], check=True)


def label(path, text, out):
    """Writes path with a caption bar holding text above it."""
    magick(path, "-background", "#3a3a3c", "-fill", "white", "-font", FONT, "-pointsize", 26,
           "-gravity", "center", f"label: {text} ", "+swap", "-append", "+repage", "-depth", 8, out)


def normalize(native_png, web_png, platform, scheme, state):
    """Returns the reference and the web capture flattened onto canvases of one size, in pixels."""
    background = "white" if scheme == "light" else "black"
    native = state / "native.png"
    web = state / "web.png"
    magick(native_png, "-background", background, "-flatten", "-alpha", "off", "-strip", native)
    if platform == "phone":
        width, height = (n * PHONE_SCALE for n in PHONE_SIZE)
        magick("-size", f"{width}x{height}", "xc:#808080", web_png, "-geometry",
               f"+0+{PHONE_INSETS[0] * PHONE_SCALE}", "-composite", "-alpha", "off", "-strip", web)
    else:
        magick(web_png, "-alpha", "off", "-strip", web)
    sizes = [tuple(map(int, subprocess.run(["magick", "identify", "-format", "%w %h", p], check=True,
                                           capture_output=True, text=True).stdout.split())) for p in (native, web)]
    width, height = max(s[0] for s in sizes), max(s[1] for s in sizes)
    for p in (native, web):
        magick(p, "-background", "#808080", "-gravity", "NorthWest", "-extent", f"{width}x{height}", p)
    return native, web, width, height


def pair(native, web, platform, out, stack):
    native_label = "Ox.app " + ("Mac" if platform == "desktop" else "iPhone")
    a, b = out.with_suffix(".a.png"), out.with_suffix(".b.png")
    label(native, native_label, a)
    label(web, "Web " + platform, b)
    magick(a, b, "-background", "#808080", "-append" if stack else "+append", "+repage", "-depth", 8, out)
    a.unlink()
    b.unlink()


def compose(native_png, web_png, platform, scheme, out_dir, state):
    """Writes the overview, overlay, and zoomed tiles of one pair and returns their paths."""
    native, web, width, height = normalize(native_png, web_png, platform, scheme, state)
    density = 2 if platform == "desktop" else PHONE_SCALE
    stem = out_dir / f"{platform}-{scheme}"
    written = []

    # The overview and overlay are at 1x, in points.
    one_x = f"{100 / density:.4f}%"
    small_native, small_web = state / "n1.png", state / "w1.png"
    magick(native, "-resize", one_x, small_native)
    magick(web, "-resize", one_x, small_web)
    overview = stem.with_name(stem.name + ".png")
    pair(small_native, small_web, platform, overview, stack=platform == "desktop")
    written.append(overview)

    # The overlay draws the reference's ink in cyan and the web's in red;
    # where they coincide it is dark.
    negate = ["-negate"] if scheme == "dark" else []
    overlay = stem.with_name(stem.name + "-overlay.png")
    magick("(", small_native, "-colorspace", "gray", *negate, ")",
           "(", small_web, "-colorspace", "gray", *negate, ")",
           "(", small_web, "-colorspace", "gray", *negate, ")",
           "-set", "colorspace", "sRGB", "-combine", overlay)
    label(overlay, "Overlay: cyan Ox.app only, red web only", overlay)
    written.append(overlay)

    # Tiles are at 2x: desktop quadrants stacked, phone thirds side by side.
    tile_native, tile_web = native, web
    if density != 2:
        tile_native, tile_web = state / "n2.png", state / "w2.png"
        magick(native, "-resize", f"{200 / density:.4f}%", tile_native)
        magick(web, "-resize", f"{200 / density:.4f}%", tile_web)
        width, height = width * 2 // density, height * 2 // density
    columns, rows = (2, 2) if platform == "desktop" else (1, 3)
    tile_w, tile_h = -(-width // columns), -(-height // rows)
    n = 0
    for row in range(rows):
        for column in range(columns):
            n += 1
            crop = f"{tile_w}x{tile_h}+{column * tile_w}+{row * tile_h}"
            a, b = state / "ta.png", state / "tb.png"
            magick(tile_native, "-crop", crop, "+repage", a)
            magick(tile_web, "-crop", crop, "+repage", b)
            tile = stem.with_name(f"{stem.name}-{n}.png")
            pair(a, b, platform, tile, stack=platform == "desktop")
            written.append(tile)
    return written


def ensure_web():
    if not (WEB / "package.json").exists():
        raise SystemExit(f"this checkout has no web client in {WEB.relative_to(ROOT)}")
    run("make", "build-web", cwd=ROOT)
    run("npx", "playwright", "install", "--only-shell", "chromium", "webkit", cwd=WEB)


def cmd_web(args):
    cache = cache_root() / apple_tree()
    loaded = [(p.stem, load_scene(p)) for p in discover_scenes(args.scenes)]
    want = [args.platform] if args.platform else list(PAIRS)
    if not args.no_build:
        ensure_web()
    problems = []
    with tempfile.TemporaryDirectory(prefix="ox-compare.", dir="/tmp") as tmp:
        state = Path(tmp)
        ox = state / "ox"
        run("go", "build", "-o", str(ox), "./cmd/ox", cwd=ROOT)
        for name, scene in loaded:
            platforms = []
            for platform in want:
                native = PAIRS[platform]
                if native not in platforms_of(scene):
                    continue
                stamp = cache / name / f"{native}.scene"
                if not stamp.exists():
                    problems.append(f"{name}: no {native} reference in {cache}; run make compare-references")
                elif stamp.read_text() != scene_digest(scene):
                    problems.append(f"{name}: the {native} reference shows another version of the scene; "
                                    f"run make compare-references ONLY={name}")
                else:
                    platforms.append(platform)
            if not platforms:
                continue
            out_dir = OUT / name
            out_dir.mkdir(parents=True, exist_ok=True)
            shots = capture_web(state, ox, scene, platforms, out_dir)
            print(f"== {name}")
            for platform, by_scheme in shots.items():
                for scheme, web_png in by_scheme.items():
                    native_png = reference(cache, name, PAIRS[platform], scheme)
                    for path in compose(native_png, web_png, platform, scheme, out_dir, state):
                        print(path)
    for problem in problems:
        print(problem, file=sys.stderr)
    if problems:
        sys.exit(1)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)

    refs = sub.add_parser("references", help="capture Ox.app's references into the cache")
    refs.add_argument("scenes", nargs="*", help="scene names (default: all in docs/screenshots/)")
    refs.add_argument("--platform", choices=["mac", "ios"], help="capture only one platform")
    refs.add_argument("--simulator", help="reuse an existing iPhone Simulator UDID")
    refs.add_argument("--no-build", action="store_true", help="use existing Mac and iOS builds")
    refs.add_argument("--settle", type=float, default=2.5, help="seconds to wait after launch")

    web = sub.add_parser("web", help="capture the web client and compare it with the references")
    web.add_argument("scenes", nargs="*", help="scene names (default: all in docs/screenshots/)")
    web.add_argument("--platform", choices=list(PAIRS), help="compare only one platform")
    web.add_argument("--no-build", action="store_true", help="use the existing web build and browsers")

    args = parser.parse_args()
    if args.command == "references":
        cmd_references(args)
    else:
        cmd_web(args)


if __name__ == "__main__":
    main()
