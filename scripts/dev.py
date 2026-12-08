#!/usr/bin/env python3
"""Run oxd, the ox web relay, and Ox.app built from this checkout, and the
iPhone app when the checkout's configuration sets iphone_port. Press Enter, or run make
restart-dev, to rebuild, restart what changed, and reopen the apps."""

import asyncio
import contextlib
import json
from pathlib import Path
import shlex
import socket
import subprocess
import sys
import tempfile

import iphone
from stack import Service, Stack, connect

# Every checkout's stack keeps its configuration, state, and socket under the
# checkout's .state, so it runs beside other checkouts' stacks and the
# installed Ox. The paths go by flag rather than XDG variables, so the
# harnesses oxd starts, and their tools, keep the user's environment. Its
# session worktrees go outside every checkout, since oxd refuses a worktree
# directory inside the repository. Ox.app given --socket dials only that
# socket and never starts an oxd of its own.
CHECKOUT = Path(__file__).resolve().parents[1]
STATE = CHECKOUT / ".state"
SOCKET = STATE / "oxd.sock"
CONFIG = STATE / "config.json"
OXD_ARGS = [
    f"-config={CONFIG}",
    f"-socket={SOCKET}",
    f"-db={STATE / 'ox.db'}",
    f"-ur={STATE / 'ur'}",
    f"-plugin={STATE / 'plugin'}",
    f"-pi={STATE / 'pi' / 'ox.js'}",
    f"-pairing={STATE / 'pairing.json'}",
    f"-worktrees={Path(tempfile.gettempdir()) / 'ox-dev-worktrees'}",
    # make run-dev takes the OpenRouter API key from .env, not the Keychain.
    "-openrouter-key-env",
]


def free_port():
    """A port the OS reports free, found by listening on port 0 and closing."""
    with socket.socket() as s:
        s.bind(("localhost", 0))
        return s.getsockname()[1]


def simctl(*args):
    return subprocess.run(["xcrun", "simctl", *args], check=True, capture_output=True, text=True).stdout.strip()


async def run(services, build):
    # oxd's exit stops the stack. Ox.app and the iPhone app run detached:
    # quitting one leaves oxd and its sessions running, and a rebuild opens it
    # again. The apps redial oxd until it answers, so the start order does not
    # matter.
    stack = Stack(services, build)
    connect(stack, sys.stdin)
    print("Press Enter, or run make restart-dev, to rebuild, restart what changed, and reopen the apps.")
    return await stack.result


def main():
    # The stack's lines keep their place among its services' output in a log file.
    sys.stdout.reconfigure(line_buffering=True)
    services = [
        Service("oxd", "bin/oxd", OXD_ARGS, starts=["bin/ur", "bin/ox-mcp"]),
        # The relay serves the web UI on a free port, so it runs beside other
        # checkouts' stacks; it prints the address it serves on.
        Service("ox", "bin/ox", [f"-config={CONFIG}", f"-socket={SOCKET}", f"-web-address=localhost:{free_port()}"]),
        Service("Ox.app", "apple/build/Ox.app/Contents/MacOS/Ox", ["--socket", str(SOCKET)], detached=True),
    ]
    build = "make build-go build-mac"

    # When the configuration sets iphone_port, the stack also runs the iPhone
    # app in a new simulator device it deletes on exit, paired with oxd at
    # that port on loopback. oxd writes the built-in configuration, which
    # omits the port, when the file does not exist yet.
    port = json.loads(CONFIG.read_text()).get("iphone_port") if CONFIG.exists() else None
    device = iphone.simulator(f"Ox Dev ({CHECKOUT.name})") if port is not None else contextlib.nullcontext()
    with device as simulator:
        if simulator:
            build += " build-ios"
            simctl("boot", simulator)
            # Device Hub, Xcode's simulator app, shows the booted device.
            subprocess.run(["open", "-b", "com.apple.dt.Devices"], check=True)
            # simctl launch --console passes the stack's signals to the app and
            # exits when the app does, so the app behaves as a detached service.
            launch = " && ".join([
                f"xcrun simctl bootstatus {simulator} -b >/dev/null",
                f"xcrun simctl install {simulator} {shlex.quote(str(iphone.IOS_APP))}",
                f"exec xcrun simctl launch --console --terminate-running-process {simulator} {iphone.BUNDLE_ID}"
                f" -pairing \"$({shlex.quote(sys.executable)} {shlex.quote(iphone.__file__)} {shlex.quote(str(SOCKET))}"
                " 127.0.0.1)\"",
            ])
            services.append(Service("iPhone app", "/bin/sh", ["-c", launch], starts=[str(iphone.IOS_APP / "Ox")],
                                    detached=True))
        # A Ctrl-C during the first build reaches make too, and ends dev.py
        # through the with that deletes the device.
        try:
            if subprocess.run(build, shell=True).returncode != 0:
                return 1
        except KeyboardInterrupt:
            return 130
        return asyncio.run(run(services, build))


if __name__ == "__main__":
    sys.exit(main())
