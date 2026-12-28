#!/usr/bin/env python3
"""Sign the programs in the directory given, install them in ~/.local/bin and have launchd run Ox,
now and from each login, in place of any Ox that is running. Leave a service that already runs the
installed program alone.

launchd restarts oxd by itself, so this can run in an Ox session, which stops with oxd.
"""

import ctypes
import os
from pathlib import Path
import plistlib
import re
import signal
import subprocess
import sys

SIGN = Path(__file__).with_name("sign.sh")
BIN = Path.home() / ".local/bin"
LOCK = Path.home() / ".local/state/ox/oxd.lock"
DOMAIN = f"gui/{os.getuid()}"
# From the kernel's sys/codesign.h.
CS_OPS_CDHASH = 5

# All that is installed.
PROGRAMS = ["ox", "oxd", "ox-agent"]
SERVICES = {
    "com.kkestell.ox": [f"{BIN}/ox"],
    # Agents' commands get oxd's environment, so give it the one of the user's terminal.
    "com.kkestell.oxd": [os.environ["SHELL"], "-lic", f"exec '{BIN}/oxd' --remote-port 17841"],
}


def sign(program):
    subprocess.run([SIGN, "--identifier", f"com.kkestell.{program.name}", program], check=True)


def requirement(program):
    """What macOS knows the program by: a later build is the same program if it meets this too."""
    return subprocess.check_output(
        ["codesign", "-d", "-r-", program], stderr=subprocess.DEVNULL, text=True
    )


def has_certificate():
    identities = ["security", "find-identity", "-v", "-p", "codesigning"]
    return '"Apple Development: ' in subprocess.check_output(identities, text=True)


def install(build, destination):
    """Sign the programs in `build`, then copy them to `destination`.

    Without a certificate's signature macOS knows a program by the hash of its code, so it takes each
    build for another program: it tells the user again that "ox" can run in the background, may
    refuse to start it, and forgets the permissions the user gave it.
    """
    programs = [build / name for name in PROGRAMS]
    for program in programs:
        sign(program)
    unknown = [program.name for program in programs if "cdhash" in requirement(program)]
    if unknown and has_certificate():
        sys.exit(f"not installed: no certificate signed {', '.join(unknown)}")
    if unknown:
        print("No Apple Development certificate: macOS will take each install for new programs")
    destination.mkdir(parents=True, exist_ok=True)
    # -S puts each in place whole, as a new file, since macOS kills a program whose file changes.
    subprocess.run(["install", "-S", *programs, destination], check=True)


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


def is_current(label):
    """Whether the service runs the program now installed, by the hash of its code."""
    service = subprocess.check_output(["launchctl", "print", f"{DOMAIN}/{label}"], text=True)
    pid = re.search(r"^\tpid = (\d+)$", service, re.MULTILINE)
    running = ctypes.create_string_buffer(20)
    if not pid or ctypes.CDLL(None).csops(int(pid[1]), CS_OPS_CDHASH, running, len(running)) != 0:
        return False
    program = BIN / label.rpartition(".")[2]
    signature = subprocess.run(
        ["codesign", "-dvvv", program], check=True, capture_output=True, text=True
    )
    return f"CDHash={running.raw.hex()}\n" in signature.stderr


def main():
    install(Path(sys.argv[1]), BIN)
    # Before anything stops, so that launchd finishes the change if this stops as well.
    for label, arguments in SERVICES.items():
        load(label, arguments)
    stop_others()
    for label in SERVICES:
        if is_current(label):
            print(f"{label} already runs this build")
            continue
        print(f"Restarting {label}", flush=True)
        subprocess.run(["launchctl", "kickstart", "-k", f"{DOMAIN}/{label}"], check=True)


if __name__ == "__main__":
    main()
