#!/usr/bin/env python3
"""Have launchd run the installed Ox, now and from each login, in place of any Ox that is running.

launchd restarts oxd by itself, so this can run in an Ox session, which stops with oxd.
"""

import os
from pathlib import Path
import plistlib
import signal
import subprocess

BIN = Path.home() / ".local/bin"
LOCK = Path.home() / ".local/state/ox/oxd.lock"
DOMAIN = f"gui/{os.getuid()}"

SERVICES = {
    "com.kkestell.ox": [f"{BIN}/ox"],
    # Agents' commands get oxd's environment, so give it the one of the user's terminal.
    "com.kkestell.oxd": [os.environ["SHELL"], "-lic", f"exec '{BIN}/oxd' --remote-port 17841"],
}


def load(label, arguments):
    """Have launchd run the service as defined here."""
    plist = Path.home() / f"Library/LaunchAgents/{label}.plist"
    log = str(Path.home() / f"Library/Logs/{label}.log")
    definition = plistlib.dumps({
        "Label": label,
        "ProgramArguments": arguments,
        "KeepAlive": True,
        "StandardOutPath": log,
        "StandardErrorPath": log,
    })
    service = ["launchctl", "print", f"{DOMAIN}/{label}"]
    if subprocess.run(service, capture_output=True).returncode == 0:
        if plist.read_bytes() == definition:
            return
        subprocess.run(["launchctl", "bootout", f"{DOMAIN}/{label}"], check=True)
    plist.write_bytes(definition)
    subprocess.run(["launchctl", "bootstrap", DOMAIN, plist], check=True)


def stop_others():
    """Stop each oxd that has the lock or waits for it, but the installed one. Stop the rest of its
    process group too, which is all of `make dev`."""
    found = subprocess.run(["lsof", "-t", LOCK], capture_output=True, text=True).stdout.split()
    others = [
        int(pid) for pid in found
        if subprocess.check_output(["ps", "-o", "comm=", "-p", pid], text=True).strip()
        != f"{BIN}/oxd"
    ]
    for group in {os.getpgid(pid) for pid in others}:
        os.killpg(group, signal.SIGTERM)


# Before anything stops, so that launchd finishes the change if this stops as well.
for label, arguments in SERVICES.items():
    load(label, arguments)
stop_others()
for label in SERVICES:
    subprocess.run(["launchctl", "kickstart", "-k", f"{DOMAIN}/{label}"], check=True)
