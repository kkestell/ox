"""Disposable urd processes whose agents reply from a script, and the UI tests' fixture service.

The UI test runners serve it over HTTP on 127.0.0.1:

- POST /urd starts a disposable urd from a fixture spec and returns its socket, workspaces and
  sessions. DELETE /urd/<id> stops it and removes its files.
- POST /urd/<id>/call sends that urd one request.
- POST /urd/<id>/wait-idle waits for a session's turn to end or to ask for approval.
- POST /urd/<id>/commit commits a workspace's changes on a new branch, as from a terminal.
- POST /urd/<id>/stop and /urd/<id>/start stop and restart that urd.

A UI test runner is sandboxed and can't reach a Unix socket or start processes, so everything
outside the app goes through this server.
"""

import contextlib
import fcntl
import json
import os
from pathlib import Path
import shutil
import signal
import socket
import socketserver
import subprocess
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

REPO = Path(__file__).resolve().parents[2]
APPLE = REPO / "apple"
SCRIPTS = REPO / "scripts" / "apple"
TARGET = Path(os.environ.get("CARGO_TARGET_DIR", REPO / "target"))
IOS_BUNDLE_ID = "com.kkestell.ur"
IPHONE = "com.apple.CoreSimulator.SimDeviceType.iPhone-17"


def build_urd():
    subprocess.run(["cargo", "build", "--locked", "-p", "urd", "--target-dir", TARGET], cwd=REPO, check=True)


def responses(sock, type, **fields):
    """Sends urd at sock one request and yields its responses, until urd closes the connection."""
    with socket.socket(socket.AF_UNIX) as connection:
        connection.settimeout(60)
        connection.connect(str(sock))
        connection.sendall((json.dumps(dict(id=1, type=type, **fields)) + "\n").encode())
        with connection.makefile() as lines:
            yield from map(json.loads, lines)


def request(sock, type, **fields):
    """The response of urd at sock to one request."""
    for response in responses(sock, type, **fields):
        if response["type"] == "error":
            raise RuntimeError(f"{type}: {response['message']}")
        return response
    raise RuntimeError(f"urd closed before answering {type}")


def wait_until(check, what, timeout=20):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if value := check():
            return value
        time.sleep(0.05)
    raise RuntimeError(f"timed out waiting for {what}")


def free_port():
    """A TCP port no socket uses now on any address, as urd listens for devices on every address."""
    with socket.create_server(("", 0), family=socket.AF_INET6, dualstack_ipv6=True) as reserved:
        return reserved.getsockname()[1]


def lock_ui_tests(platform):
    """Serializes UI test runs across worktrees until the caller closes the lock or exits."""
    lock = open(Path(tempfile.gettempdir()) / f"ur-{platform.lower()}-ui-tests.lock", "w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        print(f"Waiting for another {platform} UI test run to finish.", flush=True)
        fcntl.flock(lock, fcntl.LOCK_EX)
    return lock


def simulator(name):
    """Boots the named iPhone simulator, creating it if missing, and returns its UDID."""
    listed = json.loads(subprocess.check_output(["xcrun", "simctl", "list", "devices", "-j"]))
    udid = next((d["udid"] for devices in listed["devices"].values() for d in devices
                 if d["name"] == name and d["isAvailable"]), None)
    if udid is None:
        udid = subprocess.check_output(["xcrun", "simctl", "create", name, IPHONE], text=True).strip()
    subprocess.run(["xcrun", "simctl", "bootstatus", udid, "-b"], check=True, stdout=subprocess.DEVNULL)
    return udid


def git(directory, *args):
    subprocess.run(["git", "-c", "user.name=a", "-c", "user.email=a@example.com", "-c", "commit.gpgsign=false", *args],
                   cwd=directory, check=True)


def write_files(directory, files):
    for name, text in files.items():
        file = directory / name
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(text)


def copy_app(destination, bundle_id):
    """Copies apple/build/Ur.app to destination under bundle_id, and signs the copy."""
    shutil.rmtree(destination, ignore_errors=True)
    shutil.copytree(APPLE / "build" / "Ur.app", destination, symlinks=True)
    subprocess.run(["/usr/libexec/PlistBuddy", "-c", f"Set CFBundleIdentifier {bundle_id}",
                    str(destination / "Contents" / "Info.plist")], check=True)
    subprocess.run(["codesign", "--force", "--deep", "--sign", "-", str(destination)], check=True,
                   stderr=subprocess.DEVNULL)


class Fixture:
    """A disposable urd, whose agents, files and state live in a temporary folder."""

    def __init__(self, port=None):
        # Short, since a socket's path is, and resolved, as urd names directories.
        self.root = Path(tempfile.mkdtemp(prefix="ur-ui.", dir="/tmp")).resolve()
        self.state = self.root / "state"
        self.socket = self.state / "urd.sock"
        self.port = port
        self.process = None
        self.workspaces = {}
        self.sessions = []

    def setup(self, spec):
        # urd runs the ur-agent beside it.
        shutil.copy(TARGET / "debug" / "urd", self.root / "urd")
        shutil.copy(SCRIPTS / "agent.py", self.root / "ur-agent")
        (self.root / "turns.json").write_text(json.dumps(spec.get("turns", {})))
        for workspace in spec.get("workspaces", []):
            path = self.root / "work" / workspace["name"]
            path.mkdir(parents=True)
            # A workspace with files committed is a Git repository, whose others are changes.
            if committed := workspace.get("committed"):
                write_files(path, committed)
                git(path, "init", "--quiet", "--initial-branch=main")
                git(path, "add", "--all")
                git(path, "commit", "--quiet", "--message=Begin")
            write_files(path, workspace.get("files", {}))
            self.workspaces[workspace["name"]] = dict(id=str(path))
        # The Mac app keeps its workspaces beside the socket.
        (self.state / "app").mkdir(parents=True)
        kept = [dict(path=workspace["id"]) for workspace in self.workspaces.values()]
        (self.state / "app" / "workspaces.json").write_text(json.dumps(kept))
        self.start()
        for session in spec.get("sessions", []):
            id = self.start_session(session["workspace"], session["prompt"], session.get("mode", "manual"))
            self.wait_idle(id)
            self.sessions.append(dict(id=str(id), workspace=session["workspace"]))

    def start(self):
        env = dict(HOME=str(self.root), PATH=f"{self.root}:/usr/bin:/bin", UR_STATE_DIR=str(self.state),
                   UR_DATA_DIR=str(self.root / "data"))
        remote = [] if self.port is None else ["--remote-port", str(self.port)]
        with open(self.root / "urd.log", "a") as log:
            self.process = subprocess.Popen([self.root / "urd", *remote], env=env, stdin=subprocess.DEVNULL,
                                            stdout=log, stderr=log, start_new_session=True)

        def answers():
            if self.process.poll() is not None:
                raise RuntimeError(f"urd exited: {(self.root / 'urd.log').read_text()[-2000:]}")
            try:
                return request(self.socket, "list_harnesses")
            except OSError:
                return None

        wait_until(answers, "urd to answer")

    def stop(self):
        if self.process and self.process.poll() is None:
            self.process.send_signal(signal.SIGTERM)
            try:
                self.process.wait(10)
            except subprocess.TimeoutExpired:
                os.killpg(self.process.pid, signal.SIGKILL)
                self.process.wait()

    def close(self):
        self.stop()
        shutil.rmtree(self.root, ignore_errors=True)

    def start_session(self, workspace, prompt, mode):
        started = request(self.socket, "start_session", directory=self.workspaces[workspace]["id"], harness="ur",
                          settings={}, mode=mode, text=prompt, images=[])
        return started["session"]

    def listing(self):
        """Every session as urd tells of it, by its ID."""
        sessions = {}
        for response in responses(self.socket, "watch_sessions"):
            if response["type"] == "snapshot_end":
                return sessions
            if response["type"] == "session":
                sessions[response["session"]["id"]] = response["session"]
        raise RuntimeError("urd closed before listing its sessions")

    def wait_idle(self, id, timeout=60):
        """Waits until the session is idle or asks for approval, and returns which."""
        def check():
            session = self.listing()[id]
            if session["asking"]:
                return "asking"
            return "idle" if session["state"] == "Ready" else None

        return wait_until(check, f"session {id} to go idle", timeout)

    def pairing(self, host, port):
        """The code that pairs a device with this urd, with host and port in place of the Mac's."""
        code = urlsplit(request(self.socket, "read_pairing")["code"])
        return code._replace(netloc=f"{host}:{port}").geturl()

    def describe(self, id):
        return dict(id=id, socket=str(self.socket), workspaces=self.workspaces, sessions=self.sessions)


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    fixtures = {}
    lock = threading.Lock()
    next_id = 0
    make = Fixture

    def log_message(self, format, *args):
        pass

    def body(self):
        length = int(self.headers.get("Content-Length") or 0)
        return json.loads(self.rfile.read(length) or b"{}")

    def send_json(self, value, status=200):
        data = json.dumps(value).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        try:
            self.send_json(self.answer(self.path.strip("/").split("/"), self.body()))
        except Exception as error:  # the test reads the reason
            self.send_json(dict(error=str(error)), 500)

    def answer(self, parts, body):
        match parts:
            case ["urd"]:
                with Handler.lock:
                    Handler.next_id += 1
                    id = str(Handler.next_id)
                fixture = Handler.make()
                try:
                    fixture.setup(body)
                except Exception:
                    fixture.close()
                    raise
                Handler.fixtures[id] = fixture
                return fixture.describe(id)
            case ["urd", id, "stop"]:
                Handler.fixtures[id].stop()
                return {}
            case ["urd", id, "start"]:
                Handler.fixtures[id].start()
                return {}
            case ["urd", id, "wait-idle"]:
                return dict(state=Handler.fixtures[id].wait_idle(body["session"]))
            case ["urd", id, "commit"]:
                path = Handler.fixtures[id].workspaces[body["workspace"]]["id"]
                git(path, "switch", "--quiet", "--create", "fix")
                git(path, "add", "--all")
                git(path, "commit", "--quiet", "--message=Fix")
                return {}
            case ["urd", id, "call"]:
                return request(Handler.fixtures[id].socket, **body)
        raise RuntimeError("not found")

    def do_DELETE(self):
        fixture = Handler.fixtures.pop(self.path.strip("/").split("/")[-1], None)
        if fixture:
            fixture.close()
        self.send_json({})


class Server(ThreadingHTTPServer):
    daemon_threads = True

    # HTTPServer looks up the host's name when it binds, which can hang without DNS. The tests reach
    # it by address.
    def server_bind(self):
        socketserver.TCPServer.server_bind(self)
        self.server_name, self.server_port = self.server_address[:2]


@contextlib.contextmanager
def serve(make=Fixture):
    """Serves the fixtures that make makes on 127.0.0.1, yields the service's URL, and closes every
    fixture on exit."""
    server = Server(("127.0.0.1", 0), Handler)
    host, port = server.server_address
    Handler.make = make
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        yield f"http://{host}:{port}"
    finally:
        for fixture in list(Handler.fixtures.values()):
            fixture.close()
