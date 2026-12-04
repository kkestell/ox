#!/usr/bin/env python3
"""Run the iPhone UI test on a disposable simulator against a disposable oxd with no harness credentials."""

import argparse
from contextlib import contextmanager
import json
import os
from pathlib import Path
import secrets
import signal
import socket
import subprocess
import sys
import tempfile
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
    argparse.ArgumentParser(description=__doc__).parse_args()
    # Stopping the run with SIGTERM still deletes the simulator and stops oxd.
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
    apple = Path(__file__).resolve().parents[1]
    os.chdir(apple.parent)
    subprocess.run(["make", "build"], check=True)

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
        # Ur posts to a port nothing listens on, so the first turn fails at once.
        with socket.socket() as closed:
            closed.bind(("127.0.0.1", 0))
            endpoint = "http://127.0.0.1:%d/v1/chat/completions" % closed.getsockname()[1]
        model = dict(id="test-model", name="Test Model")
        choice = dict(harness="ur", model=model["id"])
        config = dict(
            iphone_port=port, harnesses={"ur": {"models": [model]}},
            defaults=dict(choice, permission_mode="manual"), titling=choice,
            max_child_depth=1, auto_park_minutes=0,
        )
        (state / "config.json").write_text(json.dumps(config))
        env = os.environ.copy()
        env["OPENROUTER_API_KEY"] = "stand-in"
        with subprocess.Popen([
            "bin/oxd", f"-config={state / 'config.json'}", f"-socket={state / 'oxd.sock'}",
            f"-db={state / 'ox.db'}", f"-ur={state / 'ur'}", f"-worktrees={state / 'worktrees'}",
            "-openrouter-key-env", f"-ur-endpoint={endpoint}",
        ], env=env) as daemon:
            try:
                address = host, port
                wait_for_daemon(daemon, address)
                workspace = call(address, "workspace/create", path=str(existing))
                call(address, "session/create", **workspace, **choice, permission_mode="manual", text="Hello.")
                listing = call(address, "workspace/list")
                label = listing["workspaces"][0]["sessions"][0]["label"]
                env.update(
                    TEST_RUNNER_OX_TEST_ENDPOINT=f"{host}:{port}",
                    TEST_RUNNER_OX_TEST_WORKSPACE=str(new),
                    TEST_RUNNER_OX_TEST_SESSION_LABEL=label,
                )
                subprocess.run([
                    "xcodebuild", "-project", str(apple / "Ox.xcodeproj"), "-scheme", "Ox",
                    "-destination", f"platform=iOS Simulator,id={simulator_id}",
                    "-derivedDataPath", str(apple / "build" / "ios-tests"), "-parallel-testing-enabled", "NO",
                    "CODE_SIGNING_ALLOWED=NO", "test",
                ], env=env, check=True)
            finally:
                if daemon.poll() is None:
                    daemon.terminate()


if __name__ == "__main__":
    main()
