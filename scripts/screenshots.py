#!/usr/bin/env python3
"""Capture light and dark documentation screenshots of Ox.app on Mac and iPhone.

Each scene in docs/screenshots/<name>.json declares synthetic workspaces,
sessions, transcripts, approvals, files, Git changes, skills, and optional
macOS UI actions. A stand-in oxd serves the scene on a Unix socket for the Mac,
and cmd/pairfront serves it to the iPhone Simulator.

    scripts/screenshots.py capture                    # all scenes
    scripts/screenshots.py capture hero approval      # selected scenes
    scripts/screenshots.py capture --platform mac     # Mac only
    scripts/screenshots.py capture --no-build hero    # skip app builds
    scripts/screenshots.py serve hero                 # serve a scene interactively

scripts/compare.py captures the same scenes as cached references and compares
them with the web client.
"""

import argparse
import base64
import contextlib
import copy
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import shutil
import signal
import socketserver
import subprocess
import sys
import tempfile
import threading
import time
from urllib.parse import parse_qs, urlsplit

import iphone

ROOT = Path(__file__).resolve().parents[1]
SCENES_DIR = ROOT / "docs" / "screenshots"
OUT_DIR = ROOT / "docs" / "images"
MAC_APP = ROOT / "apple" / "build" / "Ox.app"
AX_SWIFT = Path(__file__).resolve().parent / "ax.swift"
SCREENSHOT_BUNDLE_ID = "com.kkestell.ox.screenshot"
HOME = "/Users/sam/Developer"


def stamp(now, minutes_ago):
    return (now - timedelta(minutes=minutes_ago)).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def stamp_future(now, minutes_ahead):
    return (now + timedelta(minutes=minutes_ahead)).isoformat(timespec="milliseconds").replace("+00:00", "Z")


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
            turn = None
        elif kind == "context":
            add("context", context=dict(tokens=step["tokens"], window=step["window"]))
        elif kind == "usage":
            windows = [
                dict(interval_seconds=w["interval_seconds"], used_percent=w["used_percent"],
                     resets_at=stamp_future(now, w["resets_in_minutes"]))
                for w in step["windows"]
            ]
            add("usage", usage=windows)
        else:
            raise ValueError(f"unknown history step type: {kind}")
    return entries


def short_history(prompt, reply, minutes_ago, now, running=False):
    steps = [{"type": "prompt", "text": prompt}, {"type": "text", "text": reply}]
    if not running:
        steps.append({"type": "done"})
    return compile_history(steps, minutes_ago, now)


# MERGED_KEYS are the scene fields a scene adds entries to instead of replacing.
MERGED_KEYS = ("files", "file_contents", "histories", "approvals", "images", "session_overrides")


def deep_merge(base, override):
    result = copy.deepcopy(base)
    for k, v in override.items():
        if isinstance(v, dict) and isinstance(result.get(k), dict) and k in MERGED_KEYS:
            result[k] = {**result[k], **copy.deepcopy(v)}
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


class Fixture:
    def __init__(self, scene):
        self.scene = scene
        self.now = datetime.now(timezone.utc)
        self.listing, self.sessions = self._build_workspaces(scene.get("workspaces", []))
        self.catalog = scene["catalog"]
        self.skills = scene.get("skills", [])
        self.files = scene.get("files", {})
        self.file_contents = scene.get("file_contents", {})
        self.changes = scene.get("changes")
        self.histories = scene.get("histories", {})
        self.approvals = scene.get("approvals", {})
        self.iphone_pairing = scene.get("iphone_pairing", {})
        self.openrouter_key = bool(scene.get("openrouter_key", False))
        self.images = {name: render_image(spec) for name, spec in scene.get("images", {}).items()}
        self.drafts = scene.get("drafts", [])

    def _build_workspaces(self, raw_workspaces):
        workspaces, sessions = [], {}
        overrides = self.scene.get("session_overrides", {})
        for ws in raw_workspaces:
            name = ws["name"]
            path = f"{HOME}/{name}"
            listed = []

            def add(spec, parent=None):
                spec = copy.deepcopy(spec)
                if spec["id"] in overrides:
                    spec.update(overrides[spec["id"]])
                entry = dict(
                    session_id=spec["id"],
                    label=spec["label"],
                    harness=spec.get("harness", "claude"),
                    created_at=stamp(self.now, spec["ago"]),
                    directory=path,
                    state=spec["state"],
                )
                if parent:
                    entry["child"] = dict(parent_id=parent, name=spec["id"].lower(), title=spec["label"])
                if spec.get("unread"):
                    entry["unread"] = spec["unread"]
                if spec.get("pinned"):
                    entry["pinned"] = True
                if spec.get("archived"):
                    entry["archived"] = True
                if spec.get("worktree"):
                    entry["worktree"] = True
                listed.append(entry)
                sessions[spec["id"]] = spec
                for child in spec.get("children", []):
                    child = copy.deepcopy(child)
                    child.setdefault("harness", spec.get("harness", "claude"))
                    add(child, spec["id"])

            for spec in ws.get("sessions", []):
                add(spec)
            listed.sort(key=lambda s: s["created_at"])
            workspaces.append(dict(
                workspace_id=f"ws-{name}",
                path=path,
                created_at=stamp(self.now, ws["ago"]),
                sessions=listed,
            ))
        return dict(workspaces=workspaces), sessions

    def session_get(self, session_id):
        spec = self.sessions[session_id]
        if session_id in self.histories:
            history = compile_history(self.histories[session_id], spec["ago"], self.now)
        else:
            history = short_history(
                spec["label"] + ".",
                "On it. I'll report back once I have something concrete.",
                spec["ago"], self.now,
                running=spec["state"] in ("running", "requires_action"),
            )
        approvals = []
        if session_id in self.approvals:
            req = self.approvals[session_id]
            tool = req["tool"]
            tool_input = req.get("input", {})
            history.append(dict(
                type="tool_use", tool_use_id="toolu_wait",
                tool_name=tool, input=tool_input, time=stamp(self.now, 0),
            ))
            approvals.append(dict(
                request_id=f"req-{session_id}",
                request=dict(subtype="can_use_tool", tool_name=tool, input=tool_input, tool_use_id="toolu_wait"),
            ))
        harness = spec.get("harness", "claude")
        default_model = "claude-sonnet-5-5" if harness == "claude" else (
            "z-ai/glm-5.3-flash" if harness == "ur" else "openai/gpt-6.2-sol")
        model = spec.get("model", default_model)
        default_effort = "medium" if harness == "claude" else "high"
        return dict(
            model=model,
            effort=spec.get("effort", default_effort),
            permission_mode=spec.get("permission_mode", "auto"),
            state=spec["state"],
            queued=spec.get("queued", []),
            approvals=approvals,
            history=history,
        )

    def answer(self, method, params):
        match method:
            case "workspace/list":
                return self.listing
            case "harness/list":
                return self.catalog
            case "skill/list":
                return dict(skills=self.skills)
            case "iphone/pairing":
                return self.iphone_pairing
            case "openrouter/get":
                return dict(key_set=self.openrouter_key)
            case "workspace/get":
                return dict(repository=params.get("workspace_id") not in self.scene.get("plain_folders", []))
            case "session/image":
                return dict(mime_type="image/png", data=base64.b64encode(self.images[params["image_id"]]).decode())
            case "session/get":
                return self.session_get(params["session_id"])
            case "session/list_folder":
                entries = self.files.get(params.get("path", ""), [])
                return dict(entries=[dict(name=n, folder=f) for n, f in entries])
            case "session/list_changes":
                if self.changes:
                    return self.changes
                return dict(files=[])
            case "session/read_file":
                path = params.get("path", "")
                text = self.file_contents.get(path, f"// {path}\n")
                return dict(text=text)
            case "session/mark_read" | "session/configure":
                return {}
            case _:
                raise MethodNotFound(method)

    def write_drafts(self, folder):
        """Writes the scene's new-session drafts into folder as Ox.app's DraftFolder keeps them."""
        if folder.exists():
            shutil.rmtree(folder)
        (folder / "images").mkdir(parents=True)
        defaults = self.catalog["defaults"]
        entries = []
        for draft in self.drafts:
            for name in draft.get("images", []):
                (folder / "images" / name).write_bytes(self.images[name])
            form = dict(
                workspace_id=f"ws-{draft['workspace']}",
                harness=draft.get("harness", defaults["harness"]),
                model=draft.get("model", defaults["model"]),
                effort=draft.get("effort", defaults["effort"]),
                permission_mode=draft.get("permission_mode", defaults["permission_mode"]),
                worktree=draft.get("worktree", True),
            )
            entries.append(dict(id=draft["id"], form=form, text=draft["text"], images=draft.get("images", [])))
        (folder / "drafts.json").write_text(json.dumps(entries))


def render_image(spec):
    """Returns PNG bytes ImageMagick draws from spec, such as {"size": "640x400", "fill": "gradient:#f6d365-#fda085"}."""
    return subprocess.run(["magick", "-size", spec["size"], spec["fill"], "png:-"],
                          check=True, capture_output=True).stdout


class MethodNotFound(Exception):
    pass


class UnixServer(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True


def serve_fixture(state, fixture):
    """Starts the stand-in oxd for fixture and returns (server, socket_path, tracker)."""
    folder = state / f"oxd-{time.monotonic_ns()}"
    folder.mkdir()
    path = str(folder / "oxd.sock")
    lock = threading.Lock()
    seen = set()
    cond = threading.Condition(lock)

    class Tracker:
        def reset(self):
            with lock:
                seen.clear()

        def record(self, method):
            with lock:
                seen.add(method)
                cond.notify_all()

        def wait_for(self, methods, timeout=30):
            need = set(methods)
            deadline = time.monotonic() + timeout
            with lock:
                while not need.issubset(seen):
                    rem = deadline - time.monotonic()
                    if rem <= 0:
                        raise RuntimeError(f"timed out waiting for {sorted(need - seen)} (saw {sorted(seen)})")
                    cond.wait(rem)

    tracker = Tracker()

    class Handler(socketserver.StreamRequestHandler):
        def handle(self):
            for line in self.rfile:
                try:
                    request = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if "id" not in request:
                    continue
                method = request["method"]
                try:
                    reply = dict(result=fixture.answer(method, request.get("params") or {}))
                except KeyError as e:
                    reply = dict(error=dict(code=-32001, message=f"not found: {e}"))
                except MethodNotFound:
                    reply = dict(error=dict(code=-32601, message="Method not found"))
                reply.update(jsonrpc="2.0", id=request["id"])
                self.wfile.write((json.dumps(reply) + "\n").encode())
                self.wfile.flush()
                tracker.record(method)

    server = UnixServer(path, Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, path, tracker


@contextlib.contextmanager
def paired(socket_path):
    """Serves the stand-in oxd at socket_path to the iPhone app and yields the pairing code."""
    front = subprocess.Popen(
        ["go", "run", "./cmd/pairfront", socket_path],
        cwd=ROOT, stdout=subprocess.PIPE, text=True, start_new_session=True,
    )
    try:
        code = front.stdout.readline().strip()
        if not code:
            raise RuntimeError("pairfront did not start")
        yield code
    finally:
        os.killpg(front.pid, signal.SIGTERM)
        front.wait()


def run(*args, **kwargs):
    return subprocess.run(args, check=True, **kwargs)


def compile_ax(state):
    binary = state / "ax"
    run("swiftc", "-O", str(AX_SWIFT), "-o", str(binary))
    return binary


def prepare_mac_app(state):
    """Copies apple/build/Ox.app under an isolated bundle ID so captures never touch user defaults."""
    copy_dest = state / "OxScreenshot.app"
    shutil.copytree(MAC_APP, copy_dest, symlinks=True)
    run("/usr/libexec/PlistBuddy", "-c", f"Set CFBundleIdentifier {SCREENSHOT_BUNDLE_ID}",
        str(copy_dest / "Contents" / "Info.plist"))
    run("codesign", "--force", "--deep", "--sign", "-", str(copy_dest), stderr=subprocess.DEVNULL)
    return copy_dest


def wait_window_id(ax_bin, pid, title_sub=None, timeout=20):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        cmd = [str(ax_bin), "window-id", str(pid)]
        if title_sub:
            cmd.append(title_sub)
        out = subprocess.run(cmd, capture_output=True, text=True).stdout.strip()
        if out:
            return int(out)
        time.sleep(0.25)
    raise RuntimeError(f"Ox.app showed no window (title={title_sub!r})")


def activate(pid):
    script = (
        f"ObjC.import('AppKit'); "
        f"$.NSRunningApplication.runningApplicationWithProcessIdentifier({pid})"
        f".activateWithOptions($.NSApplicationActivateAllWindows)"
    )
    subprocess.run(["osascript", "-l", "JavaScript", "-e", script], capture_output=True)


def run_actions(ax_bin, pid, actions):
    for action in actions:
        kind = action[0]
        if kind == "sleep":
            time.sleep(float(action[1]))
        else:
            cmd = [str(ax_bin), kind, str(pid)] + [str(a) for a in action[1:]]
            run(*cmd)
            time.sleep(0.35)


def doc_image(name, scene, platform):
    """Returns the docs/images path of a scene's capture on platform in a theme."""
    if platform == "ios" and "mac" in scene.get("platforms", ["mac"]):
        return lambda theme: OUT_DIR / f"{name}-ios-{theme}.png"
    return lambda theme: OUT_DIR / f"{name}-{theme}.png"


def capture_mac(state, ax_bin, app_bundle, scene, fixture, settle, out, shadow=True):
    """Captures the scene's Mac window in light and dark to out(theme)."""
    server, socket_path, tracker = serve_fixture(state, fixture)
    fixture.write_drafts(Path(socket_path).parent / "drafts")
    width, height = scene.get("window", [1440, 900])
    sidebar = scene.get("sidebar", 300)
    frame = f"120 80 {width} {height} 0 0 {width + 240} {height + 160} "
    split = (
        f'("0.000000, 0.000000, {sidebar}.000000, {height}.000000, NO, NO", '
        f'"{sidebar}.000000, 0.000000, {width - sidebar}.000000, {height}.000000, NO, NO")'
    )
    need = ["workspace/list", "harness/list"]
    if scene.get("select"):
        need.append("session/get")
    try:
        for theme, theme_args in [
            ("light", ["-NSRequiresAquaSystemAppearance", "YES"]),
            ("dark", ["-NSRequiresAquaSystemAppearance", "NO", "-AppleInterfaceStyle", "Dark"]),
        ]:
            tracker.reset()
            subprocess.run(["defaults", "delete", SCREENSHOT_BUNDLE_ID], capture_output=True)
            launch = [
                str(app_bundle / "Contents" / "MacOS" / "Ox"),
                "--socket", socket_path,
                "-NSWindow Frame main", frame,
                "-NSSplitView Subview Frames main, SidebarNavigationSplitView", split,
                "-ApplePersistenceIgnoreState", "YES",
                *theme_args,
            ]
            if scene.get("select"):
                launch += ["-select", scene["select"]]
            app = subprocess.Popen(launch)
            try:
                wait_window_id(ax_bin, app.pid)
                tracker.wait_for(need)
                activate(app.pid)
                time.sleep(settle)
                actions = scene.get("actions", [])
                if actions:
                    run_actions(ax_bin, app.pid, actions)
                    time.sleep(1.0)
                wid = wait_window_id(ax_bin, app.pid, scene.get("capture_window"))
                activate(app.pid)
                time.sleep(0.3)
                path = out(theme)
                path.parent.mkdir(parents=True, exist_ok=True)
                run("screencapture", "-x", *([] if shadow else ["-o"]), f"-l{wid}", str(path))
                print(path)
            finally:
                app.terminate()
                try:
                    app.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    app.kill()
                    app.wait()
                subprocess.run(["defaults", "delete", SCREENSHOT_BUNDLE_ID], capture_output=True)
    finally:
        server.shutdown()


def pairing_id(code):
    """Returns the ID the iPhone app names a pairing code's pairing by: its fingerprint in hex."""
    fingerprint = parse_qs(urlsplit(code).query)["fingerprint"][0]
    return base64.urlsafe_b64decode(fingerprint + "=" * (-len(fingerprint) % 4)).hex()


def capture_ios(state, sim, scene, fixture, settle, out):
    """Captures the scene in the iPhone Simulator in light and dark to out(theme)."""
    server, socket_path, tracker = serve_fixture(state, fixture)
    select = scene.get("ios_select", scene.get("select"))
    need = ["workspace/list", "harness/list"]
    if select:
        need.append("session/get")
    try:
        with paired(socket_path) as code:
            subprocess.run(["xcrun", "simctl", "terminate", sim, iphone.BUNDLE_ID], capture_output=True)
            data = subprocess.run(["xcrun", "simctl", "get_app_container", sim, iphone.BUNDLE_ID, "data"],
                                  check=True, capture_output=True, text=True).stdout.strip()
            fixture.write_drafts(Path(data) / "Library" / "Application Support" / "drafts" / pairing_id(code))
            run("xcrun", "simctl", "ui", sim, "appearance", "light")
            tracker.reset()
            launch = ["xcrun", "simctl", "launch", sim, iphone.BUNDLE_ID, "-pairing", code]
            if select:
                launch += ["-select", select]
            run(*launch, stdout=subprocess.DEVNULL)
            tracker.wait_for(need, timeout=30)
            time.sleep(settle)
            for theme in ("light", "dark"):
                if theme == "dark":
                    run("xcrun", "simctl", "ui", sim, "appearance", "dark")
                    time.sleep(1.5)
                path = out(theme)
                path.parent.mkdir(parents=True, exist_ok=True)
                run("xcrun", "simctl", "io", sim, "screenshot", str(path), stdout=subprocess.DEVNULL)
                print(path)
            subprocess.run(["xcrun", "simctl", "terminate", sim, iphone.BUNDLE_ID], capture_output=True)
    finally:
        server.shutdown()


@contextlib.contextmanager
def prepared_simulator(sim_id):
    if sim_id:
        ctx = contextlib.nullcontext(sim_id)
    else:
        ctx = iphone.simulator("Ox Screenshots")
    with ctx as sim:
        subprocess.run(["xcrun", "simctl", "boot", sim], capture_output=True)
        run("xcrun", "simctl", "bootstatus", sim, "-b", stdout=subprocess.DEVNULL)
        run("xcrun", "simctl", "install", sim, str(iphone.IOS_APP))
        run("xcrun", "simctl", "status_bar", sim, "override",
            "--time", "9:41", "--dataNetwork", "wifi", "--wifiBars", "3",
            "--cellularBars", "4", "--batteryState", "discharging", "--batteryLevel", "100")
        appearance = subprocess.run(["xcrun", "simctl", "ui", sim, "appearance"], capture_output=True, text=True)
        try:
            yield sim
        finally:
            subprocess.run(["xcrun", "simctl", "terminate", sim, iphone.BUNDLE_ID], capture_output=True)
            subprocess.run(["xcrun", "simctl", "status_bar", sim, "clear"], capture_output=True)
            if sim_id and appearance.stdout.strip() in ("light", "dark"):
                run("xcrun", "simctl", "ui", sim, "appearance", appearance.stdout.strip())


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


def cmd_capture(args):
    paths = discover_scenes(args.scenes)
    loaded = [(p.stem, load_scene(p)) for p in paths]
    need_mac = any((not args.platform or args.platform == "mac") and "mac" in s.get("platforms", ["mac"]) for _, s in loaded)
    need_ios = any((not args.platform or args.platform == "ios") and "ios" in s.get("platforms", ["mac"]) for _, s in loaded)

    if not args.no_build:
        if need_mac:
            run("make", "build-mac", cwd=ROOT)
        if need_ios:
            run("make", "build-ios", cwd=ROOT)

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="ox-shots.", dir="/tmp") as tmp:
        state = Path(tmp)
        if need_mac:
            ax_bin = compile_ax(state)
            app_bundle = prepare_mac_app(state)
            for name, scene in loaded:
                if "mac" not in scene.get("platforms", ["mac"]):
                    continue
                capture_mac(state, ax_bin, app_bundle, scene, Fixture(scene), args.settle,
                            doc_image(name, scene, "mac"))
        if need_ios:
            with prepared_simulator(args.simulator) as sim:
                for name, scene in loaded:
                    if "ios" not in scene.get("platforms", ["mac"]):
                        continue
                    capture_ios(state, sim, scene, Fixture(scene), args.settle + 1.0, doc_image(name, scene, "ios"))


def cmd_serve(args):
    paths = discover_scenes([args.scene])
    scene = load_scene(paths[0])
    fixture = Fixture(scene)
    with tempfile.TemporaryDirectory(prefix="ox-serve.", dir="/tmp") as tmp:
        state = Path(tmp)
        server, socket_path, _ = serve_fixture(state, fixture)
        fixture.write_drafts(Path(socket_path).parent / "drafts")
        try:
            with paired(socket_path) as code:
                select_flag = f" -select {scene['select']}" if scene.get("select") else ""
                print(f"Ox.app: {MAC_APP}/Contents/MacOS/Ox --socket {socket_path}{select_flag}")
                print(f"iPhone: -pairing '{code}'{select_flag}")
                try:
                    threading.Event().wait()
                except KeyboardInterrupt:
                    pass
        finally:
            server.shutdown()


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)

    cap = sub.add_parser("capture", help="capture light and dark screenshots for scenes")
    cap.add_argument("scenes", nargs="*", help="scene names (default: all in docs/screenshots/)")
    cap.add_argument("--platform", choices=["mac", "ios"], help="capture only one platform")
    cap.add_argument("--simulator", help="reuse an existing iPhone Simulator UDID")
    cap.add_argument("--no-build", action="store_true", help="use existing Mac and iOS builds")
    cap.add_argument("--settle", type=float, default=2.5, help="seconds to wait after launch before acting/capturing")

    srv = sub.add_parser("serve", help="serve one scene interactively until interrupted")
    srv.add_argument("scene", help="scene name")

    args = parser.parse_args()
    if args.command == "capture":
        cmd_capture(args)
    else:
        cmd_serve(args)


if __name__ == "__main__":
    main()
