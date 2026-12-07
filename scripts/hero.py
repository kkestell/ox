#!/usr/bin/env python3
"""Take hero screenshots of Ox.app on the Mac and on iPhone.

A stand-in oxd serves a fixed set of workspaces, nested sessions in every
state, and one long transcript, on a Unix socket for the Mac, which
cmd/pairfront serves to the iPhone Simulator as oxd's iPhone port. Each app
opens on the hero session through its -select launch argument.

    scripts/hero.py mac                  # docs/images/mac.png
    scripts/hero.py ios <simulator-id>   # docs/images/ios.png
    scripts/hero.py serve                # serve the fixture until interrupted
"""

import argparse
import contextlib
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import signal
import socketserver
import subprocess
import tempfile
import threading
import time

import iphone

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "docs" / "images"
MAC_APP = ROOT / "apple" / "build" / "Ox.app"
HOME = "/Users/sam/Developer"
NOW = datetime.now(timezone.utc)

# The Mac window's frame and its sidebar's width, in points.
MAC_WINDOW = (1440, 900)
MAC_SIDEBAR = 320


def stamp(minutes_ago):
    return (NOW - timedelta(minutes=minutes_ago)).isoformat(timespec="milliseconds").replace("+00:00", "Z")


# Transcript entries, as session/get's history gives them.

class History:
    def __init__(self, minutes_ago):
        self.entries = []
        self.minutes = minutes_ago
        self.turn = None
        self.tools = 0

    def add(self, type, **fields):
        entry = dict(type=type, time=stamp(self.minutes), **fields)
        if self.turn:
            entry["message_id"] = self.turn
        self.entries.append(entry)
        self.minutes = max(self.minutes - 0.2, 0)

    def prompt(self, text, **fields):
        self.turn = f"msg-{len(self.entries)}"
        self.add("prompt", text=text, **fields)

    def message(self, sender, label, text):
        self.prompt(text, **{"from": sender, "from_label": label})

    def reasoning(self, text):
        self.add("reasoning_delta", text=text)

    def text(self, text):
        self.add("text_delta", text=text)

    def call(self, name, input, result=None, error=False):
        self.tools += 1
        tool_id = f"toolu_{self.tools:04d}"
        self.add("tool_use", tool_use_id=tool_id, tool_name=name, input=input)
        if result is not None:
            self.add("tool_result", tool_use_id=tool_id, result=dict(text=result, is_error=error))

    def done(self, text=""):
        self.add("result", result=dict(text=text, is_error=False))
        self.turn = None


def hero_history():
    h = History(minutes_ago=48)
    h.prompt(
        "Public API clients are hammering `/v2/search` and starving everyone else. Add per-tenant rate "
        "limiting in front of the public routes. Limits should come from the tenant's plan, and it has "
        "to hold across every API replica. Split the work up however you like.")
    h.reasoning(
        "The router mounts the public routes under one group, so a middleware there covers them all. "
        "Limits must be shared across replicas, so an in-process limiter is out; Redis is already a "
        "dependency for sessions. A token bucket per tenant, refilled lazily in a Lua script, keeps it "
        "to one round trip per request.")
    h.call("Grep", {"pattern": r"func \w+Middleware", "path": "internal/http"},
           "internal/http/auth.go:31:func AuthMiddleware(next http.Handler) http.Handler {\n"
           "internal/http/log.go:18:func LogMiddleware(next http.Handler) http.Handler {")
    h.call("Read", {"file_path": "internal/http/router.go"}, "…")
    h.call("Read", {"file_path": "internal/tenant/plan.go"}, "…")
    h.call("Bash", {"command": "go test ./internal/http/... ./internal/tenant/...",
                    "description": "Run the HTTP and tenant tests"},
           "ok  \tatlas/internal/http\t0.412s\nok  \tatlas/internal/tenant\t0.087s")
    h.text(
        "The public routes all pass through `AuthMiddleware`, which already resolves the tenant, so the "
        "limiter can sit right after it. I'll split this three ways:\n\n"
        "1. **Survey** how the existing middleware orders auth, logging, and metrics.\n"
        "2. **Implement** a Redis token bucket keyed by tenant, with limits from `Plan`.\n"
        "3. **Review** the diff once both land.\n")
    h.call("mcp__ox__create_session", {"title": "Survey existing middleware", "name": "survey",
                                        "prompt": "Map the middleware chain on the public router."}, "Started.")
    h.call("mcp__ox__create_session", {"title": "Implement token bucket store", "name": "bucket",
                                        "prompt": "Implement a Redis-backed token bucket keyed by tenant."},
           "Started.")
    h.done("Two sessions are on it. I'll pick up their reports as they arrive.")

    h.message("Sv3kD7mQa2x", "Survey existing middleware",
              "The chain is `Recover → Log → Auth → Metrics → handler`. Metrics records the status code, so "
              "a limiter placed after Auth and before Metrics counts 429s per route for free.")
    h.message("Bk8nT4wLe6c", "Implement token bucket store",
              "`internal/ratelimit` is in, with a Lua script that refills and takes a token in one call. "
              "Tests pass against a real Redis, including 64 goroutines racing one tenant.")
    h.reasoning("Both reports line up: mount the limiter between Auth and Metrics, then wire the plans in.")
    h.call("Edit", {"file_path": "internal/http/router.go", "old_string": "…", "new_string": "…"}, "Updated.")
    h.call("Edit", {"file_path": "internal/tenant/plan.go", "old_string": "…", "new_string": "…"}, "Updated.")
    h.call("Bash", {"command": "go test -race ./...", "description": "Run every test with the race detector"},
           "ok  \tatlas/internal/http\t1.208s\nok  \tatlas/internal/ratelimit\t2.940s\n"
           "ok  \tatlas/internal/tenant\t0.091s")
    h.call("mcp__ox__create_session", {"title": "Review rate limiter diff", "name": "review",
                                        "prompt": "Review the rate limiting change."}, "Started.")
    h.text(
        "## Per-tenant rate limiting\n\n"
        "Every public route now passes through `ratelimit.Middleware`, between auth and metrics. Each "
        "tenant gets a token bucket in Redis, so the limit holds across all replicas.\n\n"
        "| Plan | Requests / min | Burst |\n"
        "| --- | ---: | ---: |\n"
        "| Free | 60 | 20 |\n"
        "| Team | 600 | 100 |\n"
        "| Enterprise | 6,000 | 1,000 |\n\n"
        "```go\n"
        "func Middleware(b *Bucket) func(http.Handler) http.Handler {\n"
        "\treturn func(next http.Handler) http.Handler {\n"
        "\t\treturn http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {\n"
        "\t\t\tt := tenant.From(r.Context())\n"
        "\t\t\tif wait, ok := b.Take(r.Context(), t.ID, t.Plan.Limit()); !ok {\n"
        "\t\t\t\tw.Header().Set(\"Retry-After\", seconds(wait))\n"
        "\t\t\t\thttp.Error(w, \"rate limited\", http.StatusTooManyRequests)\n"
        "\t\t\t\treturn\n"
        "\t\t\t}\n"
        "\t\t\tnext.ServeHTTP(w, r)\n"
        "\t\t})\n"
        "\t}\n"
        "}\n"
        "```\n\n"
        "- A rejected request gets `429` with `Retry-After`, and Metrics counts it per route.\n"
        "- If Redis is unreachable, the limiter **fails open** and logs once a minute.\n"
        "- All tests pass with `-race`; the review session is reading the diff now.\n")
    h.done()

    h.prompt("Nice. Load test it against staging with 50 tenants on the Free plan before we merge.")
    h.reasoning("k6 can spread virtual users across tenant keys; 50 tenants at twice their limit should "
                "show flat 429s per tenant and no cross-tenant starvation.")
    h.call("Read", {"file_path": "loadtest/search.js"}, "…")
    h.call("Bash", {"command": "k6 run -e TENANTS=50 -e RATE=120 loadtest/search.js",
                    "description": "Load test /v2/search with 50 Free tenants"})
    return h.entries


def short_history(prompt, reply, minutes_ago, running=False):
    h = History(minutes_ago)
    h.prompt(prompt)
    h.text(reply)
    if not running:
        h.done()
    return h.entries


# The workspaces and their sessions. Each session's children follow it, and
# the sidebar lists top-level sessions newest first.

HERO = "Wq7vN2kLx4a"

WORKSPACES = [
    ("atlas", 9000, [
        dict(id="Rt5mB8cJy2e", label="Release checklist for v2.4", state="idle", ago=1440, pinned=True, unread=12),
        dict(id="Hc3pX9fTq6u", label="Fix flaky TestWebhookRetry", state="parked", ago=300, unread=5),
        dict(id="Ly8dK2wNs5r", label="Investigate p99 latency regression", state="background", ago=120),
        dict(id=HERO, label="Add per-tenant rate limiting to the public API", state="running", ago=48,
             model="claude-opus-5-5", effort="high", permission_mode="auto", children=[
                 dict(id="Sv3kD7mQa2x", label="Survey existing middleware", state="idle", ago=44),
                 dict(id="Bk8nT4wLe6c", label="Implement token bucket store", state="running", ago=43, children=[
                     dict(id="Pq4sZ7vEa1m", label="Write Redis integration tests for the token bucket store, covering refill timing, burst limits, and failover to a replica", state="idle", ago=38),
                     dict(id="Ux6gR3hWb9n", label="Benchmark Lua refill script", state="running", ago=31),
                 ]),
                 dict(id="Fj2tY5cMk8p", label="Review rate limiter diff", state="requires_action", ago=6),
             ]),
    ]),
    ("lumen-ios", 7000, [
        dict(id="Mz1aQ6dPr3t", label="Crash in PhotoPicker on iOS 26", state="parked", ago=2900),
        dict(id="Ng9kV4xLc7w", label="Snapshot tests for dark mode", state="idle", ago=210, children=[
            dict(id="Bv5hT2jSe8y", label="Record reference images", state="parked", ago=200),
        ]),
        dict(id="Kd7rW1mYu4i", label="Migrate Settings to Observation", state="requires_action", ago=25),
    ]),
    ("harbor", 5000, [
        dict(id="Ae3nF8pGo2s", label="Rotate staging database credentials", state="parked", ago=4000),
        dict(id="Ty4cH9qZd6f", label="Move CI to arm64 runners", state="running", ago=15, harness="ur",
             model="z-ai/glm-5.3-flash", children=[
                 dict(id="Gs8wL3vXj1k", label="Update the build matrix", state="idle", ago=12, harness="ur",
                      model="z-ai/glm-5.3-flash"),
             ]),
    ]),
    ("field-guide", 3000, [
        dict(id="Oi6bJ5eRn9h", label="Rewrite the quickstart", state="idle", ago=90, unread=8),
    ]),
]

APPROVALS = {
    "Fj2tY5cMk8p": ("Bash", {"command": "git diff main -- internal/ratelimit internal/http",
                             "description": "Show the rate limiting diff"}),
    "Kd7rW1mYu4i": ("Edit", {"file_path": "Lumen/Settings/SettingsModel.swift", "old_string": "…",
                             "new_string": "…"}),
}

FILES = {
    "": [("cmd", True), ("internal", True), ("loadtest", True), ("go.mod", False), ("README.md", False)],
    "internal": [("http", True), ("ratelimit", True), ("tenant", True)],
    "internal/ratelimit": [("bucket.go", False), ("bucket_test.go", False), ("refill.lua", False)],
}


def build_fixture():
    workspaces, sessions = [], {}
    for name, ago, tops in WORKSPACES:
        path = f"{HOME}/{name}"
        listed = []

        def add(spec, parent=None):
            entry: dict = dict(session_id=spec["id"], label=spec["label"], harness=spec.get("harness", "claude"),
                         created_at=stamp(spec["ago"]), directory=path, state=spec["state"])
            if parent:
                entry["child"] = dict(parent_id=parent, name=spec["id"].lower(), title=spec["label"])
            if spec.get("unread"):
                entry["unread"] = spec["unread"]
            if spec.get("pinned"):
                entry["pinned"] = True
            listed.append(entry)
            sessions[spec["id"]] = spec
            for child in spec.get("children", []):
                child.setdefault("harness", spec.get("harness", "claude"))
                add(child, spec["id"])

        for spec in tops:
            add(spec)
        listed.sort(key=lambda s: s["created_at"])
        workspaces.append(dict(workspace_id=f"ws-{name}", path=path, created_at=stamp(ago), sessions=listed))
    return dict(workspaces=workspaces), sessions


LISTING, SESSIONS = build_fixture()

EFFORTS = [dict(id=e, name=e.title() if e != "xhigh" else "XHigh") for e in ["low", "medium", "high", "xhigh", "max"]]
CATALOG = dict(
    harnesses=dict(
        claude=dict(models=[
            dict(id="claude-opus-5-5", name="Opus 5.5", efforts=EFFORTS),
            dict(id="claude-sonnet-5-5", name="Sonnet 5.5", efforts=EFFORTS),
            dict(id="claude-haiku-5-5", name="Haiku 5.5", efforts=EFFORTS),
        ], skills=True),
        ur=dict(models=[
            dict(id="z-ai/glm-5.3-flash", name="GLM 5.3 Flash",
                 efforts=[dict(id="low", name="Low"), dict(id="high", name="High")]),
        ], skills=False),
    ),
    permission_modes=[dict(id="manual", name="Manual"), dict(id="auto", name="Auto"), dict(id="yolo", name="YOLO")],
    defaults=dict(harness="claude", model="claude-opus-5-5", effort="high", permission_mode="auto"),
    ox_tools=dict(server="ox", names=[
        "list_models", "list_sessions", "send_message", "read_session", "archive_session", "unarchive_session",
        "create_session", "create_top_level_session",
    ]),
)


def session_get(session_id):
    spec = SESSIONS[session_id]
    if session_id == HERO:
        history = hero_history()
    else:
        history = short_history(
            spec["label"] + ".",
            "On it. I'll report back once I have something concrete.",
            spec["ago"], running=spec["state"] in ("running", "requires_action"))
    approvals = []
    if session_id in APPROVALS:
        tool, input = APPROVALS[session_id]
        history.append(dict(type="tool_use", tool_use_id="toolu_wait", tool_name=tool, input=input,
                            time=stamp(0)))
        approvals.append(dict(request_id=f"req-{session_id}", request=dict(
            subtype="can_use_tool", tool_name=tool, input=input, tool_use_id="toolu_wait")))
    model = spec.get("model", "claude-sonnet-5-5")
    return dict(model=model, effort=spec.get("effort", "medium" if model.startswith("claude") else "high"),
                permission_mode=spec.get("permission_mode", "manual"), state=spec["state"],
                queued=[], approvals=approvals, history=history)


class MethodNotFound(Exception):
    pass


def answer(method, params):
    match method:
        case "workspace/list":
            return LISTING
        case "harness/list":
            return CATALOG
        case "skill/list":
            return dict(skills=[dict(name="review", description="Review the current diff."),
                                dict(name="release", description="Cut a release.", argument_hint="<version>")])
        case "iphone/pairing":
            return {}
        case "workspace/get":
            return dict(repository=True)
        case "session/get":
            return session_get(params["session_id"])
        case "session/list_folder":
            entries = FILES.get(params.get("path", ""), [])
            return dict(entries=[dict(name=n, folder=f) for n, f in entries])
        case "session/read_file":
            return dict(text="// Synthetic file.\n")
        case _:
            raise MethodNotFound(method)


class Handler(socketserver.StreamRequestHandler):
    def handle(self):
        for line in self.rfile:
            try:
                request = json.loads(line)
            except json.JSONDecodeError:
                continue
            if "id" not in request:
                continue
            try:
                reply: dict = dict(result=answer(request["method"], request.get("params") or {}))
            except KeyError as e:
                reply = dict(error=dict(code=-32001, message=f"not found: {e}"))
            except MethodNotFound:
                reply = dict(error=dict(code=-32601, message="Method not found"))
            reply.update(jsonrpc="2.0", id=request["id"])
            self.wfile.write((json.dumps(reply) + "\n").encode())
            self.wfile.flush()


class UnixServer(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True


def serve(state):
    """Starts the stand-in oxd and returns its socket path."""
    path = str(state / "oxd.sock")
    threading.Thread(target=UnixServer(path, Handler).serve_forever, daemon=True).start()
    return path


@contextlib.contextmanager
def paired(socket_path):
    """Serves the stand-in oxd at socket_path to the iPhone app and yields the pairing code that reaches it."""
    front = subprocess.Popen(["go", "run", "./cmd/pairfront", socket_path], cwd=ROOT, stdout=subprocess.PIPE,
                             text=True, start_new_session=True)
    try:
        code = front.stdout.readline().strip()
        if not code:
            raise RuntimeError("pairfront did not start")
        yield code
    finally:
        # go run's child holds the port, so the signal goes to both.
        os.killpg(front.pid, signal.SIGTERM)
        front.wait()


def run(*args, **kwargs):
    return subprocess.run(args, check=True, **kwargs)


def window_id(pid):
    """The on-screen window ID of process pid's main window, or None."""
    script = f"""
        ObjC.import('CoreGraphics');
        const list = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(
            $.kCGWindowListOptionOnScreenOnly | $.kCGWindowListExcludeDesktopElements, 0)));
        const w = list.filter(w => w.kCGWindowOwnerPID === {pid} && w.kCGWindowLayer === 0)
            .sort((a, b) => b.kCGWindowBounds.Height - a.kCGWindowBounds.Height)[0];
        w ? String(w.kCGWindowNumber) : '';
    """
    out = subprocess.run(["osascript", "-l", "JavaScript", "-e", script], capture_output=True, text=True)
    return int(out.stdout) if out.stdout.strip() else None


def activate(pid):
    script = f"ObjC.import('AppKit'); $.NSRunningApplication.runningApplicationWithProcessIdentifier({pid})" \
             ".activateWithOptions($.NSApplicationActivateAllWindows)"
    subprocess.run(["osascript", "-l", "JavaScript", "-e", script], capture_output=True)


def mac(state, args):
    run("make", "build-mac", cwd=ROOT)
    socket_path = serve(state)
    width, height = MAC_WINDOW
    frame = f"120 80 {width} {height} 0 0 {width + 240} {height + 160} "
    split = (f'("0.000000, 0.000000, {MAC_SIDEBAR}.000000, {height}.000000, NO, NO", '
             f'"{MAC_SIDEBAR}.000000, 0.000000, {width - MAC_SIDEBAR}.000000, {height}.000000, NO, NO")')
    # Ox.app saves its window frame to the defaults the installed Ox.app
    # shares, so they are put back once the capture is done.
    saved = state / "defaults.plist"
    run("defaults", "export", iphone.BUNDLE_ID, str(saved))
    app = subprocess.Popen([
        str(MAC_APP / "Contents" / "MacOS" / "Ox"), "--socket", socket_path, "-select", HERO,
        "-NSWindow Frame main", frame, "-NSSplitView Subview Frames main, SidebarNavigationSplitView", split,
        "-ApplePersistenceIgnoreState", "YES",
    ])
    try:
        deadline = time.monotonic() + 20
        while (window := window_id(app.pid)) is None:
            if time.monotonic() > deadline:
                raise RuntimeError("Ox.app showed no window")
            time.sleep(0.5)
        activate(app.pid)
        time.sleep(args.settle)
        out = OUT / "mac.png"
        run("screencapture", "-x", "-o", f"-l{window}", str(out))
        print(out)
    finally:
        app.terminate()
        app.wait()
        run("defaults", "import", iphone.BUNDLE_ID, str(saved))


def ios(state, args):
    run("make", "build-ios", cwd=ROOT)
    sim = args.simulator_id
    subprocess.run(["xcrun", "simctl", "boot", sim], capture_output=True)
    run("xcrun", "simctl", "bootstatus", sim, "-b", stdout=subprocess.DEVNULL)
    run("xcrun", "simctl", "install", sim, str(iphone.IOS_APP))
    run("xcrun", "simctl", "status_bar", sim, "override", "--time", "9:41", "--dataNetwork", "wifi",
        "--wifiBars", "3", "--cellularBars", "4", "--batteryState", "discharging", "--batteryLevel", "100")
    subprocess.run(["xcrun", "simctl", "terminate", sim, iphone.BUNDLE_ID], capture_output=True)
    appearance = subprocess.run(["xcrun", "simctl", "ui", sim, "appearance"], capture_output=True, text=True)
    run("xcrun", "simctl", "ui", sim, "appearance", "dark")
    try:
        with paired(serve(state)) as code:
            run("xcrun", "simctl", "launch", sim, iphone.BUNDLE_ID, "-pairing", code, "-select", HERO,
                stdout=subprocess.DEVNULL)
            time.sleep(args.settle)
            out = OUT / "ios.png"
            run("xcrun", "simctl", "io", sim, "screenshot", str(out), stdout=subprocess.DEVNULL)
            print(out)
    finally:
        subprocess.run(["xcrun", "simctl", "terminate", sim, iphone.BUNDLE_ID], capture_output=True)
        subprocess.run(["xcrun", "simctl", "status_bar", sim, "clear"], capture_output=True)
        if appearance.stdout.strip() in ("light", "dark"):
            run("xcrun", "simctl", "ui", sim, "appearance", appearance.stdout.strip())


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--settle", type=float, default=4, help="seconds to let the app load before capturing")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("mac", help="capture Ox.app's window")
    phone = commands.add_parser("ios", help="capture the iPhone Simulator")
    phone.add_argument("simulator_id", help="an iPhone ID from xcrun simctl list devices")
    commands.add_parser("serve", help="serve the fixture until interrupted")
    args = parser.parse_args()
    OUT.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="ox-hero.", dir="/tmp") as tmp:
        state = Path(tmp)
        if args.command == "mac":
            mac(state, args)
        elif args.command == "ios":
            ios(state, args)
        else:
            socket_path = serve(state)
            with paired(socket_path) as code:
                print(f"Ox.app: {MAC_APP}/Contents/MacOS/Ox --socket {socket_path} -select {HERO}")
                print(f"iPhone: -pairing '{code}' -select {HERO}")
                try:
                    threading.Event().wait()
                except KeyboardInterrupt:
                    pass


if __name__ == "__main__":
    main()
