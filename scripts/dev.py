#!/usr/bin/env python3
"""Run this checkout's oxd. SIGUSR2 rebuilds and restarts it."""

import os
from pathlib import Path
import signal
import subprocess
import sys

# Keep checkout state separate from the installed Ox without changing the
# environment inherited by harnesses and their tools.
CHECKOUT = Path(__file__).resolve().parents[1]
STATE = CHECKOUT / ".state"
OXD = STATE / "bin" / "oxd"
OXD_ARGS = [
    str(OXD),
    f"-config={STATE / 'config.json'}",
    f"-socket={STATE / 'oxd.sock'}",
    f"-db={STATE / 'ox.db'}",
    f"-plugin={STATE / 'plugin'}",
    f"-pi={STATE / 'pi' / 'ox.js'}",
    f"-agy={STATE / 'agy'}",
    f"-pairing={STATE / 'pairing.json'}",
    f"-shell-output={STATE / 'shell-output'}",
    f"-initial-workspace={CHECKOUT}",
    "-openrouter-key-env",
]
STOPS = (signal.SIGINT, signal.SIGTERM, signal.SIGHUP)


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
    print("oxd is starting or rebuilding; nothing more rebuilt")


def build():
    return subprocess.run(["make", "build-dev"]).returncode == 0


def start():
    return subprocess.Popen(OXD_ARGS, stdin=subprocess.DEVNULL)


def main():
    os.chdir(CHECKOUT)
    sys.stdout.reconfigure(line_buffering=True)
    for signum in STOPS:
        signal.signal(signum, stopped)
    signal.signal(signal.SIGUSR2, busy)
    oxd = None
    signaled = False
    try:
        if not build():
            return 1
        oxd = start()
        while True:
            try:
                signal.signal(signal.SIGUSR2, rebuild_requested)
                code = oxd.wait()
                print(f"oxd exited with status {code}")
                return 1
            except Rebuild:
                signal.signal(signal.SIGUSR2, busy)
                print("rebuilding")
                if not build():
                    print("build failed; oxd still running")
                    continue
                oxd.terminate()
                oxd.wait()
                oxd = start()
                print("restarted oxd")
    except Stopped as stop:
        signaled = True
        return stop.code
    finally:
        for signum in STOPS:
            signal.signal(signum, signal.SIG_DFL)
        if oxd is not None:
            # A stop to the process group reached oxd as well.
            if not signaled:
                oxd.terminate()
            oxd.wait()


if __name__ == "__main__":
    sys.exit(main())
