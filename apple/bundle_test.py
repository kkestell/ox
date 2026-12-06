#!/usr/bin/env python3
"""Check that opening Ox.app launches Ox while its bundled oxd runs.

Copies apple/build/Ox.app, built by make build-mac-release, under its own bundle IDs, so
open never reaches the installed Ox.app or its oxd. Starts the copy's oxd with
its menu bar item, opens the copy, and waits for Ox to start.
"""

import shutil
import subprocess
import sys

import test_support
from test_support import APPLE

APP = APPLE / "build" / "OxBundleTest.app"
HELPER = APP / "Contents" / "Helpers" / "oxd.app"
OX = APP / "Contents" / "MacOS" / "Ox"
BUNDLE_ID = "com.kkestell.ox.bundletest"


def ox_running():
    return subprocess.run(["pgrep", "-f", str(OX)], stdout=subprocess.DEVNULL).returncode == 0


def main():
    test_support.copy_app(APP, {APP: BUNDLE_ID, HELPER: BUNDLE_ID + ".oxd"})
    oxd = test_support.Oxd(HELPER / "Contents" / "MacOS" / "oxd", "oxbundle.",
                           lambda root: ["-menu-bar", f"-pi={root / 'pi' / 'ox.js'}"])
    try:
        oxd.write_config(test_support.config(test_support.MODELS[:1]))
        oxd.start()
        subprocess.run(["open", "-g", str(APP), "--args", "--socket", str(oxd.socket)], check=True)
        test_support.wait_until(ox_running, "Ox to start", 30)
        print("ok: opening Ox.app launched Ox while its oxd ran")
    except RuntimeError as error:
        print(f"FAIL: {error}", file=sys.stderr)
        sys.exit(1)
    finally:
        subprocess.run(["pkill", "-TERM", "-f", str(OX)], check=False)
        oxd.close()
        shutil.rmtree(APP, ignore_errors=True)
        subprocess.run(["defaults", "delete", BUNDLE_ID], check=False, stderr=subprocess.DEVNULL)


if __name__ == "__main__":
    main()
