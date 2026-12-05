#!/usr/bin/env python3
"""Check that opening Ox.app launches Ox while its bundled oxd runs.

Copies apple/build/Ox.app, built by make build-mac-release, under its own bundle IDs, so
open never reaches the installed Ox.app or its oxd. Starts the copy's oxd with
its menu bar item, opens the copy, and waits for Ox to start.
"""

import json
import os
from pathlib import Path
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time

APPLE = Path(__file__).resolve().parent
APP = APPLE / "build" / "OxBundleTest.app"
HELPER = APP / "Contents" / "Helpers" / "oxd.app"
OX = APP / "Contents" / "MacOS" / "Ox"
BUNDLE_ID = "com.kkestell.ox.bundletest"


def answers(sock):
    """Whether the oxd at socket sock answers workspace/list."""
    request = dict(jsonrpc="2.0", id=1, method="workspace/list", params={})
    try:
        with socket.socket(socket.AF_UNIX) as connection:
            connection.settimeout(5)
            connection.connect(str(sock))
            connection.sendall((json.dumps(request) + "\n").encode())
            with connection.makefile() as messages:
                return any(json.loads(line).get("id") == 1 for line in messages)
    except OSError:
        return False


def wait_until(check, what, timeout):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if check():
            return
        time.sleep(0.1)
    raise RuntimeError(f"timed out waiting for {what}")


def copy_app():
    shutil.rmtree(APP, ignore_errors=True)
    shutil.copytree(APPLE / "build" / "Ox.app", APP, symlinks=True)
    for plist, bundle_id in [(APP, BUNDLE_ID), (HELPER, BUNDLE_ID + ".oxd")]:
        subprocess.run(["/usr/libexec/PlistBuddy", "-c", f"Set CFBundleIdentifier {bundle_id}",
                        str(plist / "Contents" / "Info.plist")], check=True)
    subprocess.run(["codesign", "--force", "--deep", "--sign", "-", str(APP)], check=True,
                   stderr=subprocess.DEVNULL)


def start_oxd(root):
    config = dict(
        harnesses={"ur": {"models": [dict(id="test-model", name="Test Model")]}},
        defaults=dict(harness="ur", model="test-model", permission_mode="manual"),
        titling=dict(harness="ur", model="test-model"),
        max_child_depth=2, auto_park_minutes=0,
    )
    (root / "config.json").write_text(json.dumps(config))
    sock = root / "oxd.sock"
    log_path = root / "oxd.log"
    env = dict(os.environ, OPENROUTER_API_KEY="stand-in", XDG_CONFIG_HOME=str(root / "xdg-config"))
    with open(log_path, "a") as log:
        process = subprocess.Popen([
            str(HELPER / "Contents" / "MacOS" / "oxd"), "-menu-bar", "-openrouter-key-env",
            f"-config={root / 'config.json'}", f"-socket={sock}", f"-db={root / 'ox.db'}",
            f"-ur={root / 'ur'}", f"-plugin={root / 'plugin'}", f"-pi={root / 'pi' / 'ox.js'}", f"-worktrees={root / 'worktrees'}",
        ], env=env, stdin=subprocess.DEVNULL, stdout=log, stderr=log, start_new_session=True)

    def ready():
        if process.poll() is not None:
            raise RuntimeError(f"oxd exited: {log_path.read_text()[-2000:]}")
        return answers(sock)
    try:
        wait_until(ready, "oxd to answer", 20)
    except Exception:
        stop_oxd(process)
        raise
    return process, sock


def stop_oxd(process):
    if process.poll() is None:
        os.killpg(process.pid, signal.SIGINT)
        try:
            process.wait(10)
        except subprocess.TimeoutExpired:
            os.killpg(process.pid, signal.SIGKILL)
            process.wait()


def ox_running():
    return subprocess.run(["pgrep", "-f", str(OX)], stdout=subprocess.DEVNULL).returncode == 0


def main():
    copy_app()
    root = Path(tempfile.mkdtemp(prefix="oxbundle.", dir="/tmp"))
    oxd = None
    try:
        oxd, sock = start_oxd(root)
        subprocess.run(["open", "-g", str(APP), "--args", "--socket", str(sock)], check=True)
        wait_until(ox_running, "Ox to start", 30)
        print("ok: opening Ox.app launched Ox while its oxd ran")
    except RuntimeError as error:
        print(f"FAIL: {error}", file=sys.stderr)
        sys.exit(1)
    finally:
        subprocess.run(["pkill", "-TERM", "-f", str(OX)], check=False)
        if oxd:
            stop_oxd(oxd)
        shutil.rmtree(APP, ignore_errors=True)
        shutil.rmtree(root, ignore_errors=True)
        subprocess.run(["defaults", "delete", BUNDLE_ID], check=False, stderr=subprocess.DEVNULL)


if __name__ == "__main__":
    main()
