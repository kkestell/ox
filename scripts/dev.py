#!/usr/bin/env python3
"""Run oxd and ox built from this checkout, and open Ox in the default browser.
Press Enter, or run make restart-dev, to rebuild and restart what changed."""

import asyncio
from pathlib import Path
import socket
import subprocess
import sys
import tempfile

from stack import Service, Stack, connect

# Every checkout's stack keeps its configuration, state, and socket under the
# checkout's .state, so it runs beside other checkouts' stacks and the
# installed Ox. The paths go by flag rather than XDG variables, so the
# harnesses oxd starts, and their tools, keep the user's environment. Its
# session worktrees go outside every checkout, since oxd refuses a worktree
# directory inside the repository.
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
    f"-initial-workspace={CHECKOUT}",
    f"-initial-workspace={CHECKOUT / 'cmd' / 'ox' / 'web'}",
    # make run-dev takes the OpenRouter API key from .env, not the Keychain.
    "-openrouter-key-env",
]


def free_port():
    """A loopback port no process listens on now."""
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


async def open_when_served(port):
    """Open Ox in the default browser once ox accepts connections on port."""
    for _ in range(100):
        try:
            _, writer = await asyncio.open_connection("127.0.0.1", port)
        except OSError:
            await asyncio.sleep(0.1)
            continue
        writer.close()
        subprocess.run(["open", f"http://127.0.0.1:{port}"])
        return


async def run(services, build, port):
    # The exit of oxd or ox stops the stack.
    stack = Stack(services, build)
    connect(stack, sys.stdin)
    # Only a run from a terminal opens the browser, so agents running the
    # stack open nothing.
    if sys.stdin.isatty():
        asyncio.ensure_future(open_when_served(port))
    print("Press Enter, or run make restart-dev, to rebuild and restart what changed.")
    return await stack.result


def main():
    # The stack's lines keep their place among its services' output in a log file.
    sys.stdout.reconfigure(line_buffering=True)
    # ox keeps one port for the stack's life, so a restart keeps the page's
    # address, and stacks in other checkouts take other ports.
    port = free_port()
    ox_args = [f"-socket={SOCKET}", f"-config={CONFIG}", f"-web-address=127.0.0.1:{port}"]
    services = [
        Service("oxd", "bin/oxd", OXD_ARGS, starts=["bin/ur", "bin/ox-mcp"]),
        Service("ox", "bin/ox", ox_args),
    ]
    build = "make build-go"
    # A Ctrl-C during the first build reaches make too, and ends dev.py.
    try:
        if subprocess.run(build, shell=True).returncode != 0:
            return 1
    except KeyboardInterrupt:
        return 130
    return asyncio.run(run(services, build, port))


if __name__ == "__main__":
    sys.exit(main())
