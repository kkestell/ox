"""Disposable oxd processes and the UI tests' fixture service.

The UI test runners serve the tests over HTTP on 127.0.0.1:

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

import contextlib
import json
import os
from pathlib import Path
import re
import shutil
import signal
import socket
import socketserver
import subprocess
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

APPLE = Path(__file__).resolve().parent
REPO = APPLE.parent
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


def config(models):
    """An oxd configuration whose Ur offers models, with the first as every default."""
    return dict(
        harnesses={"ur": {"models": models}},
        defaults=dict(harness="ur", model=models[0]["id"], permission_mode="manual"),
        titling=dict(harness="ur", model=models[0]["id"]),
        max_child_depth=2, auto_park_minutes=0,
    )


def copy_app(destination, bundle_ids):
    """Copies apple/build/Ox.app to destination, gives each bundle path in bundle_ids its bundle ID, and
    signs the copy."""
    shutil.rmtree(destination, ignore_errors=True)
    shutil.copytree(APPLE / "build" / "Ox.app", destination, symlinks=True)
    for bundle, bundle_id in bundle_ids.items():
        subprocess.run(["/usr/libexec/PlistBuddy", "-c", f"Set CFBundleIdentifier {bundle_id}",
                        str(bundle / "Contents" / "Info.plist")], check=True)
    subprocess.run(["codesign", "--force", "--deep", "--sign", "-", str(destination)], check=True,
                   stderr=subprocess.DEVNULL)


class Oxd:
    """A disposable oxd, run from binary, whose configuration, database, and state live in a temporary
    folder named with prefix. args gives oxd's further arguments, given that folder."""

    def __init__(self, binary, prefix, args):
        self.binary = binary
        self.root = Path(tempfile.mkdtemp(prefix=prefix, dir="/tmp"))
        self.args = args(self.root)
        self.socket = self.root / "oxd.sock"
        self.log = self.root / "oxd.log"
        self.process = None

    def write_config(self, config):
        (self.root / "config.json").write_text(json.dumps(config))

    def start(self):
        root = self.root
        env = dict(os.environ, OPENROUTER_API_KEY="stand-in", XDG_CONFIG_HOME=str(root / "xdg-config"))
        with open(self.log, "a") as log:
            self.process = subprocess.Popen([
                str(self.binary), f"-config={root / 'config.json'}", f"-socket={self.socket}",
                f"-db={root / 'ox.db'}", f"-ur={root / 'ur'}", f"-worktrees={root / 'worktrees'}",
                f"-plugin={root / 'plugin'}", "-openrouter-key-env", *self.args,
            ], env=env, stdin=subprocess.DEVNULL, stdout=log, stderr=log, start_new_session=True)

        def answers():
            try:
                rpc(self.socket, "workspace/list")
                return True
            except OSError:
                if self.process.poll() is not None:
                    raise RuntimeError(f"oxd exited: {self.log.read_text()[-2000:]}")
                return False
        try:
            wait_until(answers, "oxd to answer", 60)
        except Exception:
            self.stop_process()
            raise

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


class Fixture(Oxd):
    """A fixture's oxd, built from its spec, running Ur against the stand-in model at endpoint."""

    def __init__(self, endpoint):
        super().__init__(REPO / "bin" / "oxd", "oxui.", lambda root: [f"-ur-endpoint={endpoint}", "-fake"])

    def setup(self, spec):
        settings = config(MODELS)
        if any(s.get("harness") == "fake" for s in spec.get("sessions", [])):
            settings["harnesses"]["fake"] = {"models": MODELS[:1]}
        if spec.get("claude"):
            settings["harnesses"]["claude"] = {"command": "claude", "models": [dict(id="haiku", name="Haiku")]}
        if spec.get("iphone"):
            with socket.socket() as reserved:
                reserved.bind(("127.0.0.1", 0))
                settings["iphone_port"] = reserved.getsockname()[1]
        settings.update(spec.get("config", {}))
        self.write_config(settings)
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

    def add_session(self, want):
        workspace = self.workspaces[want["workspace"]]
        created = rpc(self.socket, "session/create", workspace_id=workspace["id"],
                      harness=want.get("harness", "ur"), model=want.get("model", "test-model"), effort="",
                      permission_mode=want.get("permission_mode", "manual"), worktree=want.get("worktree", False),
                      text=want["prompt"])
        id = created["session_id"]
        # oxd titles a session once its first turn ends, so one whose first
        # turn waits on the user keeps its first prompt's line as its label.
        if self.wait_idle(id) == "idle" and want.get("title_wait", True):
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
        return wait_until(lambda: (state := self.listing()[id]["state"]) in ("idle", "requires_action") and state,
                          f"session {id} to go idle", 30)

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
    A request without tools is a title request, answered "Titled <first words of its <message>>".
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
            words = re.search(r"<message>(.*?)</message>", cls.text(last), re.S).group(1).split()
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
    fixtures = {}
    lock = threading.Lock()
    next_id = 0
    endpoint = ""
    fixture_type = Fixture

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
                fixture = Handler.fixture_type(Handler.endpoint)
                try:
                    fixture.setup(spec)
                except Exception:
                    fixture.close()
                    raise
                Handler.fixtures[id] = fixture
                return self.send_json(fixture.describe(id))
            if len(parts) == 3 and parts[0] == "oxd" and parts[2] in ("stop", "start"):
                fixture = Handler.fixtures[parts[1]]
                fixture.stop_process() if parts[2] == "stop" else fixture.start()
                return self.send_json({})
            if len(parts) == 3 and parts[0] == "oxd" and parts[2] == "call":
                request = self.body()
                result = rpc(Handler.fixtures[parts[1]].socket, request["method"], **request.get("params", {}))
                return self.send_json(dict(result=result))
            self.send_json(dict(error="not found"), 404)
        except Exception as error:  # the test reads the reason
            self.send_json(dict(error=str(error)), 500)

    def do_DELETE(self):
        parts = self.path.strip("/").split("/")
        fixture = Handler.fixtures.pop(parts[1], None) if len(parts) == 2 else None
        if fixture:
            fixture.close()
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


@contextlib.contextmanager
def serve(fixture_type=Fixture):
    """Serves fixtures of fixture_type on 127.0.0.1, yields the service's URL, and closes every fixture on
    exit."""
    server = Server(("127.0.0.1", 0), Handler)
    host, port = server.server_address
    Handler.endpoint = f"http://{host}:{port}/v1/chat/completions"
    Handler.fixture_type = fixture_type
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        yield f"http://{host}:{port}"
    finally:
        for fixture in list(Handler.fixtures.values()):
            fixture.close()
