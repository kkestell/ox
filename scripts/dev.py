#!/usr/bin/env python3
"""Run oxd built from this checkout. Press Enter, or run make restart-dev, to
rebuild and restart what changed."""

import asyncio
from pathlib import Path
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
    # make run-dev takes the OpenRouter API key from .env, not the Keychain.
    "-openrouter-key-env",
]


async def run(services, build):
    # oxd's exit stops the stack.
    stack = Stack(services, build)
    connect(stack, sys.stdin)
    print("Press Enter, or run make restart-dev, to rebuild and restart what changed.")
    return await stack.result


def main():
    # The stack's lines keep their place among its services' output in a log file.
    sys.stdout.reconfigure(line_buffering=True)
    services = [Service("oxd", "bin/oxd", OXD_ARGS, starts=["bin/ur", "bin/ox-mcp"])]
    build = "make build-go"
    # A Ctrl-C during the first build reaches make too, and ends dev.py.
    try:
        if subprocess.run(build, shell=True).returncode != 0:
            return 1
    except KeyboardInterrupt:
        return 130
    return asyncio.run(run(services, build))


if __name__ == "__main__":
    sys.exit(main())
