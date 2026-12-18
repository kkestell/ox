//! The holder's single-threaded event loop. Only this thread signals and reaps the child.

use std::fs::{self, DirBuilder, File};
use std::io::{self, PipeReader, Read, Write};
use std::os::fd::{AsRawFd, IntoRawFd};
use std::os::unix::fs::DirBuilderExt;
use std::os::unix::net::{UnixListener, UnixStream};
use std::os::unix::process::ExitStatusExt;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, ExitCode, Stdio};
use std::sync::atomic::{AtomicI32, Ordering};
use std::time::{Duration, Instant};

use crate::layout::{self, CONTROL, INPUT, LOCK, STOP};
use crate::{ChildExit, ExitRecord, Id};

/// Default maximum bytes per output segment.
const SEGMENT_SIZE: u64 = 256 * 1024;
/// Time between asking the child to terminate and killing it.
const KILL_DELAY: Duration = Duration::from_secs(5);
/// Maximum drain time when a descendant inherits the output pipe.
const OUTPUT_GRACE: Duration = Duration::from_secs(1);
/// Maximum input buffered while the child is not reading.
const INPUT_BUFFER: usize = 64 * 1024;
/// Maximum bytes in a control command, including the newline.
const COMMAND_LIMIT: usize = 16;
/// Maximum output copied per turn before servicing other descriptors.
const OUTPUT_BUFFER: usize = 64 * 1024;

/// Runs a holder: the whole of the `ur-hold` binary.
///
/// Arguments: `[--current-dir <dir>] [--segment-size <bytes>] [--kill-delay <milliseconds>]`
/// `[--output-grace <milliseconds>] <holders> <id> <program> [<argument>...]`.
/// Call once, in a dedicated process: this creates a session, installs a `SIGCHLD`
/// handler, closes inherited descriptors above 2 and redirects standard error on publication.
pub fn run() -> ExitCode {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let mut args = args.as_slice();
    let mut current_dir = None;
    let mut size = SEGMENT_SIZE;
    let mut kill_delay = KILL_DELAY;
    let mut output_grace = OUTPUT_GRACE;
    while let [flag, value, rest @ ..] = args
        && flag.as_encoded_bytes().starts_with(b"--")
    {
        args = rest;
        if flag == "--current-dir" {
            current_dir = Some(value);
            continue;
        }
        let Some(n) = value.to_str().and_then(|s| s.parse().ok()) else {
            return usage();
        };
        match flag.to_str() {
            Some("--segment-size") if n > 0 => size = n,
            Some("--kill-delay") => kill_delay = Duration::from_millis(n),
            Some("--output-grace") => output_grace = Duration::from_millis(n),
            _ => return usage(),
        }
    }
    let [holders, id, program, args @ ..] = args else {
        return usage();
    };
    let Some(id) = id.to_str().and_then(|s| s.parse().ok()) else {
        return usage();
    };
    let mut command = Command::new(program);
    command.args(args);
    if let Some(dir) = current_dir {
        command.current_dir(dir);
    }
    match start(
        Path::new(holders),
        &id,
        &mut command,
        size,
        kill_delay,
        output_grace,
    ) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("ur-hold: {error}");
            ExitCode::FAILURE
        }
    }
}

fn usage() -> ExitCode {
    eprintln!(
        "usage: ur-hold [--current-dir <dir>] [--segment-size <bytes>] [--kill-delay <milliseconds>] \
               [--output-grace <milliseconds>] <holders> <id> <program> [<argument>...]"
    );
    ExitCode::from(2)
}

// A concurrent accept in the starter can leak a socket across exec on macOS.
fn close_inherited() -> io::Result<()> {
    let mut descriptors = Vec::new();
    for entry in fs::read_dir("/dev/fd")? {
        if let Some(fd) = entry?
            .file_name()
            .to_str()
            .and_then(|s| s.parse::<i32>().ok())
            && fd > libc::STDERR_FILENO
        {
            descriptors.push(fd);
        }
    }
    for fd in descriptors {
        // SAFETY: This dedicated process is still single-threaded and owns no
        // such descriptors. The directory's own descriptor is already closed.
        unsafe { libc::close(fd) };
    }
    Ok(())
}

fn start(
    holders: &Path,
    id: &Id,
    command: &mut Command,
    size: u64,
    kill_delay: Duration,
    output_grace: Duration,
) -> io::Result<()> {
    close_inherited()?;
    #[cfg(not(ur_skip_setsid))]
    // SAFETY: setsid takes no arguments and changes only our own session.
    check(unsafe { libc::setsid() })?;
    let pending = holders.join(id.pending());
    let dir = holders.join(id.as_str());
    DirBuilder::new().mode(0o700).create(&pending)?;
    let lock = File::create_new(pending.join(LOCK))?;
    lock.try_lock()?;
    layout::write_metadata(&pending)?;
    let input = listen(&pending.join(INPUT))?;
    let ctl = listen(&pending.join(CONTROL))?;
    let segment = File::create_new(pending.join(layout::segment(0)))?;
    let null = File::options().write(true).open("/dev/null")?;
    let wake = child_notifications()?;
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let stdin = child.stdin.take().expect("spawned with piped stdin");
    let mut holder = Serve {
        dir,
        child,
        wake,
        ctl,
        watchers: Vec::new(),
        input: Some(Input::new(stdin, input)),
        segment,
        size,
        end: 0,
        kill_delay,
        output_grace,
        state: ChildState::Running,
    };
    let result = holder
        .publish(&pending, &null)
        .and_then(|()| holder.serve());
    if result.is_err() && !matches!(holder.state, ChildState::Exited(..)) {
        let _ = holder.child.kill();
        let _ = holder.child.wait();
    }
    drop(lock);
    result
}

struct Serve {
    dir: PathBuf,
    child: Child,
    wake: PipeReader,
    ctl: UnixListener,
    watchers: Vec<Watcher>,
    input: Option<Input>,
    segment: File,
    size: u64,
    end: u64,
    kill_delay: Duration,
    output_grace: Duration,
    state: ChildState,
}

enum ChildState {
    Running,
    Stopping(Instant),
    Killed,
    Exited(ChildExit, Instant),
}

impl Serve {
    fn publish(&self, pending: &Path, null: &File) -> io::Result<()> {
        nonblocking(&self.input.as_ref().expect("input starts open").stdin)?;
        layout::write_child(pending, self.child.id())?;
        fs::rename(pending, &self.dir)?;
        // SAFETY: null is open; we own standard error, the starter's readiness pipe.
        check(unsafe { libc::dup2(null.as_raw_fd(), libc::STDERR_FILENO) })?;
        Ok(())
    }

    fn serve(&mut self) -> io::Result<()> {
        let mut fds = Vec::new();
        let mut buf = vec![0; OUTPUT_BUFFER];
        let mut tail = Vec::new();
        let mut input_failed = false;
        loop {
            fds.clear();
            fds.push(readable(&self.wake));
            fds.extend(self.child.stdout.iter().map(readable));
            let stderr_index = fds.len();
            fds.extend(self.child.stderr.iter().map(readable));
            if let Some(input) = &self.input {
                input.interests(&mut fds);
            }
            fds.push(readable(&self.ctl));
            for watcher in &self.watchers {
                let mut fd = readable(&watcher.stream);
                if !watcher.unsent.is_empty() {
                    fd.events |= libc::POLLOUT;
                }
                fds.push(fd);
            }
            let deadline = match self.state {
                ChildState::Stopping(at) | ChildState::Exited(_, at) => Some(at),
                ChildState::Running | ChildState::Killed => None,
            };
            wait(&mut fds, deadline)?;
            if fds[0].revents != 0 {
                self.wake.read_exact(&mut [0])?;
                self.reap()?;
            }
            if let Some(stdout) = &mut self.child.stdout
                && fds[1].revents != 0
            {
                let n = stdout.read(&mut buf)?;
                if n == 0 {
                    self.child.stdout = None;
                } else {
                    self.append(&buf[..n])?;
                }
            }
            if let Some(stderr) = &mut self.child.stderr
                && fds[stderr_index].revents != 0
            {
                let n = stderr.read(&mut buf)?;
                if n == 0 {
                    self.child.stderr = None;
                } else {
                    let take = n.min(layout::STDERR_LIMIT);
                    tail.drain(..(tail.len() + take).saturating_sub(layout::STDERR_LIMIT));
                    tail.extend_from_slice(&buf[n - take..n]);
                }
            }
            self.control()?;
            if let Some(input) = &mut self.input
                && !input.pump()?
            {
                self.input = None;
                // The pipe may break before SIGCHLD wakes us for an ordinary exit.
                self.reap()?;
                input_failed = self.stop()?;
            }
            if let Some(exit) = self.check_deadlines(Instant::now())? {
                fs::write(self.dir.join(layout::STDERR), tail)?;
                return ExitRecord {
                    exit,
                    end: self.end,
                    input_failed,
                }
                .publish(&self.dir);
            }
        }
    }

    fn check_deadlines(&mut self, now: Instant) -> io::Result<Option<ChildExit>> {
        match self.state {
            ChildState::Stopping(at) if now >= at => {
                self.signal(libc::SIGKILL)?;
                self.state = ChildState::Killed;
                self.input = None;
            }
            ChildState::Exited(exit, at)
                if (self.child.stdout.is_none() && self.child.stderr.is_none()) || now >= at =>
            {
                return Ok(Some(exit));
            }
            _ => {}
        }
        Ok(None)
    }

    fn reap(&mut self) -> io::Result<()> {
        if matches!(self.state, ChildState::Exited(..)) {
            return Ok(());
        }
        if let Some(status) = self.child.try_wait()? {
            let exit = match status.code() {
                Some(code) => ChildExit::Code(code),
                None => ChildExit::Signal(status.signal().expect("terminated by a signal")),
            };
            self.state = ChildState::Exited(exit, Instant::now() + self.output_grace);
            self.input = None;
        }
        Ok(())
    }

    fn append(&mut self, mut bytes: &[u8]) -> io::Result<()> {
        while !bytes.is_empty() {
            let used = self.end % self.size;
            if used == 0 && self.end != 0 {
                self.segment = File::create_new(self.dir.join(layout::segment(self.end)))?;
            }
            let n = bytes
                .len()
                .min(usize::try_from(self.size - used).unwrap_or(usize::MAX));
            self.segment.write_all(&bytes[..n])?;
            self.end += n as u64;
            bytes = &bytes[n..];
        }
        Ok(())
    }

    fn signal(&self, signal: i32) -> io::Result<()> {
        let pid = i32::try_from(self.child.id()).expect("PID fits pid_t");
        // SAFETY: this is our unreaped child; only this thread can reap it.
        check(unsafe { libc::kill(pid, signal) })?;
        Ok(())
    }

    fn control(&mut self) -> io::Result<()> {
        while let Some(stream) = accept(&self.ctl)? {
            self.watchers.push(Watcher {
                stream,
                sent: None,
                unsent: Vec::new(),
                command: Vec::new(),
            });
        }
        let mut stop = false;
        self.watchers
            .retain_mut(|w| w.exchange(self.end, &mut stop));
        if stop {
            self.stop()?;
        }
        Ok(())
    }

    fn stop(&mut self) -> io::Result<bool> {
        if !matches!(self.state, ChildState::Running) {
            return Ok(false);
        }
        self.signal(libc::SIGTERM)?;
        self.state = ChildState::Stopping(Instant::now() + self.kill_delay);
        Ok(true)
    }
}

/// Forwards one input connection at a time. Later connections wait in the socket backlog.
struct Input {
    stdin: ChildStdin,
    listener: UnixListener,
    writer: Option<UnixStream>,
    pending: Vec<u8>,
}

impl Input {
    fn new(stdin: ChildStdin, listener: UnixListener) -> Self {
        Self {
            stdin,
            listener,
            writer: None,
            pending: Vec::with_capacity(INPUT_BUFFER),
        }
    }

    fn interests(&self, fds: &mut Vec<libc::pollfd>) {
        if !self.pending.is_empty() {
            let mut fd = readable(&self.stdin);
            fd.events = libc::POLLOUT;
            fds.push(fd);
        }
        // A queued connection keeps the listener readable, so poll it only when idle.
        match &self.writer {
            None => fds.push(readable(&self.listener)),
            Some(writer) if self.pending.len() < INPUT_BUFFER => fds.push(readable(writer)),
            Some(_) => {}
        }
    }

    /// Returns false if the holder can no longer forward input.
    fn pump(&mut self) -> io::Result<bool> {
        while !self.pending.is_empty() {
            match self.stdin.write(&self.pending) {
                Ok(0) => return Ok(false),
                Ok(n) => {
                    self.pending.drain(..n);
                }
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => break,
                Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
                Err(_) => return Ok(false),
            }
        }
        if self.writer.is_none() {
            self.writer = accept(&self.listener)?;
        }
        let Some(writer) = &mut self.writer else {
            return Ok(true);
        };
        let mut buf = [0; 8192];
        while self.pending.len() < INPUT_BUFFER {
            let room = buf.len().min(INPUT_BUFFER - self.pending.len());
            match writer.read(&mut buf[..room]) {
                Ok(n) if n > 0 => self.pending.extend_from_slice(&buf[..n]),
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => break,
                _ => {
                    self.writer = None;
                    // Yield even if more connections are queued. Empty ones cost no buffer space.
                    break;
                }
            }
        }
        Ok(true)
    }
}

struct Watcher {
    stream: UnixStream,
    sent: Option<u64>,
    unsent: Vec<u8>,
    command: Vec<u8>,
}

impl Watcher {
    fn receive(&mut self, stop: &mut bool) -> bool {
        let mut buf = [0; 256];
        let n = match self.stream.read(&mut buf) {
            Ok(0) => return false,
            Ok(n) => n,
            Err(e) => return e.kind() == io::ErrorKind::WouldBlock,
        };
        for &byte in &buf[..n] {
            self.command.push(byte);
            if self.command.len() > COMMAND_LIMIT {
                return false;
            }
            if byte == b'\n' {
                if self.command != STOP {
                    return false;
                }
                *stop = true;
                self.command.clear();
            }
        }
        true
    }

    fn exchange(&mut self, end: u64, stop: &mut bool) -> bool {
        if !self.receive(stop) {
            return false;
        }
        // Finish a partial line before sending the newest offset to a slow follower.
        loop {
            if self.unsent.is_empty() {
                if self.sent == Some(end) {
                    return true;
                }
                self.unsent = format!("{end}\n").into_bytes();
                self.sent = Some(end);
            }
            match self.stream.write(&self.unsent) {
                Ok(0) => return false,
                Ok(n) => {
                    self.unsent.drain(..n);
                }
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => return true,
                Err(_) => {
                    // A one-shot client may have sent its command and closed during the write.
                    self.receive(stop);
                    return false;
                }
            }
        }
    }
}

fn listen(path: &Path) -> io::Result<UnixListener> {
    let listener = UnixListener::bind(path)?;
    listener.set_nonblocking(true)?;
    Ok(listener)
}

/// Returns the next queued connection, nonblocking, or `None` if there is none.
fn accept(listener: &UnixListener) -> io::Result<Option<UnixStream>> {
    loop {
        match listener.accept() {
            Ok((stream, _)) => {
                stream.set_nonblocking(true)?;
                return Ok(Some(stream));
            }
            Err(e) if e.kind() == io::ErrorKind::WouldBlock => return Ok(None),
            Err(e) if e.kind() == io::ErrorKind::ConnectionAborted => {}
            Err(e) => return Err(e),
        }
    }
}

pub(crate) fn readable(fd: &impl AsRawFd) -> libc::pollfd {
    libc::pollfd {
        fd: fd.as_raw_fd(),
        events: libc::POLLIN,
        revents: 0,
    }
}

pub(crate) fn wait(fds: &mut [libc::pollfd], deadline: Option<Instant>) -> io::Result<()> {
    let count = fds.len().try_into().expect("descriptor count fits nfds_t");
    loop {
        let timeout = deadline.map_or(-1, |at| {
            i32::try_from(
                at.saturating_duration_since(Instant::now())
                    .as_nanos()
                    .div_ceil(1_000_000),
            )
            .unwrap_or(i32::MAX)
        });
        // SAFETY: count is the length of this exclusive array, valid throughout poll.
        if unsafe { libc::poll(fds.as_mut_ptr(), count, timeout) } >= 0 {
            return Ok(());
        }
        let error = io::Error::last_os_error();
        if error.kind() != io::ErrorKind::Interrupted {
            return Err(error);
        }
    }
}

fn check(result: i32) -> io::Result<i32> {
    if result == -1 {
        Err(io::Error::last_os_error())
    } else {
        Ok(result)
    }
}

fn nonblocking(file: &impl AsRawFd) -> io::Result<()> {
    let fd = file.as_raw_fd();
    // SAFETY: file owns fd; F_GETFL takes no argument, F_SETFL takes an integer.
    unsafe {
        let flags = check(libc::fcntl(fd, libc::F_GETFL))?;
        check(libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK))?
    };
    Ok(())
}

static WAKE_WRITER: AtomicI32 = AtomicI32::new(-1);

extern "C" fn wake(_: libc::c_int) {
    // SAFETY: write is async-signal-safe. The byte is valid and the nonblocking
    // descriptor stays open for the process lifetime. A full pipe already wakes poll.
    unsafe { libc::write(WAKE_WRITER.load(Ordering::Relaxed), b"!".as_ptr().cast(), 1) };
}

fn child_notifications() -> io::Result<PipeReader> {
    let (reader, writer) = io::pipe()?;
    nonblocking(&writer)?;
    WAKE_WRITER.store(writer.into_raw_fd(), Ordering::Relaxed);
    // SAFETY: a zeroed sigaction is valid on macOS and Linux. The handler has
    // the one-argument C ABI and uses only a lock-free atomic load and write.
    unsafe {
        let mut action: libc::sigaction = std::mem::zeroed();
        action.sa_sigaction = wake as *const () as libc::sighandler_t;
        action.sa_flags = libc::SA_NOCLDSTOP | libc::SA_RESTART;
        check(libc::sigemptyset(&raw mut action.sa_mask))?;
        check(libc::sigaction(
            libc::SIGCHLD,
            &raw const action,
            std::ptr::null_mut(),
        ))?
    };
    Ok(reader)
}

#[cfg(test)]
mod tests {
    use std::io::ErrorKind::WouldBlock;
    use std::net::Shutdown;
    use std::os::fd::OwnedFd;
    use std::{sync::mpsc, thread};

    use rustix::net::sockopt::set_socket_send_buffer_size;
    use rustix::process::{Pid, WaitId, WaitIdOptions, waitid};

    use super::*;

    const HANG: Duration = Duration::from_secs(60);

    struct Held {
        holder: Serve,
        _dir: tempfile::TempDir,
    }

    impl Drop for Held {
        fn drop(&mut self) {
            let _ = self.holder.child.kill();
            let _ = self.holder.child.wait();
        }
    }

    fn held(script: &str) -> io::Result<(Held, io::PipeWriter)> {
        let root = tempfile::tempdir_in("/tmp")?;
        let dir = root.path().to_owned();
        let ctl = listen(&dir.join(CONTROL))?;
        let input = listen(&dir.join(INPUT))?;
        let segment = File::create(dir.join("out-0"))?;
        let (wake, writer) = io::pipe()?;
        let mut child = Command::new("/bin/sh")
            .args(["-c", script])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()?;
        let input = Some(Input::new(child.stdin.take().unwrap(), input));
        let holder = Serve {
            dir,
            child,
            wake,
            ctl,
            watchers: Vec::new(),
            input,
            segment,
            size: SEGMENT_SIZE,
            end: 0,
            kill_delay: KILL_DELAY,
            output_grace: OUTPUT_GRACE,
            state: ChildState::Running,
        };
        Ok((Held { holder, _dir: root }, writer))
    }

    fn wait_readable(pipe: &impl AsRawFd) -> io::Result<()> {
        let mut fds = [readable(pipe)];
        wait(&mut fds, Some(Instant::now() + HANG))?;
        assert_ne!(fds[0].revents, 0);
        Ok(())
    }

    fn stop_when_ready(h: &mut Serve) -> io::Result<Instant> {
        let stdout = h.child.stdout.as_mut().unwrap();
        wait_readable(stdout)?;
        let mut ready = [0];
        stdout.read_exact(&mut ready)?;
        assert_eq!(&ready, b"!");
        assert!(h.stop()?);
        let ChildState::Stopping(at) = h.state else {
            panic!("no TERM deadline")
        };
        Ok(at)
    }

    fn wait_for_exit(child: &Child) -> io::Result<()> {
        // The scripts blocked on read keep stderr open and silent until exit.
        wait_readable(child.stderr.as_ref().unwrap())?;
        let id = WaitId::Pid(Pid::from_child(child));
        waitid(id, WaitIdOptions::EXITED | WaitIdOptions::NOWAIT)?.unwrap();
        Ok(())
    }

    fn just_before(at: Instant) -> Instant {
        at.checked_sub(Duration::from_nanos(1)).unwrap()
    }

    #[test]
    fn stop_is_once_through_kill_and_reap() -> io::Result<()> {
        let (mut held, _wake) = held("trap '' TERM; printf '!'; read line")?;
        let h = &mut held.holder;
        let at = stop_when_ready(h)?;
        assert!(!h.stop()?);
        assert_eq!(h.check_deadlines(just_before(at))?, None);
        assert!(matches!(h.state, ChildState::Stopping(deadline) if deadline == at));
        assert!(h.input.is_some());
        assert_eq!(h.check_deadlines(at)?, None);
        assert!(matches!(h.state, ChildState::Killed));
        assert!(h.input.is_none());
        assert!(!h.stop()?);
        wait_for_exit(&h.child)?;
        h.reap()?;
        assert!(!h.stop()?);
        assert_eq!(h.child.stdout.take().unwrap().read(&mut [0])?, 0);
        assert_eq!(h.child.stderr.take().unwrap().read(&mut [0])?, 0);
        assert_eq!(h.check_deadlines(at)?, Some(ChildExit::Signal(9)));
        Ok(())
    }

    #[test]
    fn exit_waits_for_both_pipes_or_grace() -> io::Result<()> {
        let (mut held, _wake) = held("printf '!'; read line")?;
        let h = &mut held.holder;
        let kill = stop_when_ready(h)?;
        wait_for_exit(&h.child)?;
        assert_eq!(h.child.stdout.as_mut().unwrap().read(&mut [0])?, 0);
        assert_eq!(h.child.stderr.as_mut().unwrap().read(&mut [0])?, 0);

        let check = |h: &mut Serve, now, open, drained| -> io::Result<()> {
            assert_eq!(h.check_deadlines(now)?, open);
            let stdout = h.child.stdout.take();
            assert_eq!(h.check_deadlines(now)?, open);
            let stderr = h.child.stderr.take();
            assert_eq!(h.check_deadlines(now)?, drained);
            h.child.stdout = stdout;
            assert_eq!(h.check_deadlines(now)?, open);
            h.child.stderr = stderr;
            Ok(())
        };
        check(h, just_before(kill), None, None)?;
        h.reap()?;
        assert!(!h.stop()?);
        let ChildState::Exited(_, grace) = h.state else {
            panic!("not reaped")
        };
        let exit = Some(ChildExit::Signal(15));
        check(h, just_before(grace), None, exit)?;
        check(h, grace, exit, exit)?;
        h.check_deadlines(kill)?;
        Ok(())
    }

    #[test]
    fn broken_pipe_checks_exit_before_stopping() -> io::Result<()> {
        let (mut held, wake) = held("printf last; printf tail >&2; exit 7")?;
        let h = &mut held.holder;
        wait_for_exit(&h.child)?;
        h.input.as_mut().unwrap().pending.push(b'x');
        // No SIGCHLD byte: only a failed pump can notice this exit.
        thread::scope(|scope| {
            let (send, receive) = mpsc::channel();
            scope.spawn(move || send.send(h.serve()).unwrap());
            let result = receive.recv_timeout(HANG);
            drop(wake);
            result.unwrap()
        })?;
        let dir = &held.holder.dir;
        assert_eq!(fs::read(dir.join("out-0"))?, b"last");
        assert_eq!(fs::read(dir.join("stderr"))?, b"tail");
        assert_eq!(fs::read(dir.join("exit"))?, b"code 7\nend 4\n");
        assert!(!dir.join("exit.tmp").try_exists()?);
        Ok(())
    }

    fn polled(input: &Input) -> Vec<i32> {
        let mut fds = Vec::new();
        input.interests(&mut fds);
        fds.iter().map(|fd| fd.fd).collect()
    }

    fn drain(peer: &mut UnixStream, bytes: &mut Vec<u8>) {
        assert_eq!(peer.read_to_end(bytes).unwrap_err().kind(), WouldBlock);
    }

    #[test]
    fn input_polls_the_listener_only_without_a_connection() -> io::Result<()> {
        let dir = tempfile::tempdir_in("/tmp")?;
        let path = dir.path().join(INPUT);
        let (mut reader, stdin) = UnixStream::pair()?;
        set_socket_send_buffer_size(&stdin, 4096)?;
        reader.set_nonblocking(true)?;
        stdin.set_nonblocking(true)?;
        let mut input = Input::new(OwnedFd::from(stdin).into(), listen(&path)?);
        let listener = input.listener.as_raw_fd();
        let pipe = input.stdin.as_raw_fd();
        assert_eq!(polled(&input), [listener]);
        let mut first = UnixStream::connect(&path)?;
        assert!(input.pump()?);
        assert_eq!(polled(&input), [input.writer.as_ref().unwrap().as_raw_fd()]);

        let mut expected: Vec<_> = (0..=255).cycle().take(INPUT_BUFFER).collect();
        input.pending.clone_from(&expected);
        assert_eq!(polled(&input), [pipe]);
        assert!(input.pump()?);
        let written = INPUT_BUFFER - input.pending.len();
        assert!((1..INPUT_BUFFER).contains(&written));
        assert_eq!(input.pending, expected[written..]);

        let mut queued = UnixStream::connect(&path)?;
        queued.write_all(b"queued")?;
        queued.shutdown(Shutdown::Write)?;
        first.write_all(b"first")?;
        first.shutdown(Shutdown::Write)?;
        assert!(input.pump()?);
        expected.extend_from_slice(b"first");
        assert_eq!(input.pending, expected[written..]);
        assert_eq!(polled(&input), [pipe, listener]);
        assert!(input.pump()?);
        expected.extend_from_slice(b"queued");
        assert_eq!(input.pending, expected[written..]);

        let mut bytes = Vec::new();
        while !input.pending.is_empty() {
            drain(&mut reader, &mut bytes);
            let pending = input.pending.len();
            assert!(input.pump()?);
            assert!(input.pending.len() < pending);
        }
        drain(&mut reader, &mut bytes);
        assert_eq!(bytes, expected);
        Ok(())
    }

    #[test]
    fn slow_watcher_finishes_its_line_before_the_latest_offset() -> io::Result<()> {
        let (mut stream, mut peer) = UnixStream::pair()?;
        stream.set_nonblocking(true)?;
        peer.set_nonblocking(true)?;
        let full = io::copy(&mut io::repeat(b'1'), &mut stream).unwrap_err();
        assert_eq!(full.kind(), WouldBlock);
        // The last accepted byte is the start of "12\n".
        let mut watcher = Watcher {
            stream,
            sent: Some(12),
            unsent: b"2\n".to_vec(),
            command: Vec::new(),
        };
        let mut stop = false;
        peer.write_all(b"st")?;
        assert!(watcher.exchange(20, &mut stop));
        assert!(!stop);
        assert_eq!(watcher.unsent, b"2\n");
        peer.write_all(b"op\n")?;
        assert!(watcher.exchange(21, &mut stop));
        assert!(stop);
        assert_eq!(watcher.unsent, b"2\n");

        let mut prefix = Vec::new();
        drain(&mut peer, &mut prefix);
        let mut tail = vec![prefix.pop().unwrap()];
        assert!(watcher.exchange(23, &mut stop));
        assert!(watcher.exchange(23, &mut stop));
        drain(&mut peer, &mut tail);
        assert_eq!(tail, b"12\n23\n");
        stop = false;
        peer.write_all(b"bad\n")?;
        assert!(!watcher.exchange(23, &mut stop));
        assert!(!stop);
        Ok(())
    }
}
