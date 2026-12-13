#!/usr/bin/env python3
"""install.py BUILD installs the binaries built into BUILD and runs oxd and ox
as launchd agents, restarting them when they already run. install.py run
starts the installed agents that are not running."""

import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys
import time

BINARIES = ["ox", "ox-mcp", "oxd"]
DATA = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local" / "share") / "ox"
STATE = Path(os.environ.get("XDG_STATE_HOME") or Path.home() / ".local" / "state") / "ox"
BIN = DATA / "bin"
AGENTS = Path.home() / "Library" / "LaunchAgents"
DOMAIN = f"gui/{os.getuid()}"
# Each agent runs its binary through the user's login shell, so oxd, and the
# harnesses and tools it starts, have the user's PATH and environment.
SHELL = os.environ.get("SHELL") or "/bin/zsh"
# Each binary is signed with this identity and its agent's label, so its
# designated requirement stays the same across builds, and the Keychain access
# and privacy permissions the user grants it last.
IDENTITY = os.environ.get("OX_SIGNING_IDENTITY") or "Apple Development"


def install_binaries(build):
    # Each binary is renamed into place, so a running process keeps the file
    # it started from.
    BIN.mkdir(parents=True, exist_ok=True)
    for name in BINARIES:
        staged = BIN / f".{name}.new"
        shutil.copy2(build / name, staged)
        subprocess.run(
            ["codesign", "--force", "--timestamp=none", "--sign", IDENTITY,
             "--identifier", f"org.kestell.{name}", str(staged)],
            check=True,
        )
        staged.replace(BIN / name)
    (BIN / "ur").unlink(missing_ok=True)


# oxd shows the menu bar item, whose Quit stops ox and oxd.
ARGS = {"ox": "", "oxd": " -menu-bar"}


def agent(name):
    label = f"org.kestell.{name}"
    log = STATE / f"{name}.log"
    plist = {
        "Label": label,
        "ProgramArguments": [SHELL, "-l", "-i", "-c", f"exec '{BIN / name}'{ARGS[name]}"],
        "RunAtLoad": True,
        # launchd restarts an agent that fails, and leaves one that Quit
        # stopped, which exits successfully, until login or make install.
        "KeepAlive": {"SuccessfulExit": False},
        "StandardOutPath": str(log),
        "StandardErrorPath": str(log),
    }
    return label, AGENTS / f"{label}.plist", plistlib.dumps(plist)


def launchctl(*args, check=True):
    return subprocess.run(["launchctl", *args], check=check, capture_output=True, text=True)


def run_agent(name):
    label, path, plist = agent(name)
    target = f"{DOMAIN}/{label}"
    changed = not path.exists() or path.read_bytes() != plist
    if changed:
        AGENTS.mkdir(parents=True, exist_ok=True)
        path.write_bytes(plist)
    loaded = launchctl("print", target, check=False).returncode == 0
    if loaded and not changed:
        # kickstart -k kills and restarts the agent in one request to launchd.
        launchctl("kickstart", "-k", target)
        print(f"restarted {label}")
        return
    if loaded:
        launchctl("bootout", target)
        # bootout can return while the agent is still stopping, and launchd
        # refuses to load it again until it has stopped.
        while launchctl("print", target, check=False).returncode == 0:
            time.sleep(0.1)
    launchctl("bootstrap", DOMAIN, str(path))
    print(f"started {label}")


def start_agent(name):
    label, path, _ = agent(name)
    target = f"{DOMAIN}/{label}"
    if launchctl("print", target, check=False).returncode == 0:
        # kickstart without -k leaves a running agent alone.
        launchctl("kickstart", target)
    else:
        launchctl("bootstrap", DOMAIN, str(path))
    print(f"running {label}")


def main():
    if len(sys.argv) != 2:
        print("usage: install.py BUILD | install.py run", file=sys.stderr)
        return 2
    if sys.argv[1] == "run":
        if not all(agent(name)[1].exists() for name in ["ox", "oxd"]):
            print("Ox is not installed; run make install", file=sys.stderr)
            return 1
        for name in ["ox", "oxd"]:
            start_agent(name)
        return 0
    install_binaries(Path(sys.argv[1]))
    STATE.mkdir(parents=True, exist_ok=True)
    # oxd restarts last, so an install run from an Ox session restarts ox
    # before oxd stops that session.
    for name in ["ox", "oxd"]:
        run_agent(name)
    return 0


if __name__ == "__main__":
    sys.exit(main())
