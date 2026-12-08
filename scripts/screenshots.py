#!/usr/bin/env python3
"""Capture Ox.app on the Mac and in the iPhone Simulator, in light and dark, from declarative scenes.

Each scene in docs/screenshots/<name>.json declares synthetic workspaces,
sessions, transcripts, approvals, session directories, images, drafts, skills,
and the actions that bring Ox.app to the state to capture. A stand-in oxd
serves the scene on a Unix socket for the Mac, and cmd/pairfront serves it to
the iPhone Simulator, where the PhoneCapture UI-testing bundle drives Ox.

    scripts/screenshots.py capture                    # documentation images, every scene
    scripts/screenshots.py capture hero approval      # selected scenes
    scripts/screenshots.py capture --platform mac     # Mac only
    scripts/screenshots.py references                 # scripts/compare.py's cached references
    scripts/screenshots.py serve hero                 # serve a scene interactively
"""

import argparse
import base64
import contextlib
import copy
from datetime import datetime, timedelta, timezone
import fcntl
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import secrets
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
CAPTURE_BUILD = ROOT / "apple" / "build" / "ios-capture"
AX_SWIFT = Path(__file__).resolve().parent / "ax.swift"
SCREENSHOT_BUNDLE_ID = "com.kkestell.ox.screenshot"
HOME = "/Users/sam/Developer"
SCHEMES = ("light", "dark")

# A Mac capture shares the screen, pointer, and keyboard with the Mac UI
# tests, so it takes their lock (apple/macOS/test.py).
MAC_LOCK = Path(tempfile.gettempdir()) / "ox-mac-ui-tests.lock"

# The sources a reference depends on beyond its scene: Ox.app, and the code
# that serves and captures the scene.
REFERENCE_SOURCES = ("apple", "scripts/screenshots.py", "scripts/ax.swift", "scripts/iphone.py", "cmd/pairfront")

# Each platform's scene fields that its references leave out: the other
# platforms' fields. scripts/compare.py's fields are web_* and phone_*.
NATIVE_ONLY = {
    "mac": ("window", "sidebar", "select", "mac_actions", "mac_capture", "capture_window"),
    "ios": ("ios_select", "ios_actions"),
}

# Stamps sit half a minute inside the minute they name, so a capture that
# starts within half a minute of its clock shows the same ages and times left.
MARGIN = timedelta(seconds=30)


class StandInError(Exception):
    """A JSON-RPC error the stand-in oxd answers, with the protocol's code."""

    def __init__(self, code, message):
        super().__init__(message)
        self.code = code
        self.message = message


def not_found(what):
    return StandInError(-32001, f"{what} not found")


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


def short_history(prompt, reply, minutes_ago, now, running=False):
    steps = [{"type": "prompt", "text": prompt}, {"type": "text", "text": reply}]
    if not running:
        steps.append({"type": "done"})
    return compile_history(steps, minutes_ago, now)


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
    return scene.get("platforms", ["mac"])


def default_settings(harness):
    model = {"claude": "claude-sonnet-5-5", "ur": "z-ai/glm-5.3-flash"}.get(harness, "openai/gpt-6.2-sol")
    return dict(model=model, effort="medium" if harness == "claude" else "high", permission_mode="auto")


class Fixture:
    """The scene as oxd would hold it. reset() restarts its clock and undoes every change a capture made."""

    def __init__(self, scene):
        self.scene = scene
        self.catalog = scene["catalog"]
        self.images = {name: render_image(spec) for name, spec in scene.get("images", {}).items()}
        self.drafts = scene.get("drafts", [])
        self.directories = scene.get("directories", {})
        self.notify = lambda method, params: None
        self.sessions = {}
        self.workspaces = []
        overrides = scene.get("session_overrides", {})
        for ws in scene.get("workspaces", []):
            path = f"{HOME}/{ws['name']}"
            ids = []

            def add(spec, parent=None, directory=path):
                spec = copy.deepcopy(spec)
                spec.update(overrides.get(spec["id"], {}))
                spec.setdefault("harness", parent["harness"] if parent else "claude")
                if spec.get("worktree"):
                    directory = f"{HOME}/.ox-worktrees/{spec['id']}"
                    spec["worktree"] = directory
                spec.update(directory=directory, parent=parent["id"] if parent else None, workspace=ws["name"])
                self.sessions[spec["id"]] = spec
                ids.append(spec["id"])
                for child in spec.get("children", []):
                    add(child, spec, directory)

            for spec in ws.get("sessions", []):
                add(spec)
            self.workspaces.append(dict(name=ws["name"], path=path, ago=ws["ago"], sessions=ids))
        self.reset()

    def reset(self):
        self.now = datetime.now(timezone.utc)
        self.openrouter_key = bool(self.scene.get("openrouter_key", False))
        self.live = {}
        for sid, spec in self.sessions.items():
            settings = default_settings(spec["harness"])
            settings.update({k: spec[k] for k in ("model", "effort", "permission_mode") if k in spec})
            self.live[sid] = dict(settings, unread=spec.get("unread"), pending=spec.get("pending"))

    def session(self, params):
        sid = params.get("session_id")
        if sid not in self.sessions:
            raise not_found("session")
        return self.sessions[sid]

    def listing(self):
        workspaces = []
        for ws in self.workspaces:
            listed = []
            for sid in ws["sessions"]:
                spec = self.sessions[sid]
                entry = dict(session_id=sid, label=spec["label"], harness=spec["harness"],
                             created_at=stamp(self.now, spec["ago"]), directory=spec["directory"], state=spec["state"])
                if spec["parent"]:
                    entry["child"] = dict(parent_id=spec["parent"], name=sid.lower(), title=spec["label"])
                if self.live[sid]["unread"]:
                    entry["unread"] = self.live[sid]["unread"]
                for flag in ("pinned", "archived"):
                    if spec.get(flag):
                        entry[flag] = True
                if spec.get("worktree"):
                    entry["worktree"] = spec["worktree"]
                listed.append(entry)
            listed.sort(key=lambda s: s["created_at"])
            workspaces.append(dict(workspace_id=f"ws-{ws['name']}", path=ws["path"],
                                   created_at=stamp(self.now, ws["ago"]), sessions=listed))
        return dict(workspaces=workspaces)

    def history(self, sid):
        spec = self.sessions[sid]
        steps = self.scene.get("histories", {}).get(sid)
        if steps is not None:
            history = compile_history(steps, spec["ago"], self.now)
        else:
            history = short_history(spec["label"] + ".", "On it. I'll report back once I have something concrete.",
                                    spec["ago"], self.now, running=spec["state"] in ("running", "requires_action"))
        approval = self.scene.get("approvals", {}).get(sid)
        if approval:
            history.append(dict(type="tool_use", tool_use_id="toolu_wait", tool_name=approval["tool"],
                                input=approval.get("input", {}), time=stamp(self.now, 0)))
        return history

    def session_images(self, sid):
        ids = set()
        for entry in self.history(sid) + self.sessions[sid].get("queued", []):
            ids.update(entry.get("images", []))
        return ids

    def directory(self, params):
        sid = self.session(params)["id"]
        if sid not in self.directories:
            raise StandInError(-32000, f"open {self.sessions[sid]['directory']}: no such file or directory")
        return self.sessions[sid]["directory"], self.directories[sid]

    def relative(self, params, allow_empty):
        path = params.get("path", "")
        if path.startswith("/") or ".." in path.split("/") or (not path and not allow_empty):
            raise StandInError(-32602, "path must be relative to the directory")
        return path

    def configure(self, params):
        spec = self.session(params)
        sid = spec["id"]
        if not any(k in params for k in ("model", "effort", "permission_mode")):
            raise StandInError(-32602, "model, effort, or permission_mode is required")
        if spec.get("archived"):
            raise StandInError(-32000, "session is archived")
        live = self.live[sid]
        modes = [m["id"] for m in self.catalog["permission_modes"]]
        if "permission_mode" in params and params["permission_mode"] not in modes:
            raise StandInError(-32602, f"unknown permission mode {params['permission_mode']}")
        if "model" in params or "effort" in params:
            chosen = live["pending"] or live
            models = {m["id"]: m for m in self.catalog["harnesses"][spec["harness"]]["models"]}
            model = params.get("model", chosen["model"])
            if model not in models:
                raise StandInError(-32602, f"unknown model {model}")
            efforts = [e["id"] for e in models[model]["efforts"]]
            effort = params.get("effort") or (chosen["effort"] if chosen["effort"] in efforts else (efforts or [""])[0])
            if (efforts and effort not in efforts) or (not efforts and effort):
                raise StandInError(-32602, f"unknown effort {effort} for {model}")
            change = dict(model=model, effort=effort)
            if spec["state"] in ("running", "requires_action"):
                live["pending"] = None if change == dict(model=live["model"], effort=live["effort"]) else change
            else:
                live.update(change)
        if "permission_mode" in params:
            live["permission_mode"] = params["permission_mode"]
        update = dict(session_id=sid, model=live["model"], effort=live["effort"],
                      permission_mode=live["permission_mode"])
        if live["pending"]:
            update["pending"] = live["pending"]
        self.notify("session/configured", update)
        return {}

    def answer(self, method, params):
        match method:
            case "workspace/list":
                return self.listing()
            case "harness/list":
                return self.catalog
            case "skill/list":
                return dict(skills=self.scene.get("skills", []))
            case "iphone/pairing":
                return self.scene.get("iphone_pairing", {})
            case "openrouter/get":
                return dict(key_set=self.openrouter_key)
            case "openrouter/set":
                if not params.get("key", "").strip():
                    raise StandInError(-32602, "key is empty")
                if "openrouter_error" in self.scene:
                    raise StandInError(-32000, self.scene["openrouter_error"])
                self.openrouter_key = True
                return {}
            case "openrouter/clear":
                self.openrouter_key = False
                return {}
            case "workspace/get":
                if params.get("workspace_id") not in [f"ws-{ws['name']}" for ws in self.workspaces]:
                    raise not_found("workspace")
                return dict(repository=params["workspace_id"] not in self.scene.get("plain_folders", []))
            case "session/get":
                spec = self.session(params)
                sid = spec["id"]
                live = self.live[sid]
                approval = self.scene.get("approvals", {}).get(sid)
                approvals = []
                if approval:
                    approvals.append(dict(request_id=f"req-{sid}", request=dict(
                        subtype="can_use_tool", tool_name=approval["tool"], input=approval.get("input", {}),
                        tool_use_id="toolu_wait")))
                reply = dict(model=live["model"], effort=live["effort"], permission_mode=live["permission_mode"],
                             state=spec["state"], queued=spec.get("queued", []), approvals=approvals,
                             history=self.history(sid))
                if live["pending"]:
                    reply["pending"] = live["pending"]
                return reply
            case "session/image":
                spec = self.session(params)
                image = params.get("image_id")
                if image not in self.session_images(spec["id"]) or image not in self.images:
                    raise not_found("image")
                return dict(mime_type="image/png", data=base64.b64encode(self.images[image]).decode())
            case "session/list_folder":
                path = self.relative(params, allow_empty=True)
                directory, spec = self.directory(params)
                if path not in spec.get("files", {}):
                    raise StandInError(-32000, f"open {directory}/{path}: no such file or directory")
                return dict(entries=[dict(name=n, folder=f) for n, f in spec["files"][path]])
            case "session/read_file":
                path = self.relative(params, allow_empty=False)
                directory, spec = self.directory(params)
                if path in spec.get("file_errors", {}):
                    raise StandInError(-32000, spec["file_errors"][path])
                if path not in spec.get("file_contents", {}):
                    raise StandInError(-32000, f"open {directory}/{path}: no such file or directory")
                return dict(text=spec["file_contents"][path])
            case "session/list_changes":
                _, spec = self.directory(params)
                if "changes" not in spec:
                    raise StandInError(-32000, "not a git repository")
                return spec["changes"]
            case "session/mark_read":
                spec = self.session(params)
                through = params.get("through")
                if not isinstance(through, int) or through <= 0:
                    raise StandInError(-32602, "through must be a positive history position")
                live = self.live[spec["id"]]
                if live["unread"] and through >= live["unread"]:
                    live["unread"] = None
                    self.notify("session/read", dict(session_id=spec["id"]))
                return {}
            case "session/configure":
                return self.configure(params)
            case "session/send":
                spec = self.session(params)
                if spec.get("archived"):
                    raise StandInError(-32000, "session is archived")
                if spec.get("queued"):
                    raise StandInError(-32002, "session is busy")
                raise StandInError(-32000, "the stand-in oxd runs no harness")
            case _:
                raise StandInError(-32601, "method not found")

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


class UnixServer(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True


class Tracker:
    """The methods the stand-in oxd has answered since reset, and when it last answered one."""

    def __init__(self):
        self.cond = threading.Condition()
        self.seen = set()
        self.last = time.monotonic()

    def reset(self):
        with self.cond:
            self.seen.clear()
            self.last = time.monotonic()

    def record(self, method):
        with self.cond:
            self.seen.add(method)
            self.last = time.monotonic()
            self.cond.notify_all()

    def wait_for(self, methods, timeout=30):
        need = set(methods)
        deadline = time.monotonic() + timeout
        with self.cond:
            while not need.issubset(self.seen):
                rem = deadline - time.monotonic()
                if rem <= 0:
                    raise RuntimeError(f"timed out waiting for {sorted(need - self.seen)} (saw {sorted(self.seen)})")
                self.cond.wait(rem)

    def wait_quiet(self, quiet=0.4, timeout=30):
        """Waits until no request has come for quiet seconds."""
        deadline = time.monotonic() + timeout
        with self.cond:
            while (idle := time.monotonic() - self.last) < quiet:
                if time.monotonic() > deadline:
                    raise RuntimeError("the client kept sending requests")
                self.cond.wait(quiet - idle)


@contextlib.contextmanager
def serve_fixture(state, fixture):
    """Serves fixture as oxd on a socket in a folder of its own and yields (socket_path, tracker)."""
    folder = Path(tempfile.mkdtemp(prefix="oxd.", dir=state))
    path = str(folder / "oxd.sock")
    tracker = Tracker()
    connections = set()
    connections_lock = threading.Lock()

    def send(connection, message):
        stream, lock = connection
        with lock:
            try:
                stream.write((json.dumps(message) + "\n").encode())
                stream.flush()
            except OSError:
                pass

    def notify(method, params):
        with connections_lock:
            targets = list(connections)
        for connection in targets:
            send(connection, dict(jsonrpc="2.0", method=method, params=params))

    fixture.notify = notify

    class Handler(socketserver.StreamRequestHandler):
        def handle(self):
            connection = (self.wfile, threading.Lock())
            with connections_lock:
                connections.add(connection)
            try:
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
                    except StandInError as e:
                        reply = dict(error=dict(code=e.code, message=e.message))
                    reply.update(jsonrpc="2.0", id=request["id"])
                    send(connection, reply)
                    tracker.record(method)
            finally:
                with connections_lock:
                    connections.discard(connection)

    server = UnixServer(path, Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield path, tracker
    finally:
        server.shutdown()
        server.server_close()
        fixture.notify = lambda method, params: None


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


@contextlib.contextmanager
def paired(socket_path):
    """Serves the stand-in oxd at socket_path to the iPhone app and yields the pairing code."""
    front = subprocess.Popen([str(ROOT / "bin" / "pairfront"), socket_path], stdout=subprocess.PIPE, text=True,
                             start_new_session=True)
    try:
        code = front.stdout.readline().strip()
        if not code:
            raise RuntimeError("pairfront did not start")
        yield code
    finally:
        stop(front)


def run(*args, **kwargs):
    return subprocess.run(args, check=True, **kwargs)


# Mac


@contextlib.contextmanager
def mac_lock():
    with open(MAC_LOCK, "w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            print("Waiting for a Mac UI test run to finish.", flush=True)
            fcntl.flock(lock, fcntl.LOCK_EX)
        yield


@contextlib.contextmanager
def mac_app(state):
    """Yields the ax helper and a copy of apple/build/Ox.app under an isolated bundle ID, so captures never touch
    the installed Ox.app's defaults."""
    ax_bin = state / "ax"
    run("swiftc", "-O", str(AX_SWIFT), "-o", str(ax_bin))
    app = state / "OxScreenshot.app"
    shutil.copytree(MAC_APP, app, symlinks=True)
    run("/usr/libexec/PlistBuddy", "-c", f"Set CFBundleIdentifier {SCREENSHOT_BUNDLE_ID}",
        str(app / "Contents" / "Info.plist"))
    run("codesign", "--force", "--deep", "--sign", "-", str(app), stderr=subprocess.DEVNULL)
    try:
        yield ax_bin, app
    finally:
        subprocess.run(["defaults", "delete", SCREENSHOT_BUNDLE_ID], capture_output=True)


def ax(ax_bin, command, pid, *args, check=True):
    return subprocess.run([str(ax_bin), command, str(pid), *map(str, args)], capture_output=True, text=True,
                          check=check).stdout.strip()


def wait_window(ax_bin, pid, title=None, timeout=20):
    """Returns the CGWindow ID and frame of pid's window, the one whose title contains title when given."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        out = ax(ax_bin, "window", pid, *([title] if title else []), check=False)
        if out:
            wid, x, y, w, h = out.split()
            return int(wid), f"{x},{y},{w},{h}"
        time.sleep(0.25)
    raise RuntimeError(f"Ox.app showed no window (title={title!r})")


def activate(pid):
    script = (
        f"ObjC.import('AppKit'); "
        f"$.NSRunningApplication.runningApplicationWithProcessIdentifier({pid})"
        f".activateWithOptions($.NSApplicationActivateAllWindows)"
    )
    subprocess.run(["osascript", "-l", "JavaScript", "-e", script], capture_output=True)


def capture_mac(state, ax_bin, app_bundle, scene, settle, out, shadow=True):
    """Captures the scene's Mac window in light and dark to out(theme). A scene whose mac_capture is region captures
    the screen inside the window's frame instead, with the menus, sheets, and panels over it."""
    fixture = Fixture(scene)
    width, height = scene.get("window", [1440, 900])
    sidebar = scene.get("sidebar", 300)
    frame = f"120 80 {width} {height} 0 0 {width + 240} {height + 160} "
    split = (
        f'("0.000000, 0.000000, {sidebar}.000000, {height}.000000, NO, NO", '
        f'"{sidebar}.000000, 0.000000, {width - sidebar}.000000, {height}.000000, NO, NO")'
    )
    need = ["workspace/list", "harness/list"] + (["session/get"] if scene.get("select") else [])
    with serve_fixture(state, fixture) as (socket_path, tracker):
        for theme, theme_args in [
            ("light", ["-NSRequiresAquaSystemAppearance", "YES"]),
            ("dark", ["-NSRequiresAquaSystemAppearance", "NO", "-AppleInterfaceStyle", "Dark"]),
        ]:
            fixture.reset()
            fixture.write_drafts(Path(socket_path).parent / "drafts")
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
            app = subprocess.Popen(launch, start_new_session=True)
            try:
                wait_window(ax_bin, app.pid)
                tracker.wait_for(need)
                tracker.wait_quiet()
                activate(app.pid)
                time.sleep(settle)
                for action in scene.get("mac_actions", []):
                    if action[0] == "sleep":
                        time.sleep(float(action[1]))
                        continue
                    ax(ax_bin, action[0], app.pid, *action[1:])
                    tracker.wait_quiet()
                    time.sleep(0.35)
                wid, rect = wait_window(ax_bin, app.pid, scene.get("capture_window"))
                # Reactivating the app dismisses an open context menu.
                if scene.get("mac_capture") != "region":
                    activate(app.pid)
                time.sleep(0.5)
                path = out(theme)
                path.parent.mkdir(parents=True, exist_ok=True)
                if scene.get("mac_capture") == "region":
                    run("screencapture", "-x", f"-R{rect}", str(path))
                else:
                    run("screencapture", "-x", *([] if shadow else ["-o"]), f"-l{wid}", str(path))
                print(path, flush=True)
            finally:
                stop(app)


# iPhone


def pairing_id(code):
    """Returns the ID the iPhone app names a pairing code's pairing by: its fingerprint in hex."""
    fingerprint = parse_qs(urlsplit(code).query)["fingerprint"][0]
    return base64.urlsafe_b64decode(fingerprint + "=" * (-len(fingerprint) % 4)).hex()


def simctl(*args, **kwargs):
    return run("xcrun", "simctl", *args, stdout=subprocess.DEVNULL, **kwargs)


class PhoneConductor:
    """Serves the PhoneCapture runner each scene's plan and captures the Simulator when the runner reports Ox ready.

    jobs are (name, scene, out) triples, out(theme) naming each capture's path; failures collects each scene's."""

    def __init__(self, state, sim, jobs, settle):
        self.state, self.sim, self.jobs, self.settle = state, sim, list(jobs), settle
        self.names = [name for name, _, _ in self.jobs]
        self.name = None
        self.failures = {}
        self.captured = set()
        self.stack = contextlib.ExitStack()

    def next(self):
        """Returns the next scene's plan, skipping each scene that fails to start, or None after the last."""
        while self.jobs:
            self.stack.close()
            self.name, scene, self.out = self.jobs.pop(0)
            try:
                return self.start(scene)
            except (subprocess.CalledProcessError, RuntimeError, OSError) as e:
                self.failures[self.name] = str(e)
        self.stack.close()
        return None

    def start(self, scene):
        fixture = Fixture(scene)
        socket_path, self.tracker = self.stack.enter_context(serve_fixture(self.state, fixture))
        code = self.stack.enter_context(paired(socket_path))
        data = subprocess.run(["xcrun", "simctl", "get_app_container", self.sim, iphone.BUNDLE_ID, "data"],
                              check=True, capture_output=True, text=True).stdout.strip()
        fixture.write_drafts(Path(data) / "Library" / "Application Support" / "drafts" / pairing_id(code))
        simctl("ui", self.sim, "appearance", "light")
        self.select = scene.get("ios_select", scene.get("select"))
        self.tracker.reset()
        return dict(pairing=code, select=self.select, actions=scene.get("ios_actions", []))

    def step(self, name, body):
        if name == "launched":
            self.tracker.wait_for(["workspace/list", "harness/list"] + (["session/get"] if self.select else []))
            self.tracker.wait_quiet()
            time.sleep(self.settle)
        elif name == "settled":
            self.tracker.wait_quiet()
            time.sleep(0.35)
        elif name == "ready":
            for theme in SCHEMES:
                simctl("ui", self.sim, "appearance", theme)
                time.sleep(1.5)
                path = self.out(theme)
                path.parent.mkdir(parents=True, exist_ok=True)
                simctl("io", self.sim, "screenshot", str(path), stderr=subprocess.DEVNULL)
                print(path, flush=True)
            self.captured.add(self.name)
        elif name == "failed":
            self.failures[self.name] = body.get("error", "failed")
            print(f"{self.name}: {self.failures[self.name]}", file=sys.stderr, flush=True)
        else:
            raise RuntimeError(f"unknown step {name}")

    def serve(self):
        conductor = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def reply(self, status, body):
                self.send_response(status)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_GET(self):
                plan = conductor.next()
                self.reply(200, json.dumps(plan).encode() if plan else b"")

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"] or 0)) or b"{}")
                try:
                    conductor.step(self.path.strip("/"), body)
                    self.reply(200, b"")
                except Exception as e:
                    conductor.failures.setdefault(conductor.name, str(e))
                    self.reply(500, str(e).encode())

        return ThreadingHTTPServer(("127.0.0.1", 0), Handler)


def build_capture():
    run("go", "build", "-o", str(ROOT / "bin" / "pairfront"), "./cmd/pairfront", cwd=ROOT)
    run("xcodebuild", "build-for-testing", "-quiet", "-project", str(ROOT / "apple" / "Ox.xcodeproj"),
        "-scheme", "PhoneCapture", "-destination", "generic/platform=iOS Simulator",
        "-derivedDataPath", str(CAPTURE_BUILD), "CODE_SIGNING_ALLOWED=NO", cwd=ROOT)


def capture_ios(state, jobs, settle, simulator=None):
    """Captures each job's scene in a Simulator driven by PhoneCapture, and returns the failures by scene."""
    with prepared_simulator(simulator) as sim:
        simctl("install", sim, str(CAPTURE_BUILD / "Build" / "Products" / "Debug-iphonesimulator" / "Ox.app"))
        conductor = PhoneConductor(state, sim, jobs, settle)
        server = conductor.serve()
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            env = dict(os.environ, TEST_RUNNER_OX_CAPTURE=f"http://127.0.0.1:{server.server_address[1]}/")
            subprocess.run(
                ["xcodebuild", "test-without-building", "-quiet", "-project", str(ROOT / "apple" / "Ox.xcodeproj"),
                 "-scheme", "PhoneCapture", "-destination", f"platform=iOS Simulator,id={sim}",
                 "-derivedDataPath", str(CAPTURE_BUILD), "-resultBundlePath", str(state / "capture.xcresult")],
                env=env, cwd=ROOT, stdout=subprocess.DEVNULL)
        finally:
            server.shutdown()
            server.server_close()
            conductor.stack.close()
        return {name: conductor.failures.get(name, "the PhoneCapture runner stopped before capturing it")
                for name in conductor.names if name not in conductor.captured}


@contextlib.contextmanager
def prepared_simulator(sim_id):
    if sim_id:
        ctx = contextlib.nullcontext(sim_id)
    else:
        ctx = iphone.simulator(f"Ox Screenshots {secrets.token_hex(3)}")
    with ctx as sim:
        subprocess.run(["xcrun", "simctl", "boot", sim], capture_output=True)
        simctl("bootstatus", sim, "-b")
        simctl("status_bar", sim, "override", "--time", "9:41", "--dataNetwork", "wifi", "--wifiBars", "3",
               "--cellularBars", "4", "--batteryState", "discharging", "--batteryLevel", "100")
        appearance = subprocess.run(["xcrun", "simctl", "ui", sim, "appearance"], capture_output=True, text=True)
        try:
            yield sim
        finally:
            subprocess.run(["xcrun", "simctl", "terminate", sim, iphone.BUNDLE_ID], capture_output=True)
            subprocess.run(["xcrun", "simctl", "status_bar", sim, "clear"], capture_output=True)
            if sim_id and appearance.stdout.strip() in SCHEMES:
                simctl("ui", sim, "appearance", appearance.stdout.strip())


# Scenes and references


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


def git(*args):
    return subprocess.run(["git", *args], cwd=ROOT, check=True, capture_output=True, text=True).stdout.strip()


def reference_key():
    """Returns the name of the references the committed sources capture: a digest of each source's Git object."""
    objects = " ".join(git("rev-parse", f"HEAD:{source}") for source in REFERENCE_SOURCES)
    return hashlib.sha256(objects.encode()).hexdigest()[:12]


def reference_root():
    base = Path(os.environ.get("XDG_CACHE_HOME") or Path.home() / ".cache")
    return base / "ox" / "compare" / reference_key()


def scene_digest(scene, platform):
    """Returns a digest of what platform's reference shows of scene: every field but other platforms' and the web's."""
    others = {k for p, keys in NATIVE_ONLY.items() if p != platform for k in keys} - set(NATIVE_ONLY[platform])
    native = {k: v for k, v in scene.items() if k not in others and not k.startswith(("web_", "desktop_", "phone_"))}
    return hashlib.sha256(json.dumps(native, sort_keys=True).encode()).hexdigest()[:12]


def reference_dir(root, name, scene, platform):
    """Returns the folder of the scene's references on platform, which holds light.png and dark.png once whole."""
    return root / name / f"{platform}-{scene_digest(scene, platform)}"


def publish(staging, final):
    """Moves a finished capture folder into place in one rename, replacing an older one."""
    if final.exists():
        old = final.with_name(f".old-{secrets.token_hex(4)}")
        final.rename(old)
        staging.rename(final)
        shutil.rmtree(old)
    else:
        staging.rename(final)


def cmd_references(args):
    dirty = git("status", "--porcelain", "--", *REFERENCE_SOURCES)
    if dirty:
        raise SystemExit(f"references name their sources by commit; commit or stash these first:\n{dirty}")
    root = reference_root()
    loaded = [(p.stem, load_scene(p)) for p in discover_scenes(args.scenes)]
    want = [args.platform] if args.platform else ["mac", "ios"]
    failures = {}
    with tempfile.TemporaryDirectory(prefix="ox-refs.", dir="/tmp") as tmp:
        state = Path(tmp)

        def staged(name, scene, platform):
            folder = root / name
            folder.mkdir(parents=True, exist_ok=True)
            staging = Path(tempfile.mkdtemp(prefix=f".{platform}-", dir=folder))
            return staging, reference_dir(root, name, scene, platform)

        ios_scenes = [(n, s) for n, s in loaded if "ios" in want and "ios" in platforms_of(s)]
        if ios_scenes:
            build_capture()
            staging = {name: staged(name, scene, "ios") for name, scene in ios_scenes}
            jobs = [(name, scene, lambda theme, d=staging[name][0]: d / f"{theme}.png") for name, scene in ios_scenes]
            failed = capture_ios(state, jobs, args.settle, args.simulator)
            for name, (tmp_dir, final) in staging.items():
                if name in failed:
                    failures[f"{name} ios"] = failed[name]
                    shutil.rmtree(tmp_dir)
                else:
                    publish(tmp_dir, final)
        mac_scenes = [(n, s) for n, s in loaded if "mac" in want and "mac" in platforms_of(s)]
        if mac_scenes:
            run("make", "build-mac", cwd=ROOT)
            with mac_lock(), mac_app(state) as (ax_bin, app):
                for name, scene in mac_scenes:
                    tmp_dir, final = staged(name, scene, "mac")
                    try:
                        capture_mac(state, ax_bin, app, scene, args.settle, lambda theme: tmp_dir / f"{theme}.png",
                                    shadow=False)
                        publish(tmp_dir, final)
                    except (subprocess.CalledProcessError, RuntimeError) as e:
                        failures[f"{name} mac"] = str(e)
                        shutil.rmtree(tmp_dir)
    print(f"references: {root}")
    for scene, reason in failures.items():
        print(f"{scene}: {reason}", file=sys.stderr)
    if failures:
        sys.exit(1)


# Documentation images


def doc_image(name, scene, platform):
    """Returns the docs/images path of a scene's capture on platform in a theme."""
    if platform == "ios" and "mac" in platforms_of(scene):
        return lambda theme: OUT_DIR / f"{name}-ios-{theme}.png"
    return lambda theme: OUT_DIR / f"{name}-{theme}.png"


def cmd_capture(args):
    loaded = [(p.stem, load_scene(p)) for p in discover_scenes(args.scenes)]
    mac_scenes = [(n, s) for n, s in loaded if args.platform in (None, "mac") and "mac" in platforms_of(s)]
    ios_scenes = [(n, s) for n, s in loaded if args.platform in (None, "ios") and "ios" in platforms_of(s)]
    if not args.no_build:
        if mac_scenes:
            run("make", "build-mac", cwd=ROOT)
        if ios_scenes:
            build_capture()
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="ox-shots.", dir="/tmp") as tmp:
        state = Path(tmp)
        if mac_scenes:
            with mac_lock(), mac_app(state) as (ax_bin, app):
                for name, scene in mac_scenes:
                    capture_mac(state, ax_bin, app, scene, args.settle, doc_image(name, scene, "mac"))
        if ios_scenes:
            failed = capture_ios(state, [(n, s, doc_image(n, s, "ios")) for n, s in ios_scenes], args.settle,
                                 args.simulator)
            if failed:
                sys.exit(1)


def cmd_serve(args):
    scene = load_scene(discover_scenes([args.scene])[0])
    fixture = Fixture(scene)
    with tempfile.TemporaryDirectory(prefix="ox-serve.", dir="/tmp") as tmp:
        with serve_fixture(Path(tmp), fixture) as (socket_path, _):
            fixture.write_drafts(Path(socket_path).parent / "drafts")
            run("go", "build", "-o", str(ROOT / "bin" / "pairfront"), "./cmd/pairfront", cwd=ROOT)
            with paired(socket_path) as code:
                select_flag = f" -select {scene['select']}" if scene.get("select") else ""
                print(f"Ox.app: {MAC_APP}/Contents/MacOS/Ox --socket {socket_path}{select_flag}")
                print(f"iPhone: -pairing '{code}'{select_flag}")
                threading.Event().wait()


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)

    cap = sub.add_parser("capture", help="capture documentation images for scenes")
    cap.add_argument("scenes", nargs="*", help="scene names (default: all in docs/screenshots/)")
    cap.add_argument("--platform", choices=["mac", "ios"], help="capture only one platform")
    cap.add_argument("--simulator", help="reuse an existing iPhone Simulator UDID")
    cap.add_argument("--no-build", action="store_true", help="use existing Mac and iOS builds")
    cap.add_argument("--settle", type=float, default=1.0, help="seconds to wait once Ox has loaded the scene")

    refs = sub.add_parser("references", help="capture scripts/compare.py's references into the cache")
    refs.add_argument("scenes", nargs="*", help="scene names (default: all in docs/screenshots/)")
    refs.add_argument("--platform", choices=["mac", "ios"], help="capture only one platform")
    refs.add_argument("--simulator", help="reuse an existing iPhone Simulator UDID")
    refs.add_argument("--settle", type=float, default=1.0, help="seconds to wait once Ox has loaded the scene")

    srv = sub.add_parser("serve", help="serve one scene interactively until interrupted")
    srv.add_argument("scene", help="scene name")

    args = parser.parse_args()
    # SIGTERM unwinds like an interrupt, so every server, app, and Simulator is stopped.
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
    try:
        {"capture": cmd_capture, "references": cmd_references, "serve": cmd_serve}[args.command](args)
    except KeyboardInterrupt:
        sys.exit(130)


if __name__ == "__main__":
    main()
