"""Run services as one stack that rebuilds and restarts what changed."""

import asyncio
from dataclasses import dataclass, field
import hashlib
import os
import signal
import subprocess
import threading


@dataclass
class Service:
    name: str
    command: str
    args: list[str] = field(default_factory=list)
    # starts lists the executables the service starts, whose change restarts it.
    starts: list[str] = field(default_factory=list)
    detached: bool = False


def service_hash(service):
    """Hash a service's command together with each executable it starts."""
    digest = hashlib.sha256()
    for path in [service.command, *service.starts]:
        with open(path, "rb") as f:
            digest.update(f.read())
    return digest.hexdigest()


class Failed(Exception):
    pass


class Process:
    """A child process in its own session, whose exit status resolves exited:
    the status, or the negative number of the signal that ended it."""

    def __init__(self, command, args=()):
        loop = asyncio.get_running_loop()
        self.command = command
        popen = subprocess.Popen([command, *args], stdin=subprocess.DEVNULL, start_new_session=True)
        self.pid = popen.pid
        self.exited = loop.create_future()

        def wait():
            code = popen.wait()
            loop.call_soon_threadsafe(self.exited.set_result, code)

        threading.Thread(target=wait, daemon=True).start()

    def kill(self, signum):
        if not self.exited.done():
            try:
                os.kill(self.pid, signum)
            except ProcessLookupError:
                pass


async def stop_process(proc, signum=signal.SIGTERM):
    """Send signum to proc unless it has exited, and wait for its exit. An exit
    with status 0, on signum, or with status 128 plus its number, as a process
    that handles the signal exits, returns. Any other raises Failed, such as
    the status 66 of a race report."""
    proc.kill(signum)
    code = await proc.exited
    if code in (0, -signum, 128 + signum):
        return
    if code > 0:
        raise Failed(f"{proc.command} exited with status {code}")
    raise Failed(f"{proc.command} exited on {signal.Signals(-code).name}")


@dataclass
class Record:
    service: Service
    proc: Process | None = None
    hash: str | None = None


class Stack:
    """Runs the services as one stack, whose exit code result resolves.

    An exit the stack did not cause stops every service, except the exit of a
    detached service, which is logged and leaves the others running. The code
    resolves once every process the stack stopped, on a restart or a shutdown,
    has exited, and is 1 when any of them failed. request_rebuild rebuilds with
    the build command line, restarts the services whose binary changed, or any
    of the executables a service lists in starts, and starts each detached
    service that is not running. A service's current process and hash belong to
    its record, and only a start or restart replaces them.

    The services run in their own sessions, so a terminal's signals reach only
    the stack, which sends every signal they receive. A SIGINT while the stack
    is stopping goes on to every process the stack has stopped that has not
    exited, including one a restart is retiring, which ends oxd at once.
    """

    def __init__(self, build, log=print):
        self.build = build
        self.log = log
        self.stopping = False
        self.rebuilding = None
        self.result = asyncio.get_running_loop().create_future()
        self.records = []
        # stops holds every process the stack has stopped whose exit is in
        # flight or failed, with the task that waits for it.
        self.stops = []

    def add(self, service):
        record = Record(service)
        self.records.append(record)
        self.start(record)

    def receive(self, signum):
        """Handle a signal the stack receives."""
        if signum == signal.SIGINT:
            self.interrupt()
        elif signum == signal.SIGTERM:
            self.stop(143)
        elif signum == signal.SIGHUP:
            self.stop(129)
        elif signum == signal.SIGUSR2:
            self.request_rebuild()

    def interrupt(self):
        if not self.stopping:
            self.stop(130, signal.SIGINT)
            return
        for proc, _ in self.stops:
            proc.kill(signal.SIGINT)

    def retire(self, proc, signum):
        task = asyncio.ensure_future(stop_process(proc, signum))
        entry = (proc, task)
        self.stops.append(entry)

        # A clean exit needs no later judgment; an in-flight or failed one stays.
        def done(task):
            if task.exception() is None:
                self.stops.remove(entry)

        task.add_done_callback(done)
        return task

    def stop(self, code, signum=signal.SIGTERM):
        """End the stack: signal each current process, wait for every stopped
        process to exit, and resolve code, or 1 when any of them failed."""
        if self.stopping:
            return
        self.stopping = True
        for record in self.records:
            if record.proc:
                self.retire(record.proc, signum)
        asyncio.ensure_future(self._finish(code))

    async def _finish(self, code):
        results = await asyncio.gather(*(task for _, task in self.stops), return_exceptions=True)
        failures = [result for result in results if isinstance(result, Exception)]
        for failure in failures:
            self.log(str(failure))
        self.result.set_result(1 if failures else code)

    def start(self, record):
        service = record.service
        try:
            proc = Process(service.command, service.args)
        except OSError as error:
            print(error)
            record.proc = None
            self.stop(1)
            return
        record.proc = proc
        record.hash = service_hash(service)

        # An exit is expected exactly when the service has moved off this process.
        def exited(future):
            if record.proc is not proc:
                return
            record.proc = None
            if service.detached:
                self.log(f"{service.name} exited")
            else:
                code = future.result()
                self.stop(code if code >= 0 else 1)

        proc.exited.add_done_callback(exited)

    async def restart(self, record):
        old = record.proc
        record.proc = None
        try:
            await self.retire(old, signal.SIGTERM)
        except Failed:
            self.stop(1)
            return
        if self.stopping:
            return
        self.start(record)
        self.log(f"restarted {record.service.name}")

    async def rebuild(self):
        if await asyncio.to_thread(subprocess.call, self.build, shell=True) != 0:
            self.log("build failed; nothing restarted")
            return
        changed = False
        for record in self.records:
            if self.stopping:
                return
            # Only a detached service is not running while the stack runs.
            if not record.proc:
                changed = True
                self.start(record)
                self.log(f"started {record.service.name}")
                continue
            if service_hash(record.service) == record.hash:
                continue
            changed = True
            await self.restart(record)
        if not changed:
            self.log("nothing changed")

    def request_rebuild(self):
        if self.stopping:
            return
        if self.rebuilding:
            self.log("a rebuild is in progress")
            return
        self.log("rebuilding")
        self.rebuilding = asyncio.ensure_future(self.rebuild())
        self.rebuilding.add_done_callback(lambda _: setattr(self, "rebuilding", None))


def connect(stack, input):
    """Deliver the stack's SIGINT, SIGTERM, SIGHUP, and SIGUSR2 to it, and
    rebuild on each line of input."""
    loop = asyncio.get_running_loop()
    for signum in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP, signal.SIGUSR2):
        loop.add_signal_handler(signum, stack.receive, signum)

    # A line typed while dev.py exits finds the loop closed.
    def read():
        for _ in input:
            try:
                loop.call_soon_threadsafe(stack.request_rebuild)
            except RuntimeError:
                return

    threading.Thread(target=read, daemon=True).start()
