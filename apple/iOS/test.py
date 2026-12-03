#!/usr/bin/env python3
"""Run the iPhone UI test against a disposable oxd with no harness credentials."""

import argparse
import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import time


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


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("simulator_id", help="an iPhone ID from xcrun simctl list devices")
    args = parser.parse_args()
    apple = Path(__file__).resolve().parents[1]
    os.chdir(apple.parent)
    subprocess.run(["make", "build"], check=True)

    with tempfile.TemporaryDirectory(prefix="ox-ios.", dir="/tmp") as tmp:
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
            max_child_depth=1, auto_archive_minutes=0, auto_park_minutes=0,
        )
        (state / "config.json").write_text(json.dumps(config))
        env = os.environ.copy()
        env.pop("OPENROUTER_API_KEY", None)
        with subprocess.Popen([
            "bin/oxd", f"-config={state / 'config.json'}", f"-socket={state / 'oxd.sock'}",
            f"-db={state / 'ox.db'}", f"-ur={state / 'ur'}", f"-worktrees={state / 'worktrees'}",
            "-openrouter-key-env",
        ], env=env) as daemon:
            try:
                address = host, port
                wait_for_daemon(daemon, address)
                workspace = call(address, "workspace/create", path=str(existing))
                call(address, "session/create", **workspace, **choice, permission_mode="manual")
                listing = call(address, "workspace/list")
                label = listing["workspaces"][0]["sessions"][0]["label"]
                env.update(
                    TEST_RUNNER_OX_TEST_ENDPOINT=f"{host}:{port}",
                    TEST_RUNNER_OX_TEST_WORKSPACE=str(new),
                    TEST_RUNNER_OX_TEST_SESSION_LABEL=label,
                )
                subprocess.run([
                    "xcodebuild", "-project", str(apple / "Ox.xcodeproj"), "-scheme", "Ox",
                    "-destination", f"platform=iOS Simulator,id={args.simulator_id}",
                    "-derivedDataPath", str(apple / "build" / "ios-tests"), "-parallel-testing-enabled", "NO",
                    "CODE_SIGNING_ALLOWED=NO", "test",
                ], env=env, check=True)
            finally:
                if daemon.poll() is None:
                    daemon.terminate()


if __name__ == "__main__":
    main()
