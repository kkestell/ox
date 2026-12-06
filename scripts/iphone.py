"""The iPhone app's build product and identity, and disposable simulator
devices to run it on, shared by the scripts that run the iPhone app."""

from contextlib import contextmanager
from pathlib import Path
import subprocess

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
