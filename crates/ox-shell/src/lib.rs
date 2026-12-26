//! Runs a command in a process group of its own, which ends when the command does.

use std::fs::{self, File, OpenOptions};
use std::io::{self, ErrorKind, PipeWriter, Read, Write};
use std::os::unix::fs::{FileExt, OpenOptionsExt};
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::Mutex;
use std::sync::mpsc::{self, Receiver, Sender};
use std::thread;
use std::time::{Duration, Instant};

use anyhow::{Context, Result, bail};
use rustix::fs::{OFlags, fcntl_setfl};
use rustix::process::{
    Pid, Signal, WaitId, WaitIdOptions, kill_process_group, test_kill_process_group, waitid,
};

/// How long a group asked to end has before it is killed.
const GRACE: Duration = Duration::from_secs(2);
/// How long a write waits for the command to read.
const PATIENCE: Duration = Duration::from_secs(5);
/// How often to look for what nothing announces.
const POLL: Duration = Duration::from_millis(10);
/// Bytes shown of each end of a long output. The whole stays under the 50,000 characters past
/// which Claude Code saves an MCP result to a file instead of showing it.
pub const SHOWN: usize = 16 * 1024;

/// The file that holds all of a command's output, removed when dropped.
#[derive(Debug)]
struct Log(PathBuf);

impl Log {
    fn create(path: PathBuf) -> Result<(Self, File)> {
        let file = OpenOptions::new()
            .append(true)
            .create_new(true)
            .mode(0o600)
            .open(&path)
            .with_context(|| format!("creating {}", path.display()))?;
        Ok((Self(path), file))
    }

    fn read(&self) -> io::Result<String> {
        let mut file = File::open(&self.0)?;
        let size = file.metadata()?.len();
        let shown = SHOWN as u64;
        if size <= 2 * shown {
            let mut text = Vec::new();
            file.take(2 * shown).read_to_end(&mut text)?;
            return Ok(String::from_utf8_lossy(&text).into_owned());
        }
        let mut start = [0; SHOWN];
        let mut end = start;
        file.read_exact(&mut start)?;
        file.read_exact_at(&mut end, size - shown)?;
        Ok(format!(
            "{}\n[{} bytes left out. All of it is in {}]\n{}",
            String::from_utf8_lossy(&start),
            size - 2 * shown,
            self.0.display(),
            String::from_utf8_lossy(&end)
        ))
    }
}

impl Drop for Log {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

/// A command that was started, and its output.
#[derive(Debug)]
pub struct Shell {
    log: Log,
    /// Present if the command reads what is written here, and empty once that is closed.
    input: Option<Mutex<Option<PipeWriter>>>,
    /// Ends the wait for the command to exit on its own.
    end: Sender<()>,
}

impl Shell {
    /// Start `command`, with its output going to a new file at `log`, and its input coming from
    /// [`write`](Self::write) if `stdin`. Once it exits or is stopped, what is left of its
    /// process group ends too, and `ended` learns how the command did.
    ///
    /// # Errors
    /// If the file can't be created or the command can't be started.
    pub fn start(
        mut command: Command,
        stdin: bool,
        log: &Path,
        ended: impl FnOnce(ExitStatus) + Send + 'static,
    ) -> Result<Self> {
        let (log, output) = Log::create(log.into())?;
        let input = if stdin {
            let (reader, writer) = io::pipe()?;
            // So a write can give up on a command that doesn't read.
            fcntl_setfl(&writer, OFlags::NONBLOCK)?;
            command.stdin(reader);
            Some(Mutex::new(Some(writer)))
        } else {
            command.stdin(Stdio::null());
            None
        };
        let child = command
            .stdout(output.try_clone()?)
            .stderr(output)
            .process_group(0)
            .spawn()
            .context("starting the command")?;
        let (end, asked) = mpsc::channel();
        let exited = end.clone();
        let leader = Pid::from_child(&child);
        thread::spawn(move || {
            // Leaves the exit unreaped, so the group keeps its ID until it is told to end.
            let _ = waitid(
                WaitId::Pid(leader),
                WaitIdOptions::EXITED | WaitIdOptions::NOWAIT,
            );
            let _ = exited.send(());
        });
        thread::spawn(move || ended(finish(child, &asked)));
        Ok(Self { log, input, end })
    }

    /// Ask the command and its process group to end, and kill them if they take too long.
    pub fn stop(&self) {
        let _ = self.end.send(());
    }

    /// Write `text` to the command's input, then close it if `close`. Does neither once
    /// `cancelled`, and gives up after a while without the command reading it all.
    ///
    /// # Errors
    /// If the command doesn't take all of `text`, saying how much it took.
    pub fn write(&self, text: &str, close: bool, cancelled: impl Fn() -> bool) -> Result<()> {
        let input = self.input.as_ref();
        let input = input.context("the command was started without stdin")?;
        let Ok(mut input) = input.try_lock() else {
            bail!("another write is under way")
        };
        let pipe = input.as_mut().context("the command’s stdin is closed")?;
        let deadline = Instant::now() + PATIENCE;
        let mut left = text.as_bytes();
        let problem = loop {
            if cancelled() {
                break "the write was cancelled".into();
            }
            if left.is_empty() {
                if close {
                    *input = None;
                }
                return Ok(());
            }
            match pipe.write(left) {
                Ok(taken) => left = &left[taken..],
                Err(error) if error.kind() != ErrorKind::WouldBlock => break error.to_string(),
                Err(_) if Instant::now() > deadline => break "the command isn’t reading".into(),
                Err(_) => thread::sleep(POLL),
            }
        };
        let taken = text.len() - left.len();
        bail!("wrote {taken} of {} bytes: {problem}", text.len())
    }

    /// The output so far, both streams together. The middle of a long one is left out, with a
    /// note naming the file that has it all for as long as this value lives.
    #[must_use]
    pub fn output(&self) -> String {
        let output = self.log.read();
        output.unwrap_or_else(|error| format!("[The output can’t be read: {error}]"))
    }
}

/// Wait for `child` to exit or for a request to end it, then end its process group.
fn finish(mut child: Child, asked: &Receiver<()>) -> ExitStatus {
    let group = Pid::from_child(&child);
    let _ = asked.recv();
    let _ = kill_process_group(group, Signal::TERM);
    let deadline = Instant::now() + GRACE;
    while Instant::now() < deadline {
        // The grace period is the group's: the command can exit before what it started has.
        if let Some(status) = child.try_wait().expect("no one else reaps the command")
            && test_kill_process_group(group).is_err()
        {
            return status;
        }
        thread::sleep(POLL);
    }
    let _ = kill_process_group(group, Signal::KILL);
    child.wait().expect("no one else reaps the command")
}

#[cfg(test)]
mod tests;
