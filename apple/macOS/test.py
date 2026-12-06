#!/usr/bin/env python3
"""Run the Mac UI tests.

Builds oxd, ur, and Ox.app, copies Ox.app under its own bundle ID so the tests
never touch the installed Ox or its settings, and serves the tests over HTTP on
127.0.0.1:

- POST /oxd starts a disposable oxd from a fixture spec and returns its socket,
  workspaces, and sessions. DELETE /oxd/<id> stops it and removes its files.
- POST /oxd/<id>/call sends one JSON-RPC request to that oxd.
- POST /oxd/<id>/stop and /oxd/<id>/start stop and restart that oxd.
- POST /v1/chat/completions stands in for OpenRouter. Each Ur turn posts there,
  and the reply follows the turn's last prompt (see Script).

A session runs Ur unless its spec names the fake harness, internal/fake, whose
prompts are documented in internal/fake/fake.go.

The UI test runner is sandboxed and cannot reach a Unix socket or start
processes, so everything outside the app goes through this server.
"""

import argparse
import fcntl
import json
import os
from pathlib import Path
import re
import shutil
import signal
import socket
import socketserver
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

APPLE = Path(__file__).resolve().parents[1]
REPO = APPLE.parent
TEST_APP = APPLE / "build" / "OxUITest.app"
BUNDLE_ID = "com.kkestell.ox.uitest"
LSREGISTER = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
MODELS = [
    dict(id="test-model", name="Test Model"),
    dict(id="other-model", name="Other Model"),
    dict(id="deep-model", name="Deep Model", efforts=[dict(id="low", name="Low"), dict(id="high", name="High")]),
]


def rpc(sock, method, **params):
    """Sends one request to the oxd at socket sock and returns its result."""
    request = dict(jsonrpc="2.0", id=1, method=method, params=params)
    with socket.socket(socket.AF_UNIX) as connection:
        connection.settimeout(10)
        connection.connect(str(sock))
        connection.sendall((json.dumps(request) + "\n").encode())
        with connection.makefile() as messages:
            for line in messages:
                reply = json.loads(line)
                if reply.get("id") == 1:
                    if "error" in reply:
                        raise RuntimeError(f"{method}: {reply['error']['message']}")
                    return reply["result"]
    raise RuntimeError(f"oxd closed before answering {method}")


def wait_until(check, what, timeout=20):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        value = check()
        if value:
            return value
        time.sleep(0.05)
    raise RuntimeError(f"timed out waiting for {what}")


class Daemon:
    """A disposable oxd with its own configuration, database, and workspaces."""

    def __init__(self, endpoint):
        self.root = Path(tempfile.mkdtemp(prefix="oxui.", dir="/tmp"))
        self.socket = self.root / "oxd.sock"
        self.endpoint = endpoint
        self.log = self.root / "oxd.log"
        self.process = None

    def setup(self, spec):
        config = dict(
            harnesses={"ur": {"models": MODELS}},
            defaults=dict(harness="ur", model="test-model", permission_mode="manual"),
            titling=dict(harness="ur", model="test-model"),
            max_child_depth=2, auto_park_minutes=0,
        )
        if any(s.get("harness") == "fake" for s in spec.get("sessions", [])):
            config["harnesses"]["fake"] = {"models": MODELS[:1]}
        if spec.get("claude"):
            config["harnesses"]["claude"] = {"command": "claude", "models": [dict(id="haiku", name="Haiku")]}
        if spec.get("iphone"):
            with socket.socket() as reserved:
                reserved.bind(("127.0.0.1", 0))
                config["iphone_port"] = reserved.getsockname()[1]
        config.update(spec.get("config", {}))
        (self.root / "config.json").write_text(json.dumps(config))
        skills = self.root / "xdg-config" / "ox" / "skills"
        for skill in spec.get("skills", []):
            folder = skills / skill["name"]
            folder.mkdir(parents=True)
            front = [f"name: {skill['name']}", f"description: {skill['description']}"]
            (folder / "SKILL.md").write_text("---\n" + "\n".join(front) + "\n---\n\nDo it.\n")
        self.start()
        self.workspaces = {}
        for workspace in spec.get("workspaces", []):
            path = self.root / "workspaces" / workspace["name"]
            path.mkdir(parents=True)
            for name, text in workspace.get("files", {}).items():
                file = path / name
                file.parent.mkdir(parents=True, exist_ok=True)
                file.write_text(text)
            git = workspace.get("git")
            if git:
                steps = [["init", "-q", "-b", "main"]]
                if git != "empty":
                    steps += [["add", "-A"], ["-c", "user.name=Ox", "-c", "user.email=ox@example.com",
                                              "commit", "-q", "--allow-empty", "-m", "Start"]]
                for args in steps:
                    subprocess.run(["git", *args], cwd=path, check=True)
            if workspace.get("unregistered"):
                self.workspaces[workspace["name"]] = dict(id="", path=str(path))
                continue
            created = rpc(self.socket, "workspace/create", path=str(path))
            self.workspaces[workspace["name"]] = dict(id=created["workspace_id"], path=str(path))
        self.sessions = [self.add_session(s) for s in spec.get("sessions", [])]

    def start(self):
        env = dict(os.environ, OPENROUTER_API_KEY="stand-in", XDG_CONFIG_HOME=str(self.root / "xdg-config"))
        log = open(self.log, "a")
        self.process = subprocess.Popen([
            str(REPO / "bin" / "oxd"), f"-config={self.root / 'config.json'}", f"-socket={self.socket}",
            f"-db={self.root / 'ox.db'}", f"-ur={self.root / 'ur'}", f"-worktrees={self.root / 'worktrees'}",
            f"-plugin={self.root / 'plugin'}", "-openrouter-key-env", f"-ur-endpoint={self.endpoint}", "-fake",
        ], env=env, stdout=log, stderr=log, start_new_session=True)

        def answers():
            try:
                rpc(self.socket, "workspace/list")
                return True
            except OSError:
                if self.process.poll() is not None:
                    raise RuntimeError(f"oxd exited: {self.log.read_text()[-2000:]}")
                return False
        wait_until(answers, "oxd to answer", 60)

    def add_session(self, want):
        workspace = self.workspaces[want["workspace"]]
        created = rpc(self.socket, "session/create", workspace_id=workspace["id"],
                      harness=want.get("harness", "ur"), model=want.get("model", "test-model"), effort="",
                      permission_mode=want.get("permission_mode", "manual"), worktree=want.get("worktree", False),
                      text=want["prompt"])
        id = created["session_id"]
        self.wait_idle(id)
        if want.get("title_wait", True):
            wait_until(lambda: self.label(id) != id[:8] and self.label(id).startswith("Titled"), "the title")
        if want.get("dirty"):
            (Path(self.listing()[id]["directory"]) / "untracked.txt").write_text("work\n")
        if want.get("pinned"):
            rpc(self.socket, "session/pin", session_id=id)
        if want.get("archived"):
            rpc(self.socket, "session/archive", session_id=id)
        return dict(id=id, label=self.label(id), workspace=want["workspace"])

    def listing(self):
        return {s["session_id"]: s for w in rpc(self.socket, "workspace/list")["workspaces"] for s in w["sessions"]}

    def label(self, id):
        return self.listing()[id]["label"]

    def wait_idle(self, id):
        # A session parks only when told to, so a turn that ended leaves it
        # idle, and one that asks for approval waits on the user.
        wait_until(lambda: self.listing()[id]["state"] in ("idle", "requires_action"),
                   f"session {id} to go idle", 30)

    def stop_process(self):
        if self.process and self.process.poll() is None:
            os.killpg(self.process.pid, signal.SIGTERM)
            try:
                self.process.wait(10)
            except subprocess.TimeoutExpired:
                os.killpg(self.process.pid, signal.SIGKILL)
                self.process.wait()

    def close(self):
        self.stop_process()
        shutil.rmtree(self.root, ignore_errors=True)

    def describe(self, id):
        return dict(id=id, socket=str(self.socket), root=str(self.root), workspaces=self.workspaces,
                    sessions=self.sessions)


class Script:
    """The stand-in model's replies, chosen by the turn's last prompt.

    - "reason <text>": reasoning, then a reply.
    - "shell <command>": a shell call; the next request, with its result, gets a reply.
    - "shells <word>...": one shell call per word, all in one response, each running "echo <word>".
    - "slow" or "slow <seconds>": a reply of numbered paragraphs streamed over 60 seconds, or that many,
      for Stop and prompts sent while working.
    - "quiet": a reply of "Working 0." and then 60 seconds without output, for a turn that works while Ox
      is idle.
    - "mixed <n>": n rounds of a short line, a long paragraph, a code block, and a heading with a list,
      streamed over a few seconds per round, for rows of different heights.
    - "markdown": a reply with a heading, a list, code, and a link.
    - "long" or "long <n>": a reply of 80 numbered lines, or that many.
    - "wide": a reply of 30 paragraphs of about 60 words, whose height depends on the transcript's width.
    - "fail": a refusal, so the turn fails.
    - "child <title>": starts a child session with that title.
    - "message <session ID> <text>": sends that session a message.
    - anything else: "You said: <prompt>".
    A request without tools is a title request, answered "Titled <first words>".
    """

    @staticmethod
    def text(message):
        content = message.get("content")
        if isinstance(content, list):
            return " ".join(part.get("text", "") for part in content if part.get("type") == "text")
        return content or ""

    @classmethod
    def reply(cls, body):
        messages = body["messages"]
        last = messages[-1]
        if not body.get("tools"):
            words = cls.text(last).split()
            return [("text", "Titled " + " ".join(words[:3]))]
        if last["role"] == "tool":
            return [("text", "Finished: " + cls.text(last)[:60])]
        prompt = cls.text(last).strip()
        # A message or report arrives wrapped; its own text is the last line.
        command = prompt.splitlines()[-1].strip() if prompt else ""
        verb, _, rest = command.partition(" ")
        if verb == "reason":
            return [("reasoning", f"Thinking about {rest}."), ("text", "Reasoned.")]
        if verb == "shell":
            return [("call", "shell", {"command": rest})]
        if verb == "shells":
            return [("call", "shell", {"command": f"echo {word}"}) for word in rest.split()]
        if verb == "slow" and (not rest or rest.isdigit()):
            return [("slow", int(rest or 60))]
        if command == "quiet":
            return [("quiet",)]
        if verb == "mixed" and rest.isdigit():
            return [("mixed", int(rest))]
        if command == "markdown":
            return [("text", "# Heading\n\n- first item\n- second item\n\n```\ncode block\n```\n\n"
                             "[a link](https://example.com)")]
        if verb == "long" and (not rest or rest.isdigit()):
            return [("text", "\n\n".join(f"Line {i}." for i in range(1, int(rest or 80) + 1)))]
        if command == "wide":
            words = " ".join(f"word{j}" for j in range(1, 60))
            return [("text", "\n\n".join(f"Paragraph {i}: {words}." for i in range(1, 31)))]
        if command == "fail":
            return [("refuse", "stand-in refused the request")]
        if verb == "child":
            return [("call", "create_session", {"name": "child", "title": rest, "message": "hello from your parent"})]
        if verb == "message":
            to, _, text = rest.partition(" ")
            return [("call", "send_message", {"to": to, "text": text})]
        return [("text", "You said: " + prompt)]


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    daemons = {}
    lock = threading.Lock()
    next_id = 0
    endpoint = ""
    # daemon_type is the Daemon class each fixture starts, which the iPhone
    # tests' runner replaces.
    daemon_type = Daemon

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
            parts = self.path.strip("/").split("/")
            if self.path == "/v1/chat/completions":
                return self.complete(self.body())
            if parts == ["oxd"]:
                spec = self.body()
                with Handler.lock:
                    Handler.next_id += 1
                    id = str(Handler.next_id)
                daemon = Handler.daemon_type(Handler.endpoint)
                try:
                    daemon.setup(spec)
                except Exception:
                    daemon.close()
                    raise
                Handler.daemons[id] = daemon
                return self.send_json(daemon.describe(id))
            if len(parts) == 3 and parts[0] == "oxd" and parts[2] in ("stop", "start"):
                daemon = Handler.daemons[parts[1]]
                daemon.stop_process() if parts[2] == "stop" else daemon.start()
                return self.send_json({})
            if len(parts) == 3 and parts[0] == "oxd" and parts[2] == "call":
                request = self.body()
                result = rpc(Handler.daemons[parts[1]].socket, request["method"], **request.get("params", {}))
                return self.send_json(dict(result=result))
            self.send_json(dict(error="not found"), 404)
        except Exception as error:  # the test reads the reason
            self.send_json(dict(error=str(error)), 500)

    def do_DELETE(self):
        parts = self.path.strip("/").split("/")
        daemon = Handler.daemons.pop(parts[1], None) if len(parts) == 2 else None
        if daemon:
            daemon.close()
        self.send_json({})

    def complete(self, body):
        steps = Script.reply(body)
        if steps[0][0] == "refuse":
            return self.send_json(dict(error=dict(message=steps[0][1])), 400)
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Connection", "close")
        self.end_headers()
        self.close_connection = True

        def event(delta, finish=None):
            chunk = dict(choices=[dict(delta=delta, finish_reason=finish)])
            self.wfile.write(f"data: {json.dumps(chunk)}\n\n".encode())
            self.wfile.flush()

        try:
            finish = "stop"
            calls = 0
            for step in steps:
                kind = step[0]
                if kind == "text":
                    for piece in split(step[1]):
                        event(dict(content=piece))
                elif kind == "reasoning":
                    event(dict(reasoning_details=[dict(type="reasoning.text", index=0, text=step[1])]))
                elif kind == "call":
                    _, name, arguments = step
                    event(dict(tool_calls=[dict(index=calls, id=f"call_{time.monotonic_ns()}",
                                                function=dict(name=name, arguments=json.dumps(arguments)))]))
                    finish = "tool_calls"
                    calls += 1
                elif kind == "slow":
                    for i in range(step[1] * 2):
                        event(dict(content=f"Working {i}.\n\n"))
                        time.sleep(0.5)
                elif kind == "quiet":
                    event(dict(content="Working 0.\n\n"))
                    time.sleep(60)
                elif kind == "mixed":
                    words = " ".join(f"word{j}" for j in range(1, 90))
                    code = "\n".join(f"let value{j} = {j}" for j in range(1, 14))
                    blocks = [f"Short {{}}.", f"Paragraph {{}}: {words}.", f"```\n{code}\n// block {{}}\n```",
                              "## Heading {}\n\n- one\n- two\n- three"]
                    for i in range(step[1] * 4):
                        text = blocks[i % len(blocks)].format(i) + "\n\n"
                        for piece in split(text):
                            event(dict(content=piece))
                            time.sleep(0.05)
            event({}, finish)
            self.wfile.write(b"data: [DONE]\n\n")
            self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            pass  # Ur stopped the turn


class Server(ThreadingHTTPServer):
    daemon_threads = True

    # HTTPServer looks up the host's name when it binds, which can hang
    # without DNS; the tests reach it by address.
    def server_bind(self):
        socketserver.TCPServer.server_bind(self)
        self.server_name, self.server_port = self.server_address[:2]


def split(text):
    words = text.split(" ")
    return [" ".join(words[i:i + 3]) + (" " if i + 3 < len(words) else "") for i in range(0, len(words), 3)]


def build_test_app():
    subprocess.run(["make", "build-go", "build-mac"], cwd=REPO, check=True)
    shutil.rmtree(TEST_APP, ignore_errors=True)
    shutil.copytree(APPLE / "build" / "Ox.app", TEST_APP, symlinks=True)
    subprocess.run(["/usr/libexec/PlistBuddy", "-c", f"Set CFBundleIdentifier {BUNDLE_ID}",
                    str(TEST_APP / "Contents" / "Info.plist")], check=True)
    subprocess.run(["codesign", "--force", "--deep", "--sign", "-", str(TEST_APP)], check=True,
                   stderr=subprocess.DEVNULL)
    # LaunchServices can register the copy before its bundle ID changes, and
    # XCTest finds the app it launches by the ID LaunchServices holds.
    subprocess.run([LSREGISTER, "-f", str(TEST_APP)], check=True)


# FAILED matches the line XCTest prints when a test fails.
FAILED = re.compile(r"^Test [Cc]ase '.*' failed")


def run_tests(command, env):
    """Run xcodebuild's tests, interrupting them at the first failure.

    Returns xcodebuild's exit status, or 1 once a test has failed. The
    interrupted xcodebuild still writes its result bundle.
    """
    process = subprocess.Popen(command, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    failed = False
    try:
        for line in process.stdout:
            print(line, end="", flush=True)
            if not failed and FAILED.match(line):
                failed = True
                process.send_signal(signal.SIGINT)
        code = process.wait()
    except BaseException:
        # As subprocess.run does, a run stopped from outside kills xcodebuild.
        process.kill()
        process.wait()
        raise
    return 1 if failed else code


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("only", nargs="*", help="tests to run, as Class or Class/testName")
    parser.add_argument("--serve", action="store_true", help="only serve fixtures, for running the tests from Xcode")
    parser.add_argument("--no-build", action="store_true", help="use the existing build")
    args = parser.parse_args()
    # Every Mac run shares OxUITest.app, its bundle ID, and the pointer and
    # keyboard, so one runs at a time. The lock ends with the process.
    lock = open(Path(tempfile.gettempdir()) / "ox-mac-ui-tests.lock", "w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        print("Waiting for another Mac UI test run to finish.", flush=True)
        fcntl.flock(lock, fcntl.LOCK_EX)
    if not args.no_build:
        build_test_app()
    # Leftover test apps from an interrupted run would block XCUITest's launch.
    subprocess.run(["pkill", "-f", str(TEST_APP / "Contents" / "MacOS" / "Ox")], check=False)
    # The test app's own defaults, such as the Settings window's last tab,
    # start empty each run.
    subprocess.run(["defaults", "delete", BUNDLE_ID], check=False, stderr=subprocess.DEVNULL)

    server = Server(("127.0.0.1", 0), Handler)
    host, port = server.server_address
    Handler.endpoint = f"http://{host}:{port}/v1/chat/completions"
    threading.Thread(target=server.serve_forever, daemon=True).start()
    fixtures = f"http://{host}:{port}"
    try:
        if args.serve:
            print(f"Serving fixtures at {fixtures}; set OX_FIXTURES to it in the scheme. Interrupt to stop.")
            threading.Event().wait()
        result = APPLE / "build" / "mac-ui-tests.xcresult"
        shutil.rmtree(result, ignore_errors=True)
        env = dict(os.environ, TEST_RUNNER_OX_FIXTURES=fixtures, TEST_RUNNER_OX_TEST_APP=str(TEST_APP))
        if shutil.which("claude"):
            env["TEST_RUNNER_OX_CLAUDE"] = "1"
        command = ["xcodebuild", "-project", str(APPLE / "Ox.xcodeproj"), "-scheme", "MacUITests",
                   "-destination", "platform=macOS", "-derivedDataPath", str(APPLE / "build" / "mac-ui-tests"),
                   "-resultBundlePath", str(result), "test"]
        command += [f"-only-testing:MacUITests/{name}" for name in args.only]
        code = run_tests(command, env)
        print(f"Results, with a screenshot of each failure: {result}")
        sys.exit(code)
    except KeyboardInterrupt:
        sys.exit(130)
    finally:
        for daemon in list(Handler.daemons.values()):
            daemon.close()
        subprocess.run(["pkill", "-f", str(TEST_APP / "Contents" / "MacOS" / "Ox")], check=False)


if __name__ == "__main__":
    main()
