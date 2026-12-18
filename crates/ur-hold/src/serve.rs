//! The holder's single-threaded event loop. Only this thread signals and reaps the child.

mod lifetime;
mod traffic;

use std::ffi::{OsStr, OsString};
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

use crate::layout::{self, CONTROL, INPUT, LOCK};
use crate::{ChildExit, Id};
use lifetime::{
    Action, Cleanup, Event, Life, Limits, Pipe, Start, Started, Timer, Work, advance, turn,
};
use traffic::{Exchange, Forward, INPUT_READ, Input, Notify, Output, Pump, Source, Watcher};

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
    let Some(options) = options(&args) else {
        eprintln!(
            "usage: ur-hold [--current-dir <dir>] [--segment-size <bytes>] [--kill-delay <milliseconds>] \
             [--output-grace <milliseconds>] <holders> <id> <program> [<argument>...]"
        );
        return ExitCode::from(2);
    };
    match start(&options) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("ur-hold: {error}");
            ExitCode::FAILURE
        }
    }
}

struct Options<'a> {
    holders: &'a Path,
    id: Id,
    program: &'a OsStr,
    args: &'a [OsString],
    current_dir: Option<&'a Path>,
    limits: Limits,
}

fn options(mut args: &[OsString]) -> Option<Options<'_>> {
    let mut current_dir = None;
    let mut limits = Limits {
        size: 256 * 1024,
        kill_delay: Duration::from_secs(5),
        output_grace: Duration::from_secs(1),
    };
    while let [flag, value, rest @ ..] = args
        && flag.as_encoded_bytes().starts_with(b"--")
    {
        args = rest;
        if flag == "--current-dir" {
            current_dir = Some(Path::new(value));
            continue;
        }
        let n = value.to_str()?.parse().ok()?;
        match flag.to_str()? {
            "--segment-size" if n > 0 => limits.size = n,
            "--kill-delay" => limits.kill_delay = Duration::from_millis(n),
            "--output-grace" => limits.output_grace = Duration::from_millis(n),
            _ => return None,
        }
    }
    let [holders, id, program, args @ ..] = args else {
        return None;
    };
    Some(Options {
        holders: Path::new(holders),
        id: id.to_str()?.parse().ok()?,
        program,
        args,
        current_dir,
        limits,
    })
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

fn start(options: &Options<'_>) -> io::Result<()> {
    close_inherited()?;
    #[cfg(not(ur_skip_setsid))]
    // SAFETY: setsid takes no arguments and changes only our own session.
    check(unsafe { libc::setsid() })?;
    let pending = options.holders.join(options.id.pending());
    let dir = options.holders.join(options.id.as_str());
    DirBuilder::new().mode(0o700).create(&pending)?;
    let lock = File::create_new(pending.join(LOCK))?;
    lock.try_lock()?;
    layout::write_metadata(&pending)?;
    let listener = listen(&pending.join(INPUT))?;
    let ctl = listen(&pending.join(CONTROL))?;
    let segment = File::create_new(pending.join(layout::segment(0)))?;
    let null = File::options().write(true).open("/dev/null")?;
    let wake = child_notifications()?;
    let mut command = Command::new(options.program);
    command.args(options.args);
    if let Some(dir) = options.current_dir {
        command.current_dir(dir);
    }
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
        input: Some(InputIo {
            stdin,
            listener,
            writer: None,
            input: Input::new(),
        }),
        segment,
        output: Output::new(options.limits.size),
        life: Life::new(options.limits),
        deadline: None,
    };
    let result = (|| {
        let mut event = Started::Spawned(holder.child.id());
        loop {
            event = match advance(event) {
                Start::SetUpChild(pid) => {
                    nonblocking(&holder.input.as_ref().expect("input starts open").stdin)?;
                    layout::write_child(&pending, pid)?;
                    Started::ChildReady
                }
                Start::Rename => {
                    fs::rename(&pending, &holder.dir)?;
                    Started::Renamed
                }
                Start::Detach => {
                    // SAFETY: null is open; we own standard error, the starter's readiness pipe.
                    check(unsafe { libc::dup2(null.as_raw_fd(), libc::STDERR_FILENO) })?;
                    Started::Detached
                }
                Start::Serve => return holder.serve(),
            };
        }
    })();
    let mut lock = Some(lock);
    for action in holder.life.cleanup() {
        match action {
            Cleanup::KillAndWait => {
                let _ = holder.child.kill();
                let _ = holder.child.wait();
            }
            Cleanup::ReleaseLock => drop(lock.take()),
            Cleanup::CloseControl => holder.watchers.clear(),
        }
    }
    result
}

struct Serve {
    dir: PathBuf,
    child: Child,
    wake: PipeReader,
    ctl: UnixListener,
    watchers: Vec<Control>,
    input: Option<InputIo>,
    segment: File,
    output: Output,
    life: Life,
    deadline: Option<(Timer, Instant)>,
}

impl Serve {
    fn serve(&mut self) -> io::Result<()> {
        let mut fds = Vec::new();
        let mut buf = vec![0; OUTPUT_BUFFER];
        loop {
            fds.clear();
            fds.push(readable(&self.wake));
            fds.extend(self.child.stdout.iter().map(readable));
            let stderr_index = fds.len();
            fds.extend(self.child.stderr.iter().map(readable));
            if let Some(io) = &self.input {
                let interests = io.input.interests(io.writer.is_some());
                if interests.write_stdin {
                    let mut fd = readable(&io.stdin);
                    fd.events = libc::POLLOUT;
                    fds.push(fd);
                }
                match interests.read {
                    Some(Source::Listener) => fds.push(readable(&io.listener)),
                    Some(Source::Writer) => {
                        fds.push(readable(io.writer.as_ref().expect("connected writer")));
                    }
                    None => (),
                }
            }
            fds.push(readable(&self.ctl));
            for control in &self.watchers {
                let mut fd = readable(&control.stream);
                if control.watcher.wants_write() {
                    fd.events |= libc::POLLOUT;
                }
                fds.push(fd);
            }
            wait(&mut fds, self.deadline.map(|(_, at)| at))?;
            let work = turn(
                fds[0].revents != 0,
                self.child.stdout.is_some() && fds[1].revents != 0,
                self.child.stderr.is_some() && fds[stderr_index].revents != 0,
            );
            for item in work {
                let event = match item {
                    Work::Wake => {
                        self.wake.read_exact(&mut [0])?;
                        Event::Wake
                    }
                    Work::Read(pipe) => {
                        let n = match pipe {
                            Pipe::Stdout => self
                                .child
                                .stdout
                                .as_mut()
                                .expect("polled stdout")
                                .read(&mut buf)?,
                            Pipe::Stderr => self
                                .child
                                .stderr
                                .as_mut()
                                .expect("polled stderr")
                                .read(&mut buf)?,
                        };
                        if n > 0 {
                            match pipe {
                                Pipe::Stdout => self.append(&buf[..n])?,
                                Pipe::Stderr => self.output.stderr(&buf[..n]),
                            }
                            continue;
                        }
                        Event::Eof(pipe)
                    }
                    Work::Control if self.control()? => Event::Stop,
                    Work::Input
                        if let Some(input) = &mut self.input
                            && !input.pump()? =>
                    {
                        Event::InputFailed
                    }
                    Work::Control | Work::Input => continue,
                    Work::EndTurn => Event::EndTurn {
                        expired: self
                            .deadline
                            .take_if(|(_, at)| Instant::now() >= *at)
                            .map(|(timer, _)| timer),
                        end: self.output.end,
                    },
                };
                if self.apply(event)? {
                    return Ok(());
                }
            }
        }
    }

    fn apply(&mut self, event: Event) -> io::Result<bool> {
        let mut next = Some(event);
        while let Some(event) = next.take() {
            for action in self.life.step(event) {
                match action {
                    Action::TryWait(check) => {
                        let exit = self.child.try_wait()?.map(|status| match status.code() {
                            Some(code) => ChildExit::Code(code),
                            None => {
                                ChildExit::Signal(status.signal().expect("terminated by a signal"))
                            }
                        });
                        next = Some(Event::Checked(check, exit));
                    }
                    Action::Term => self.signal(libc::SIGTERM)?,
                    Action::Kill => self.signal(libc::SIGKILL)?,
                    Action::Arm(timer, delay) => {
                        self.deadline = Some((timer, Instant::now() + delay));
                    }
                    Action::Cancel(timer) => {
                        self.deadline.take_if(|(active, _)| *active == timer);
                    }
                    Action::CloseInput => self.input = None,
                    Action::Close(Pipe::Stdout) => self.child.stdout = None,
                    Action::Close(Pipe::Stderr) => self.child.stderr = None,
                    Action::SaveStderr => {
                        fs::write(self.dir.join(layout::STDERR), &self.output.tail)?;
                        next = Some(Event::Saved);
                    }
                    Action::Publish(record) => {
                        record.publish(&self.dir)?;
                        next = Some(Event::Published);
                    }
                    Action::Finish => return Ok(true),
                }
            }
        }
        Ok(false)
    }

    fn append(&mut self, mut bytes: &[u8]) -> io::Result<()> {
        while let Some(piece) = self.output.append(bytes) {
            if let Some(start) = piece.create {
                self.segment = File::create_new(self.dir.join(layout::segment(start)))?;
            }
            self.segment.write_all(piece.bytes)?;
            self.output.appended(piece.bytes.len());
            bytes = &bytes[piece.bytes.len()..];
        }
        Ok(())
    }

    fn signal(&self, signal: i32) -> io::Result<()> {
        let pid = i32::try_from(self.child.id()).expect("PID fits pid_t");
        // SAFETY: this is our unreaped child; only this thread can reap it.
        check(unsafe { libc::kill(pid, signal) })?;
        Ok(())
    }

    fn control(&mut self) -> io::Result<bool> {
        while let Some(stream) = accept(&self.ctl)? {
            self.watchers.push(Control {
                stream,
                watcher: Watcher::default(),
            });
        }
        let mut stop = false;
        self.watchers.retain_mut(|Control { stream, watcher }| {
            let mut buf = [0; 256];
            let mut event = Exchange::Read(receive(stream, &mut buf));
            loop {
                let reply = watcher.step(self.output.end, event);
                stop |= reply.stop;
                event = match reply.next {
                    Notify::Write => {
                        Exchange::Written(stream.write(&watcher.unsent).map_err(|e| e.kind()))
                    }
                    Notify::LastRead => Exchange::LastRead(receive(stream, &mut buf)),
                    Notify::Keep => return true,
                    Notify::Drop => return false,
                };
            }
        });
        Ok(stop)
    }
}

struct Control {
    stream: UnixStream,
    watcher: Watcher,
}

struct InputIo {
    stdin: ChildStdin,
    listener: UnixListener,
    writer: Option<UnixStream>,
    input: Input,
}

impl InputIo {
    fn pump(&mut self) -> io::Result<bool> {
        let mut buf = [0; INPUT_READ];
        let mut event = Pump::Begin;
        loop {
            event = match self.input.step(self.writer.is_some(), event) {
                Forward::Write => {
                    Pump::Written(self.stdin.write(&self.input.pending).map_err(|e| e.kind()))
                }
                Forward::Accept => {
                    self.writer = accept(&self.listener)?;
                    Pump::Accepted
                }
                Forward::Read(limit) => {
                    let writer = self.writer.as_mut().expect("connected writer");
                    Pump::Read(receive(writer, &mut buf[..limit]))
                }
                Forward::DropWriter => {
                    self.writer = None;
                    return Ok(true);
                }
                Forward::Yield => return Ok(true),
                Forward::Failed => return Ok(false),
            };
        }
    }
}

fn receive<'a>(stream: &mut UnixStream, buf: &'a mut [u8]) -> Result<&'a [u8], io::ErrorKind> {
    let n = stream.read(buf).map_err(|e| e.kind())?;
    Ok(&buf[..n])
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
    use super::*;

    #[test]
    fn holder_options_end_before_the_child_arguments() {
        let defaults = ["root", "fixture2", "child"].map(Into::into);
        let plain = options(&defaults).unwrap();
        assert_eq!(plain.current_dir, None);
        assert_eq!(
            plain.limits,
            Limits {
                size: 262_144,
                kill_delay: Duration::from_secs(5),
                output_grace: Duration::from_secs(1)
            }
        );
        let args = [
            "--current-dir",
            "/tmp/working directory",
            "--segment-size",
            "16",
            "--kill-delay",
            "31",
            "--output-grace",
            "47",
            "/tmp/holders",
            "fixture2",
            "/bin/sh",
            "-c",
            "echo ok",
            "--child",
        ]
        .map(Into::into);
        let configured = options(&args).unwrap();
        assert_eq!(
            configured.current_dir,
            Some(Path::new("/tmp/working directory"))
        );
        assert_eq!(
            configured.limits,
            Limits {
                size: 16,
                kill_delay: Duration::from_millis(31),
                output_grace: Duration::from_millis(47)
            }
        );
        assert_eq!(configured.holders, Path::new("/tmp/holders"));
        assert_eq!(configured.id.as_str(), "fixture2");
        assert_eq!(configured.program, "/bin/sh");
        assert_eq!(configured.args, ["-c", "echo ok", "--child"]);
        let zero = [
            "--kill-delay",
            "0",
            "--output-grace",
            "0",
            "root",
            "fixture2",
            "child",
        ]
        .map(Into::into);
        assert_eq!(
            options(&zero).unwrap().limits,
            Limits {
                kill_delay: Duration::ZERO,
                output_grace: Duration::ZERO,
                ..plain.limits
            }
        );
        for pair in [
            ["--segment-size", "0"],
            ["--unknown", "1"],
            ["--kill-delay", "x"],
        ] {
            let mut args = pair.map(OsString::from).to_vec();
            args.extend_from_slice(&defaults);
            assert!(options(&args).is_none());
        }
        assert!(options(&["root", "bad", "child"].map(Into::into)).is_none());
        assert!(options(&defaults[..2]).is_none());
    }
}
