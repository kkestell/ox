"""The iPhone app's build product and identity, disposable simulator devices
to run it on, and the pairing code that points it at an oxd, shared by the
scripts that run the iPhone app.

    scripts/iphone.py <socket> <host>   # print the oxd's pairing code, with host for the Mac's name
"""

from contextlib import contextmanager
import json
from pathlib import Path
import socket
import subprocess
import sys
import time
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
IOS_APP = ROOT / "apple/build/ios/Build/Products/Debug-iphonesimulator/Ox.app"
DEVICE_TYPE = "com.apple.CoreSimulator.SimDeviceType.iPhone-17"
BUNDLE_ID = "com.kkestell.ox"


@contextmanager
def simulator(name):
    """Creates an iPhone simulator device named name on the newest iOS runtime, yields its UDID, and shuts it down
    and deletes it afterward."""
    created = subprocess.run(["xcrun", "simctl", "create", name, DEVICE_TYPE],
                             capture_output=True, text=True, check=True)
    udid = created.stdout.strip()
    try:
        yield udid
    finally:
        # The device is already shut down when it was never booted or was shut down in Device Hub.
        subprocess.run(["xcrun", "simctl", "shutdown", udid], capture_output=True)
        subprocess.run(["xcrun", "simctl", "delete", udid], capture_output=True, check=True)


def pairing(sock, host, port=None, timeout=60):
    """Returns the pairing code of the oxd at socket sock, waiting up to timeout seconds for it to listen, with
    host, and port when given, in place of the Mac's. The app takes the code as its -pairing launch argument."""
    deadline = time.monotonic() + timeout
    while True:
        try:
            with socket.socket(socket.AF_UNIX) as connection:
                connection.settimeout(10)
                connection.connect(str(sock))
                request = dict(jsonrpc="2.0", id=1, method="iphone/pairing", params={})
                connection.sendall((json.dumps(request) + "\n").encode())
                with connection.makefile() as messages:
                    reply = next(reply for line in messages if (reply := json.loads(line)).get("id") == 1)
            break
        except (OSError, StopIteration):
            if time.monotonic() > deadline:
                raise
            time.sleep(0.2)
    code = urlsplit(reply["result"]["code"])
    return code._replace(netloc=f"{host}:{port or code.port}").geturl()


if __name__ == "__main__":
    print(pairing(*sys.argv[1:3]))
