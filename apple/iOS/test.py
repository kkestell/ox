#!/usr/bin/env python3
"""Run the iPhone UI tests on a disposable simulator.

Serves the Mac UI tests' fixtures (see apple/macOS/test.py), so each test
starts its own oxd running Ur against the stand-in model. Each oxd also serves
the iPhone connection, and the app reaches it through a proxy that delays each
chunk 150 ms in each direction, as a phone on a network does. The fixture
returns the proxy's address as endpoint.
"""

import argparse
from contextlib import contextmanager
import importlib.util
import os
from pathlib import Path
import queue
import secrets
import shutil
import signal
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
import zlib

APPLE = Path(__file__).resolve().parents[1]
DEVICE_TYPE = "com.apple.CoreSimulator.SimDeviceType.iPhone-17"

spec = importlib.util.spec_from_file_location("mac_test", APPLE / "macOS" / "test.py")
mac = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mac)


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


class PhoneDaemon(mac.Daemon):
    """A fixture's oxd, serving the iPhone connection on a port of its own behind a DelayingProxy."""

    def setup(self, spec):
        with socket.socket() as reserved:
            reserved.bind(("127.0.0.1", 0))
            port = reserved.getsockname()[1]
        self.proxy = DelayingProxy(("127.0.0.1", port))
        super().setup(dict(spec, config=dict(spec.get("config", {}), iphone_port=port)))

    def describe(self, id):
        host, port = self.proxy.address
        return dict(super().describe(id), endpoint=f"{host}:{port}")

    def close(self):
        self.proxy.close()
        super().close()


def add_photo(udid):
    """Boots the simulator and puts one photo in its library, for the tests that attach from it."""
    def chunk(kind, data):
        body = kind + data
        return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body))

    rows = b"".join(b"\0" + b"\xff\0\0" * 32 for _ in range(32))
    png = (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 32, 32, 8, 2, 0, 0, 0))
           + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b""))
    with tempfile.TemporaryDirectory() as folder:
        photo = Path(folder) / "photo.png"
        photo.write_bytes(png)
        subprocess.run(["xcrun", "simctl", "bootstatus", udid, "-b"], capture_output=True, check=True)
        subprocess.run(["xcrun", "simctl", "addmedia", udid, str(photo)], check=True)


@contextmanager
def simulator():
    """Creates an iPhone simulator on the newest iOS runtime and deletes it afterward."""
    name = f"Ox Test {secrets.token_hex(3)}"
    created = subprocess.run(["xcrun", "simctl", "create", name, DEVICE_TYPE],
                             capture_output=True, text=True, check=True)
    udid = created.stdout.strip()
    try:
        add_photo(udid)
        yield udid
    finally:
        subprocess.run(["xcrun", "simctl", "shutdown", udid], capture_output=True)
        subprocess.run(["xcrun", "simctl", "delete", udid], check=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("only", nargs="*", help="tests to run, as Class or Class/testName")
    args = parser.parse_args()
    # Stopping the run with SIGTERM still deletes the simulator and stops oxd.
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
    os.chdir(APPLE.parent)
    subprocess.run(["make", "build-go"], check=True)

    server = mac.Server(("127.0.0.1", 0), mac.Handler)
    host, port = server.server_address
    mac.Handler.endpoint = f"http://{host}:{port}/v1/chat/completions"
    mac.Handler.daemon_type = PhoneDaemon
    threading.Thread(target=server.serve_forever, daemon=True).start()
    env = dict(os.environ, TEST_RUNNER_OX_FIXTURES=f"http://{host}:{port}")
    if shutil.which("claude"):
        env["TEST_RUNNER_OX_CLAUDE"] = "1"
    try:
        with simulator() as simulator_id:
            code = subprocess.run([
                "xcodebuild", "-project", str(APPLE / "Ox.xcodeproj"), "-scheme", "Ox",
                "-destination", f"platform=iOS Simulator,id={simulator_id}",
                "-derivedDataPath", str(APPLE / "build" / "ios-tests"), "-parallel-testing-enabled", "NO",
                "CODE_SIGNING_ALLOWED=NO", "test",
                *(f"-only-testing:PhoneUITests/{name}" for name in args.only),
            ], env=env).returncode
        sys.exit(code)
    except KeyboardInterrupt:
        sys.exit(130)
    finally:
        for daemon in list(mac.Handler.daemons.values()):
            daemon.close()


if __name__ == "__main__":
    main()
