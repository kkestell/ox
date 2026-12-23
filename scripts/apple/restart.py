#!/usr/bin/env python3
"""Restart the installed Ox.app and its oxd, once no session is working.

oxd kills its sessions' commands as it stops, so the restart runs in a session
of its own, which outlives the Ox session that asked for it. restart.log in
oxd's state directory says how it went.
"""

import os
from pathlib import Path
import subprocess
import sys
import time

from fixtures import rpc, wait_until

STATE = Path(os.environ.get("XDG_STATE_HOME") or Path.home() / ".local" / "state") / "ox"
SOCKET = STATE / "oxd.sock"
LOG = STATE / "restart.log"
APP = "/Applications/Ox.app"
OX = "^/Applications/Ox[.]app/Contents/MacOS/Ox( |$)"
OXD = "^/Applications/Ox[.]app/Contents/Helpers/oxd[.]app/Contents/MacOS/oxd( |$)"


def working():
    return [s["session_id"] for w in rpc(SOCKET, "workspace/list")["workspaces"] for s in w["sessions"]
            if s["state"] in ("running", "requires_action")]


def answers():
    try:
        return rpc(SOCKET, "workspace/list")
    except OSError:
        return None


def stop(pattern, what):
    subprocess.run(["pkill", "-f", pattern])
    wait_until(lambda: subprocess.run(["pgrep", "-f", pattern], stdout=subprocess.DEVNULL).returncode == 1,
               f"{what} to quit", 60)


def restart():
    deadline = time.monotonic() + 600
    while ids := working():
        if time.monotonic() > deadline:
            raise RuntimeError(f"not restarted: still working: {', '.join(ids)}")
        time.sleep(1)
    stop(OX, "Ox")
    stop(OXD, "oxd")
    subprocess.run(["open", APP], check=True)
    wait_until(answers, "the new oxd to answer", 60)
    print("restarted", flush=True)


if __name__ == "__main__":
    if sys.argv[1:] == ["--detached"]:
        restart()
    else:
        with LOG.open("w") as log:
            subprocess.Popen([sys.executable, __file__, "--detached"], start_new_session=True,
                             stdin=subprocess.DEVNULL, stdout=log, stderr=log)
        print(f"Ox restarts once no session is working. {LOG} will say how it went.")
