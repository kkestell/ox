"""Disposable oxd processes, the stand-in model their Pi replies from, and the
UI tests' fixture service.

The UI test runners, and dev.py for the stand-in model, serve over HTTP on
127.0.0.1:

- POST /oxd starts a disposable oxd from a fixture spec and returns its socket,
  workspaces, and sessions. DELETE /oxd/<id> stops it and removes its files.
- POST /oxd/<id>/call sends one JSON-RPC request to that oxd.
- POST /oxd/<id>/wait-idle waits for a session's turn to end on the host.
- POST /oxd/<id>/stop and /oxd/<id>/start stop and restart that oxd.
- POST /v1/chat/completions stands in for a model provider. Each fixture's Pi
  posts every turn there, and the reply follows the turn's last prompt (see
  Script).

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
from urllib.parse import urlsplit

REPO = Path(__file__).resolve().parents[2]
APPLE = REPO / "apple"
SCRIPTS = REPO / "scripts" / "apple"
IPHONE = "com.apple.CoreSimulator.SimDeviceType.iPhone-17"
# MODELS are the stand-in provider's models, as oxd's configuration offers
# them; Pi lists the provider's models from models.json.
PROVIDER = "stand-in"
MODELS = [
    dict(id=f"{PROVIDER}/test-model", name="Test Model"),
    dict(id=f"{PROVIDER}/other-model", name="Other Model"),
    dict(id=f"{PROVIDER}/deep-model", name="Deep Model",
         efforts=[dict(id="low", name="Low"), dict(id="high", name="High")]),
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
    """An oxd configuration whose Pi offers models, with the first as every default."""
    return dict(
        harnesses={"pi": {"command": "pi", "models": models}},
        defaults=dict(harness="pi", model=models[0]["id"], permission_mode="manual"),
        titling=dict(harness="pi", model=models[0]["id"]),
        max_child_depth=2, auto_park_minutes=0,
    )


def pi_models(endpoint, models):
    """Pi's models.json, adding the stand-in provider at endpoint, the base URL its chat completions are under,
    with models."""
    free = dict(input=0, output=0, cacheRead=0, cacheWrite=0)
    return {"providers": {PROVIDER: dict(baseUrl=endpoint, api="openai-completions", apiKey="stand-in", models=[
        dict(id=m["id"].removeprefix(PROVIDER + "/"), name=m["name"], reasoning=True, input=["text", "image"],
             contextWindow=200000, cost=free)
        for m in models])}}


def free_port():
    """A TCP port no socket uses now on any address, as oxd's remote listener
    binds every address."""
    with socket.create_server(("", 0), family=socket.AF_INET6, dualstack_ipv6=True) as reserved:
        return reserved.getsockname()[1]


def pairing(sock, host, port=None):
    """The pairing code of the oxd at socket sock, which serves paired clients, with host, and port when given,
    in place of the Mac's. The iPhone app takes the code as its -pairing launch argument."""
    code = urlsplit(rpc(sock, "remote/pairing")["code"])
    return code._replace(netloc=f"{host}:{port or code.port}").geturl()


@contextlib.contextmanager
def simulator(name):
    """Creates an iPhone simulator named name on the newest iOS runtime, yields its UDID, and shuts it down and
    deletes it afterward."""
    created = subprocess.run(["xcrun", "simctl", "create", name, IPHONE], capture_output=True, text=True, check=True)
    udid = created.stdout.strip()
    try:
        yield udid
    finally:
        # A device that never booted is already shut down.
        subprocess.run(["xcrun", "simctl", "shutdown", udid], capture_output=True)
        subprocess.run(["xcrun", "simctl", "delete", udid], capture_output=True, check=True)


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

    def write_config(self, config, endpoint):
        """Writes oxd's config, and Pi's models.json, which lists the stand-in model at endpoint with the
        config's Pi models."""
        (self.root / "config.json").write_text(json.dumps(config))
        (self.root / "pi-agent").mkdir(exist_ok=True)
        models = pi_models(endpoint, config["harnesses"]["pi"]["models"])
        (self.root / "pi-agent" / "models.json").write_text(json.dumps(models))

    def start(self):
        root = self.root
        # Pi reads its settings and models from its agent directory, here the
        # fixture's own, and stays offline.
        env = dict(os.environ, OPENROUTER_API_KEY="stand-in", XDG_CONFIG_HOME=str(root / "xdg-config"),
                   PI_CODING_AGENT_DIR=str(root / "pi-agent"), PI_OFFLINE="1")
        with open(self.log, "a") as log:
            self.process = subprocess.Popen([
                str(self.binary), f"-config={root / 'config.json'}", f"-socket={self.socket}",
                f"-db={root / 'ox.db'}", f"-plugin={root / 'plugin'}", f"-pi={root / 'pi' / 'ox.js'}",
                f"-agy={root / 'agy'}", f"-shell-output={root / 'shell-output'}",
                f"-pairing={root / 'pairing.json'}", "-openrouter-key-env",
                *self.args,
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
    """A fixture's oxd, built from its spec, running Pi against the stand-in model at endpoint."""

    def __init__(self, endpoint, prefix="oxui."):
        super().__init__(REPO / "bin" / "oxd", prefix, lambda root: [])
        self.endpoint = endpoint

    def setup(self, spec):
        settings = config(MODELS)
        if spec.get("claude"):
            settings["harnesses"]["claude"] = {"command": "claude", "models": [dict(id="haiku", name="Haiku")]}
        settings.update(spec.get("config", {}))
        self.write_config(settings, self.endpoint)
        # Emit after session_start, when Ox's extension is listening for subscription usage.
        extensions = self.root / "pi-agent" / "extensions"
        extensions.mkdir()
        (extensions / "usage.js").write_text("""export default function (pi) {
  const now = Math.floor(Date.now() / 1000)
  pi.on("agent_start", () => pi.events.emit("subscription-usage/status/v1", {
    v: 1, status: "ready", windows: [
      { usedPercent: 78, windowMinutes: 300, resetsAt: now + 2 * 3600 + 14 * 60 },
      { usedPercent: 22, windowMinutes: 10080, resetsAt: now + 4 * 86400 + 9 * 3600 },
    ],
  }))
}
""")
        self.start()
        self.workspaces = {}
        for workspace in spec.get("workspaces", []):
            path = self.root / "workspaces" / workspace["name"]
            path.mkdir(parents=True)
            for name, text in workspace.get("files", {}).items():
                file = path / name
                file.parent.mkdir(parents=True, exist_ok=True)
                file.write_text(text)
            created = rpc(self.socket, "workspace/create", path=str(path))
            self.workspaces[workspace["name"]] = dict(id=created["workspace_id"])
        self.sessions = [self.add_session(s) for s in spec.get("sessions", [])]

    def add_session(self, want):
        workspace = self.workspaces[want["workspace"]]
        created = rpc(self.socket, "session/create", workspace_id=workspace["id"], harness="pi",
                      model=MODELS[0]["id"], effort="", permission_mode=want.get("permission_mode", "manual"),
                      text=want["prompt"])
        id = created["session_id"]
        # oxd titles a session once its first turn ends, so one whose first
        # turn waits on the user keeps its first prompt's line as its label.
        if self.wait_idle(id) == "idle":
            wait_until(lambda: self.label(id) != id[:8] and self.label(id).startswith("Titled"), "the title")
        return dict(id=id, workspace=want["workspace"])

    def listing(self):
        return {s["session_id"]: s for w in rpc(self.socket, "workspace/list")["workspaces"] for s in w["sessions"]}

    def label(self, id):
        return self.listing()[id]["label"]

    def wait_idle(self, id, timeout=30):
        # A session parks only when told to, so a turn that ended leaves it
        # idle, and one that asks for approval waits on the user.
        state = None

        def check():
            nonlocal state
            state = self.listing()[id]["state"]
            return state if state in ("idle", "requires_action") else None

        try:
            return wait_until(check, f"session {id} to go idle", timeout)
        except RuntimeError as error:
            raise RuntimeError(f"{error} (last state: {state})") from error

    def describe(self, id):
        return dict(id=id, socket=str(self.socket), root=str(self.root), workspaces=self.workspaces,
                    sessions=self.sessions)


class Script:
    """The stand-in model's replies, chosen by the turn's last prompt.

    - a prompt in turns: its turn's responses, in order, one for each request of the turn.
    - "reason <text>": reasoning, then a reply.
    - "shell <description>: <command>": a call to Ox's shell tool; the next request gets a reply.
    - "slow" or "slow <seconds>": a reply of numbered paragraphs streamed over 60 seconds by default,
      for Stop and prompts sent while working.
    - "quiet": a reply of "Working 0." and then 60 seconds without output, for a turn that works while Ox
      is idle.
    - "mixed <n>": n rounds of a short line, a long paragraph, a code block, and a heading with a list,
      streamed over a few seconds per round, for rows of different heights.
    - "long" or "long <n>": a reply of 80 numbered lines, or that many.
    - "wide": a reply of 30 paragraphs of about 60 words, whose height depends on the transcript's width.
    - anything else: "You said: <prompt>".
    A request without tools is a title request, answered "Titled <first words of its <message>>".
    """

    # turns are scripted turns by prompt, as dev.py gives them: each a
    # list of responses, each a list of steps as reply returns them.
    turns = {}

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
        start = max(i for i, m in enumerate(messages) if m["role"] == "user")
        responses = cls.turns.get(cls.text(messages[start]).strip())
        if responses:
            answered = sum(1 for m in messages[start:] if m["role"] == "assistant")
            return responses[min(answered, len(responses) - 1)]
        if last["role"] == "tool":
            return [("text", "Finished: " + cls.text(last)[:60])]
        prompt = cls.text(last).strip()
        verb, _, rest = prompt.partition(" ")
        if verb == "reason":
            return [("reasoning", f"Thinking about {rest}.\nWeighing {rest}."), ("text", "Reasoned.")]
        if verb == "shell":
            description, command = rest.split(": ", 1)
            return [("call", "mcp__ox__shell", {"command": command, "description": description})]
        if verb == "slow" and (not rest or rest.isdigit()):
            return [("slow", int(rest or 60))]
        if prompt == "quiet":
            return [("quiet",)]
        if verb == "mixed" and rest.isdigit():
            return [("mixed", int(rest))]
        if verb == "long" and (not rest or rest.isdigit()):
            return [("text", "\n\n".join(f"Line {i}." for i in range(1, int(rest or 80) + 1)))]
        if prompt == "wide":
            words = " ".join(f"word{j}" for j in range(1, 60))
            return [("text", "\n\n".join(f"Paragraph {i}: {words}." for i in range(1, 31)))]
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
            if len(parts) == 3 and parts[0] == "oxd" and parts[2] == "wait-idle":
                fixture = Handler.fixtures[parts[1]]
                state = fixture.wait_idle(self.body()["session_id"], timeout=60)
                return self.send_json(dict(state=state))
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
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Connection", "close")
        self.end_headers()
        self.close_connection = True

        def event(delta, finish=None, usage=None):
            chunk = dict(choices=[dict(delta=delta, finish_reason=finish)])
            if usage is not None:
                chunk["usage"] = usage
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
                    event(dict(reasoning_content=step[1]))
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
            prompt_tokens = min(170000, 32000 + len(body.get("messages", [])) * 12000)
            completion_tokens = 1200
            event({}, finish, usage=dict(
                prompt_tokens=prompt_tokens,
                completion_tokens=completion_tokens,
                total_tokens=prompt_tokens + completion_tokens,
            ))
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
    Handler.endpoint = f"http://{host}:{port}/v1"
    Handler.fixture_type = fixture_type
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        yield f"http://{host}:{port}"
    finally:
        for fixture in list(Handler.fixtures.values()):
            fixture.close()
