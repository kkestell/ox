#!/usr/bin/env python3
"""Run the Mac UI tests.

Builds oxd, ur, and Ox.app, copies Ox.app under its own bundle ID so the tests
never touch the installed Ox or its settings, and serves the tests the fixtures
in apple/test_support.py.
"""

import argparse
import fcntl
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import threading

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import test_support
from test_support import APPLE, REPO

TEST_APP = APPLE / "build" / "OxUITest.app"
BUNDLE_ID = "com.kkestell.ox.uitest"
LSREGISTER = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"


def build_test_app():
    subprocess.run(["make", "build-go", "build-mac"], cwd=REPO, check=True)
    test_support.copy_app(TEST_APP, {TEST_APP: BUNDLE_ID})
    # LaunchServices can register the copy before its bundle ID changes, and
    # XCTest finds the app it launches by the ID LaunchServices holds.
    subprocess.run([LSREGISTER, "-f", str(TEST_APP)], check=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("only", nargs="*", help="tests to run, as Class or Class/testName")
    parser.add_argument("--serve", action="store_true", help="only serve fixtures, for running the tests from Xcode")
    parser.add_argument("--no-build", action="store_true", help="use the existing build")
    args = parser.parse_args()
    # Every Mac run shares OxUITest.app, its bundle ID, and the pointer and
    # keyboard, so one runs at a time. The lock ends with the process.
    lock = open(Path(tempfile.gettempdir()) / "ox-mac-ui-tests.lock", "w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        print("Waiting for another Mac UI test run to finish.", flush=True)
        fcntl.flock(lock, fcntl.LOCK_EX)
    if not args.no_build:
        build_test_app()
    # Leftover test apps from an interrupted run would block XCUITest's launch.
    subprocess.run(["pkill", "-f", str(TEST_APP / "Contents" / "MacOS" / "Ox")], check=False)
    # The test app's own defaults, such as the Settings window's last tab,
    # start empty each run.
    subprocess.run(["defaults", "delete", BUNDLE_ID], check=False, stderr=subprocess.DEVNULL)

    try:
        with test_support.serve() as fixtures:
            if args.serve:
                print(f"Serving fixtures at {fixtures}; set OX_FIXTURES to it in the scheme. Interrupt to stop.")
                threading.Event().wait()
            result = APPLE / "build" / "mac-ui-tests.xcresult"
            shutil.rmtree(result, ignore_errors=True)
            env = dict(os.environ, TEST_RUNNER_OX_FIXTURES=fixtures, TEST_RUNNER_OX_TEST_APP=str(TEST_APP))
            if shutil.which("claude"):
                env["TEST_RUNNER_OX_CLAUDE"] = "1"
            command = ["xcodebuild", "-project", str(APPLE / "Ox.xcodeproj"), "-scheme", "MacUITests",
                       "-destination", "platform=macOS", "-derivedDataPath", str(APPLE / "build" / "mac-ui-tests"),
                       "-resultBundlePath", str(result), "test"]
            command += [f"-only-testing:MacUITests/{name}" for name in args.only]
            code = subprocess.run(command, env=env).returncode
            print(f"Results, with a screenshot of each failure: {result}")
            sys.exit(code)
    except KeyboardInterrupt:
        sys.exit(130)
    finally:
        subprocess.run(["pkill", "-f", str(TEST_APP / "Contents" / "MacOS" / "Ox")], check=False)


if __name__ == "__main__":
    main()
