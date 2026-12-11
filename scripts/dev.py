#!/usr/bin/env python3
"""Run this checkout's live UI and Go services as one development stack."""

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


async def listening(stack, port):
    """Wait for a service to accept connections or its stack to stop."""
    while not stack.stopping:
        try:
            _, writer = await asyncio.open_connection("127.0.0.1", port)
        except OSError:
            await asyncio.sleep(0.1)
            continue
        writer.close()
        await writer.wait_closed()
        return True
    return False


async def run(build):
    stack = Stack(build)
    connect(stack, sys.stdin)
    vite_port = free_port()
    web = "cmd/ox/web"
    stack.add(Service("vite", f"{web}/node_modules/.bin/vite", [
        web, "--host", "127.0.0.1", "--port", str(vite_port), "--strictPort", "--logLevel", "warn",
    ]))
    # Only the relay advertises URLs, once its upstream can serve the page.
    if await listening(stack, vite_port):
        port = free_port()
        ox_args = [f"-socket={SOCKET}", f"-config={CONFIG}", f"-web-address=127.0.0.1:{port}", f"-vite-port={vite_port}"]
        stack.add(Service("oxd", ".state/bin/oxd", OXD_ARGS, starts=[".state/bin/ur", ".state/bin/ox-mcp"]))
        stack.add(Service("ox", ".state/bin/ox", ox_args))
        # Agents running the stack open nothing on the user's desktop.
        if sys.stdin.isatty() and await listening(stack, port):
            subprocess.run(["open", f"http://127.0.0.1:{port}"])
    return await stack.result


def main():
    # The stack's lines keep their place among its services' output in a log file.
    sys.stdout.reconfigure(line_buffering=True)
    build = "make build-dev"
    # A Ctrl-C during the first build reaches make too, and ends dev.py.
    try:
        if subprocess.run(build, shell=True).returncode != 0:
            return 1
    except KeyboardInterrupt:
        return 130
    print("UI edits apply live. Press Enter, or run make restart-dev, to rebuild Go changes.")
    return asyncio.run(run(build))


if __name__ == "__main__":
    sys.exit(main())
