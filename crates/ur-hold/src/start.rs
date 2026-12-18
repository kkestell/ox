//! Starts a holder and waits for publication without polling its directory.

use std::ffi::OsString;
use std::fs;
use std::io::{self, Read};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::thread;
use std::time::Duration;

use crate::{Holder, Id};

/// Starts a holder for one child process.
#[derive(Debug, Clone)]
#[must_use]
pub struct Starter {
    ur_hold: PathBuf,
    holders: PathBuf,
    program: OsString,
    args: Vec<OsString>,
    current_dir: Option<PathBuf>,
    env: Vec<(OsString, Option<OsString>)>,
    segment_size: Option<u64>,
    kill_delay: Option<Duration>,
    output_grace: Option<Duration>,
}

impl Starter {
    /// Configures `ur_hold` to run `program` and publish a directory under `holders`.
    pub fn new(
        ur_hold: impl Into<PathBuf>,
        holders: impl Into<PathBuf>,
        program: impl Into<OsString>,
    ) -> Self {
        Self {
            ur_hold: ur_hold.into(),
            holders: holders.into(),
            program: program.into(),
            args: Vec::new(),
            current_dir: None,
            env: Vec::new(),
            segment_size: None,
            kill_delay: None,
            output_grace: None,
        }
    }

    /// Appends one argument to the child's command line.
    pub fn arg(mut self, arg: impl Into<OsString>) -> Self {
        self.args.push(arg.into());
        self
    }

    /// Appends arguments to the child's command line, without shell expansion.
    pub fn args<I, S>(mut self, args: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<OsString>,
    {
        self.args.extend(args.into_iter().map(Into::into));
        self
    }

    /// Sets the child's working directory.
    pub fn current_dir(mut self, dir: impl Into<PathBuf>) -> Self {
        self.current_dir = Some(dir.into());
        self
    }

    /// Sets a variable for the holder and its child.
    pub fn env(mut self, key: impl Into<OsString>, value: impl Into<OsString>) -> Self {
        self.env.push((key.into(), Some(value.into())));
        self
    }

    /// Removes an inherited variable from the holder and its child.
    pub fn env_remove(mut self, key: impl Into<OsString>) -> Self {
        self.env.push((key.into(), None));
        self
    }

    /// Sets the maximum bytes per output segment (default 256 KiB).
    pub fn segment_size(mut self, bytes: u64) -> Self {
        self.segment_size = Some(bytes);
        self
    }

    /// Sets the delay from `SIGTERM` to `SIGKILL` in whole milliseconds (default five seconds).
    pub fn kill_delay(mut self, delay: Duration) -> Self {
        self.kill_delay = Some(delay);
        self
    }

    /// Sets the output grace after child exit in whole milliseconds (default one second).
    pub fn output_grace(mut self, grace: Duration) -> Self {
        self.output_grace = Some(grace);
        self
    }

    /// Runs `ur-hold` with a new ID and returns once its directory is published.
    ///
    /// # Errors
    /// Returns an error if the holder cannot be launched, publish its directory or be opened.
    pub fn start(&self) -> io::Result<Holder> {
        self.start_registered(|_| Ok(()))
    }

    /// Like [`Self::start`], but rejects an ID already used outside the holders directory.
    ///
    /// # Errors
    /// Returns `AlreadyExists` for an excluded ID, or an error as for [`Self::start`].
    pub fn start_excluding(&self, reserved: impl FnOnce(&Id) -> bool) -> io::Result<Holder> {
        self.start_registered(|id| {
            if reserved(id) {
                return Err(io::ErrorKind::AlreadyExists.into());
            }
            Ok(())
        })
    }

    /// Registers the new ID after checking the directory and before launching `ur-hold`.
    ///
    /// # Errors
    /// Returns the registration error without launching, or an error as for [`Self::start`].
    pub fn start_registered(
        &self,
        register: impl FnOnce(&Id) -> io::Result<()>,
    ) -> io::Result<Holder> {
        fs::create_dir_all(&self.holders)?;
        let id = Id::random()?;
        let dir = self.holders.join(id.as_str());
        let pending = self.holders.join(id.pending());
        if dir.try_exists()? || pending.try_exists()? {
            return Err(io::ErrorKind::AlreadyExists.into());
        }
        let mut command = Command::new(&self.ur_hold);
        if let Some(dir) = &self.current_dir {
            command.arg("--current-dir").arg(dir);
        }
        for (key, value) in &self.env {
            match value {
                Some(value) => command.env(key, value),
                None => command.env_remove(key),
            };
        }
        if let Some(bytes) = self.segment_size {
            command.arg("--segment-size").arg(bytes.to_string());
        }
        if let Some(delay) = self.kill_delay {
            command
                .arg("--kill-delay")
                .arg(delay.as_millis().to_string());
        }
        if let Some(grace) = self.output_grace {
            command
                .arg("--output-grace")
                .arg(grace.as_millis().to_string());
        }
        let (mut stderr, writer) = io::pipe()?;
        register(&id)?;
        let mut process = command
            .arg(&self.holders)
            .arg(id.as_str())
            .arg(&self.program)
            .args(&self.args)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(writer)
            .spawn()?;
        drop(command); // Only the holder should keep the readiness pipe open.
        let mut message = Vec::new();
        let result = stderr.read_to_end(&mut message);
        if result.is_ok() && matches!(dir.try_exists(), Ok(false)) {
            process.wait()?;
            match fs::remove_dir_all(pending) {
                Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
                _ => {}
            }
            return Err(io::Error::other(if message.is_empty() {
                "ur-hold exited before publication".to_owned()
            } else {
                String::from_utf8_lossy(&message).trim_end().to_owned()
            }));
        }
        thread::spawn(move || {
            let _ = process.wait();
        });
        result?;
        Holder::open(&self.holders, &id)
    }
}
