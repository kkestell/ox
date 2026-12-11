#!/usr/bin/env python3
"""Run this checkout's Vite, oxd, and ox as one development stack.

The services share this process's group, so a signal to the group, such as
Ctrl-C or the stop of the shell command running the stack, reaches each of
them once, and a SIGKILL of the group ends all of them. SIGUSR2, which make
restart-dev sends, rebuilds the Go services and restarts oxd and ox. When a
service exits, the stack stops the others and exits.
"""

import os
from pathlib import Path
import signal
import socket
import subprocess
import sys
import tempfile
import time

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
BUILD = ["make", "build-dev"]
WEB = "cmd/ox/web"
STOPS = (signal.SIGINT, signal.SIGTERM, signal.SIGHUP)

# services maps each running service's PID to its name, in start order.
services = {}


class Stopped(Exception):
    def __init__(self, signum):
        self.code = 128 + signum


class Rebuild(Exception):
    pass


def stopped(signum, _):
    raise Stopped(signum)


def rebuild_requested(*_):
    raise Rebuild


def busy(*_):
    print("the stack is starting or rebuilding; nothing more rebuilt")


def free_port():
    """A loopback port no process listens on now."""
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def listening(port):
    with socket.socket() as s:
        return s.connect_ex(("127.0.0.1", port)) == 0


def start(name, *argv):
    stdin = [(os.POSIX_SPAWN_OPEN, 0, os.devnull, os.O_RDONLY, 0)]
    services[os.posix_spawn(argv[0], argv, os.environ, file_actions=stdin)] = name


def exited(pid, status):
    """Report a service that exited on its own, and return the stack's code."""
    code = os.waitstatus_to_exitcode(status)
    print(f"{services.pop(pid)} exited with status {code}")
    return 1


def stop(name):
    """End a service with SIGTERM and report any other way it exited."""
    pid = next(pid for pid, n in services.items() if n == name)
    del services[pid]
    os.kill(pid, signal.SIGTERM)
    code = os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1])
    if code not in (0, -signal.SIGTERM, 128 + signal.SIGTERM):
        print(f"{name} exited with status {code}")


def start_go(vite_port, port):
    start("oxd", ".state/bin/oxd", *OXD_ARGS)
    start("ox", ".state/bin/ox", f"-socket={SOCKET}", f"-config={CONFIG}",
          f"-web-address=127.0.0.1:{port}", f"-vite-port={vite_port}")


def rebuild(vite_port, port):
    signal.signal(signal.SIGUSR2, busy)
    try:
        print("rebuilding")
        if subprocess.run(BUILD).returncode != 0:
            print("build failed; nothing restarted")
            return
        stop("ox")
        stop("oxd")
        start_go(vite_port, port)
        print("restarted oxd and ox")
    finally:
        signal.signal(signal.SIGUSR2, rebuild_requested)


def run():
    if subprocess.run(BUILD).returncode != 0:
        return 1
    vite_port, port = free_port(), free_port()
    start("vite", f"{WEB}/node_modules/.bin/vite", WEB, "--host", "127.0.0.1",
          "--port", str(vite_port), "--strictPort", "--logLevel", "warn")
    # Only the relay advertises URLs, once its upstream can serve the page.
    while not listening(vite_port):
        pid, status = os.waitpid(-1, os.WNOHANG)
        if pid:
            return exited(pid, status)
        time.sleep(0.1)
    start_go(vite_port, port)
    print("UI edits apply live. Run make restart-dev to rebuild Go changes.")
    signal.signal(signal.SIGUSR2, rebuild_requested)
    while True:
        try:
            return exited(*os.wait())
        except Rebuild:
            rebuild(vite_port, port)


def main():
    os.chdir(CHECKOUT)
    # The stack's lines keep their place among its services' output in a log file.
    sys.stdout.reconfigure(line_buffering=True)
    for signum in STOPS:
        signal.signal(signum, stopped)
    signal.signal(signal.SIGUSR2, busy)
    signaled = False
    try:
        return run()
    except Stopped as signal_stop:
        signaled = True
        return signal_stop.code
    finally:
        # A second signal ends the stack with the services it reaches.
        for signum in STOPS:
            signal.signal(signum, signal.SIG_DFL)
        signal.signal(signal.SIGUSR2, signal.SIG_IGN)
        # A signal to the group has reached every service already.
        if not signaled:
            for pid in reversed(services):
                os.kill(pid, signal.SIGTERM)
        for pid in services:
            os.waitpid(pid, 0)


if __name__ == "__main__":
    sys.exit(main())
