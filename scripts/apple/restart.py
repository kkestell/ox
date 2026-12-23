#!/usr/bin/env python3
"""Restart the installed Ox.app and its oxd, once no session is working.

oxd kills its sessions' commands as it stops, so this runs in a session of its
own, which outlives the Ox session that asked for it.
"""

from pathlib import Path
import subprocess
import sys
import time

from fixtures import rpc

SOCKET = Path.home() / ".local" / "state" / "ox" / "oxd.sock"
OX = "^/Applications/Ox[.]app/Contents/(MacOS/Ox|Helpers/oxd[.]app/Contents/MacOS/oxd)( |$)"


def working():
    return any(s["state"] in ("running", "requires_action")
               for w in rpc(SOCKET, "workspace/list")["workspaces"] for s in w["sessions"])


if sys.argv[1:] == ["--detached"]:
    while working():
        time.sleep(1)
    subprocess.run(["pkill", "-f", OX])
    while subprocess.run(["pgrep", "-f", OX]).returncode == 0:
        time.sleep(0.1)
    subprocess.run(["open", "/Applications/Ox.app"])
else:
    subprocess.Popen([sys.executable, __file__, "--detached"], start_new_session=True,
                     stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
