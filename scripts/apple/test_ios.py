#!/usr/bin/env python3
"""Run the iPhone UI tests on the shared Ur Test simulator.

Serves the UI tests' fixtures (see fixtures.py), so each test starts its own urd. Each urd also
serves paired devices, and the app reaches it through a proxy that delays each chunk 150 ms in each
direction, as a phone on a network does. The fixture returns the urd's pairing code, at the proxy's
address, as pairing.
"""

import argparse
import os
import queue
import shutil
import signal
import socket
import subprocess
import sys
import threading
import time

import fixtures
from fixtures import APPLE, REPO


class DelayingProxy:
    """Listens on a new port and forwards each connection to target, delivering each chunk delay seconds
    late, in order, in each direction. A connection made while target is down closes at once."""

    def __init__(self, target, delay=0.15):
        self.target = target
        self.delay = delay
        self.listener = socket.socket()
        self.listener.bind(("127.0.0.1", 0))
        self.listener.listen()
        self.address = self.listener.getsockname()
        threading.Thread(target=self.accept, daemon=True).start()

    def close(self):
        self.listener.close()

    def accept(self):
        while True:
            try:
                client, _ = self.listener.accept()
            except OSError:
                return
            try:
                server = socket.create_connection(self.target)
            except OSError:
                client.close()
                continue
            threading.Thread(target=self.pipe, args=(client, server), daemon=True).start()
            threading.Thread(target=self.pipe, args=(server, client), daemon=True).start()

    def pipe(self, source, sink):
        chunks = queue.Queue()

        def deliver():
            while (chunk := chunks.get()) is not None:
                due, data = chunk
                time.sleep(max(0, due - time.monotonic()))
                try:
                    sink.sendall(data)
                except OSError:
                    break
            try:
                sink.shutdown(socket.SHUT_WR)
            except OSError:
                pass

        threading.Thread(target=deliver, daemon=True).start()
        try:
            while data := source.recv(65536):
                chunks.put((time.monotonic() + self.delay, data))
        except OSError:
            pass
        chunks.put(None)


class PhoneDaemon(fixtures.Fixture):
    """A fixture's urd, serving paired devices on a port of its own behind a DelayingProxy."""

    def __init__(self):
        super().__init__(fixtures.free_port())
        self.proxy = DelayingProxy(("127.0.0.1", self.port))

    def describe(self, id):
        return dict(super().describe(id), pairing=self.pairing(*self.proxy.address))

    def close(self):
        self.proxy.close()
        super().close()


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("only", nargs="*", help="tests to run, as Class or Class/testName")
    args = parser.parse_args()
    # Stopping the run with SIGTERM still stops urd.
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
    os.chdir(REPO)
    fixtures.build_urd()

    result = APPLE / "build" / "ios-tests.xcresult"
    try:
        with fixtures.lock_ui_tests("iOS"), fixtures.serve(PhoneDaemon) as url:
            simulator_id = fixtures.simulator("Ur Test")
            # Start with a clean app container without erasing or restarting the phone.
            subprocess.run(["xcrun", "simctl", "uninstall", simulator_id, fixtures.IOS_BUNDLE_ID], check=True)
            env = dict(os.environ, TEST_RUNNER_UR_FIXTURES=url)
            shutil.rmtree(result, ignore_errors=True)
            code = subprocess.run([
                "xcodebuild", "-project", str(APPLE / "Ur.xcodeproj"), "-scheme", "Ur",
                "-destination", f"platform=iOS Simulator,id={simulator_id}",
                "-derivedDataPath", str(APPLE / "build" / "ios-tests"), "-parallel-testing-enabled", "NO",
                "-resultBundlePath", str(result), "CODE_SIGNING_ALLOWED=NO", "test",
                *(f"-only-testing:PhoneUITests/{name}" for name in args.only),
            ], env=env).returncode
            sys.exit(code)
    except KeyboardInterrupt:
        sys.exit(130)


if __name__ == "__main__":
    main()
