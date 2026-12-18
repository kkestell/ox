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
        kill_at: None,
        exited: None,
    };
    let result = holder
        .publish(&pending, &null)
        .and_then(|()| holder.serve());
    if result.is_err() && holder.exited.is_none() {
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
    kill_at: Option<Instant>,
    exited: Option<(ChildExit, Instant)>,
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
            wait(
                &mut fds,
                self.kill_at.or(self.exited.map(|(_, deadline)| deadline)),
            )?;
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
            let now = Instant::now();
            if self.kill_at.is_some_and(|at| now >= at) {
                self.signal(libc::SIGKILL)?;
                self.kill_at = None;
                self.input = None;
            }
            if let Some((exit, deadline)) = self.exited
                && ((self.child.stdout.is_none() && self.child.stderr.is_none()) || now >= deadline)
            {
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

    fn reap(&mut self) -> io::Result<()> {
        if self.exited.is_some() {
            return Ok(());
        }
        if let Some(status) = self.child.try_wait()? {
            let exit = match status.code() {
                Some(code) => ChildExit::Code(code),
                None => ChildExit::Signal(status.signal().expect("terminated by a signal")),
            };
            self.exited = Some((exit, Instant::now() + self.output_grace));
            self.input = None;
            self.kill_at = None;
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
        if self.exited.is_some() || self.kill_at.is_some() {
            return Ok(false);
        }
        self.signal(libc::SIGTERM)?;
        self.kill_at = Some(Instant::now() + self.kill_delay);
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
    use std::os::fd::OwnedFd;

    use super::*;

    fn polled(input: &Input) -> Vec<i32> {
        let mut fds = Vec::new();
        input.interests(&mut fds);
        fds.iter().map(|fd| fd.fd).collect()
    }

    #[test]
    fn input_polls_the_listener_only_without_a_connection() {
        let dir = tempfile::Builder::new()
            .prefix("ur-")
            .tempdir_in("/tmp")
            .unwrap();
        let path = dir.path().join(INPUT);
        let (mut reader, stdin) = io::pipe().unwrap();
        nonblocking(&reader).unwrap();
        let mut input = Input::new(OwnedFd::from(stdin).into(), listen(&path).unwrap());
        let listener = input.listener.as_raw_fd();
        assert_eq!(polled(&input), [listener]);
        let mut first = UnixStream::connect(&path).unwrap();
        let mut queued = UnixStream::connect(&path).unwrap();
        assert!(input.pump().unwrap());
        let writer = input.writer.as_ref().expect("accepted a connection");
        assert_eq!(polled(&input), [writer.as_raw_fd()]);

        first.write_all(b"first").unwrap();
        queued.write_all(b"queued").unwrap();
        drop(first);
        drop(queued);
        // The EOF and the first writer's last bytes are read in the same turn.
        assert!(input.pump().unwrap());
        assert_eq!(input.pending, b"first");
        assert_eq!(polled(&input), [input.stdin.as_raw_fd(), listener]);
        // The next connection stays queued until the following turn.
        assert!(input.pump().unwrap());
        assert_eq!(input.pending, b"queued");
        assert!(input.pump().unwrap());
        let mut bytes = [0; 11];
        reader.read_exact(&mut bytes).unwrap();
        assert_eq!(&bytes, b"firstqueued");
    }
}
