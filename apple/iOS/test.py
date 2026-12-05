#!/usr/bin/env python3
"""Run the iPhone UI tests on a disposable simulator against a disposable oxd.

The oxd runs Ur against the Mac UI tests' stand-in model, and the app reaches
it through a proxy that delays each chunk 150 ms in each direction, as a phone
on a network does.
"""

import argparse
from contextlib import contextmanager
import importlib.util
import json
import os
from pathlib import Path
import queue
import secrets
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time

DEVICE_TYPE = "com.apple.CoreSimulator.SimDeviceType.iPhone-17"


def call(address, method, **params):
    request = dict(jsonrpc="2.0", id=1, method=method, params=params)
    with socket.create_connection(address, timeout=3) as connection:
        connection.sendall((json.dumps(request) + "\n").encode())
        with connection.makefile() as messages:
            for line in messages:
                reply = json.loads(line)
                if reply.get("id") == 1:
                    if "error" in reply:
                        raise RuntimeError(reply["error"]["message"])
                    return reply["result"]
    raise RuntimeError(f"oxd closed before answering {method}")


def wait_for_daemon(daemon, address):
    deadline = time.monotonic() + 10
    while daemon.poll() is None and time.monotonic() < deadline:
        try:
            call(address, "workspace/list")
            return
        except OSError:
            time.sleep(0.05)
    raise RuntimeError("disposable oxd did not answer")


def stand_in_model(apple):
    """Starts the Mac UI tests' stand-in model and returns its endpoint."""
    spec = importlib.util.spec_from_file_location("mac_test", apple / "macOS" / "test.py")
    mac = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mac)
    server = mac.Server(("127.0.0.1", 0), mac.Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    host, port = server.server_address
    return f"http://{host}:{port}/v1/chat/completions"


def delaying_proxy(target, delay=0.15):
    """Listens on a new port and forwards each connection to target, delivering each chunk delay seconds
    late, in order, in each direction. Returns the port's address."""
    listener = socket.socket()
    listener.bind(("127.0.0.1", 0))
    listener.listen()

    def pipe(source, sink):
        chunks = queue.Queue()

        def deliver():
            while (chunk := chunks.get()) is not None:
                due, data = chunk
                time.sleep(max(0, due - time.monotonic()))
                try:
                    sink.sendall(data)
                except OSError:
                    break
            try:
                sink.shutdown(socket.SHUT_WR)
            except OSError:
                pass

        threading.Thread(target=deliver, daemon=True).start()
        try:
            while data := source.recv(65536):
                chunks.put((time.monotonic() + delay, data))
        except OSError:
            pass
        chunks.put(None)

    def accept():
        while True:
            client, _ = listener.accept()
            server = socket.create_connection(target)
            threading.Thread(target=pipe, args=(client, server), daemon=True).start()
            threading.Thread(target=pipe, args=(server, client), daemon=True).start()

    threading.Thread(target=accept, daemon=True).start()
    return listener.getsockname()


def wait_idle(address, id):
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        sessions = [s for w in call(address, "workspace/list")["workspaces"] for s in w["sessions"]]
        session = next(s for s in sessions if s["session_id"] == id)
        if session["state"] == "idle" and session["label"].startswith("Titled"):
            return session["label"]
        time.sleep(0.05)
    raise RuntimeError(f"session {id} did not finish its turn")


@contextmanager
def simulator():
    """Creates an iPhone simulator on the newest iOS runtime and deletes it afterward."""
    name = f"Ox Test {secrets.token_hex(3)}"
    created = subprocess.run(["xcrun", "simctl", "create", name, DEVICE_TYPE],
                             capture_output=True, text=True, check=True)
    udid = created.stdout.strip()
    try:
        yield udid
    finally:
        subprocess.run(["xcrun", "simctl", "shutdown", udid], capture_output=True)
        subprocess.run(["xcrun", "simctl", "delete", udid], check=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("only", nargs="*", help="tests to run, as testName")
    args = parser.parse_args()
    # Stopping the run with SIGTERM still deletes the simulator and stops oxd.
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
    apple = Path(__file__).resolve().parents[1]
    os.chdir(apple.parent)
    subprocess.run(["make", "build-go"], check=True)

    with simulator() as simulator_id, tempfile.TemporaryDirectory(prefix="ox-ios.", dir="/tmp") as tmp:
        state = Path(tmp)
        existing = state / "Existing Project"
        new = state / "New Project"
        existing.mkdir()
        new.mkdir()
        (existing / "notes.txt").write_text("Hello from Ox.\n")
        (existing / "src").mkdir()
        (existing / "src" / "main.go").write_text("package main\n")
        with socket.socket() as reserved:
            reserved.bind(("127.0.0.1", 0))
            host, port = reserved.getsockname()
        model = dict(id="test-model", name="Test Model")
        choice = dict(harness="ur", model=model["id"])
        config = dict(
            iphone_port=port, harnesses={"ur": {"models": [model]}},
            defaults=dict(choice, permission_mode="manual"), titling=choice,
            max_child_depth=1, auto_park_minutes=0,
        )
        (state / "config.json").write_text(json.dumps(config))
        env = dict(os.environ, OPENROUTER_API_KEY="stand-in")
        with subprocess.Popen([
            "bin/oxd", f"-config={state / 'config.json'}", f"-socket={state / 'oxd.sock'}",
            f"-db={state / 'ox.db'}", f"-ur={state / 'ur'}", f"-worktrees={state / 'worktrees'}",
            "-openrouter-key-env", f"-ur-endpoint={stand_in_model(apple)}",
        ], env=env) as daemon:
            try:
                address = host, port
                wait_for_daemon(daemon, address)
                workspace = call(address, "workspace/create", path=str(existing))
                empty = call(address, "session/create", **workspace, **choice, permission_mode="manual",
                             text="Hello.")
                label = wait_idle(address, empty["session_id"])
                running = call(address, "session/create", **workspace, **choice,
                               permission_mode="manual", text="long")["session_id"]
                wait_idle(address, running)
                call(address, "session/send", session_id=running, text="reason deeply")
                running_label = wait_idle(address, running)
                proxy_host, proxy_port = delaying_proxy(address)
                env.update(
                    TEST_RUNNER_OX_TEST_ENDPOINT=f"{proxy_host}:{proxy_port}",
                    TEST_RUNNER_OX_TEST_WORKSPACE=str(new),
                    TEST_RUNNER_OX_TEST_SESSION_LABEL=label,
                    TEST_RUNNER_OX_TEST_RUNNING_LABEL=running_label,
                )
                # The running session streams for the whole run.
                call(address, "session/send", session_id=running, text="slow 900")
                subprocess.run([
                    "xcodebuild", "-project", str(apple / "Ox.xcodeproj"), "-scheme", "Ox",
                    "-destination", f"platform=iOS Simulator,id={simulator_id}",
                    "-derivedDataPath", str(apple / "build" / "ios-tests"), "-parallel-testing-enabled", "NO",
                    "CODE_SIGNING_ALLOWED=NO", "test",
                    *(f"-only-testing:PhoneUITests/PhoneUITests/{name}" for name in args.only),
                ], env=env, check=True)
            finally:
                if daemon.poll() is None:
                    daemon.terminate()


if __name__ == "__main__":
    main()
