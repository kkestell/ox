//! Starts a holder and waits for publication without polling its directory.

use std::ffi::{OsStr, OsString};
use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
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
    search_path: Option<OsString>,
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
            search_path: None,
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

    /// Sets `PATH` for the holder and its child.
    pub fn search_path(mut self, path: impl Into<OsString>) -> Self {
        self.search_path = Some(path.into());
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
        self.start_registered(|id| available(reserved(id)))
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
        let request = self.candidate(&id, dir.try_exists()? || pending.try_exists()?)?;
        let (mut stderr, writer) = io::pipe()?;
        let registration = register(request.id);
        let launch = request.registered(registration)?;
        let mut command = Command::new(launch.executable);
        if let Some(path) = launch.path {
            command.env("PATH", path);
        }
        let mut process = command
            .args(launch.args)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(writer)
            .spawn()?;
        drop(command); // Only the holder should keep the readiness pipe open.
        let mut message = Vec::new();
        let mut action = readiness(stderr.read_to_end(&mut message));
        loop {
            match action {
                Ready::CheckPublished => action = publication(dir.try_exists().ok()),
                Ready::WaitAndRemove => {
                    process.wait()?;
                    crate::layout::optional(fs::remove_dir_all(pending))?;
                    return Err(failed_start(&message));
                }
                Ready::Reap(result) => {
                    thread::spawn(move || {
                        let _ = process.wait();
                    });
                    result?;
                    return Holder::open(&self.holders, &id);
                }
            }
        }
    }

    fn candidate<'a>(&'a self, id: &'a Id, occupied: bool) -> io::Result<Register<'a>> {
        available(occupied)?;
        Ok(Register { starter: self, id })
    }
}

fn available(occupied: bool) -> io::Result<()> {
    if occupied {
        return Err(io::ErrorKind::AlreadyExists.into());
    }
    Ok(())
}

#[derive(Debug)]
struct Register<'a> {
    starter: &'a Starter,
    id: &'a Id,
}

#[derive(Debug)]
struct Launch<'a> {
    executable: &'a Path,
    args: Vec<OsString>,
    path: Option<&'a OsStr>,
}

impl<'a> Register<'a> {
    fn registered(self, result: io::Result<()>) -> io::Result<Launch<'a>> {
        result?;
        let starter = self.starter;
        let mut args = Vec::new();
        if let Some(dir) = &starter.current_dir {
            args.extend(["--current-dir".into(), dir.into()]);
        }
        if let Some(bytes) = starter.segment_size {
            args.extend(["--segment-size".into(), bytes.to_string().into()]);
        }
        if let Some(delay) = starter.kill_delay {
            args.extend(["--kill-delay".into(), delay.as_millis().to_string().into()]);
        }
        if let Some(grace) = starter.output_grace {
            args.extend([
                "--output-grace".into(),
                grace.as_millis().to_string().into(),
            ]);
        }
        args.extend([
            starter.holders.clone().into_os_string(),
            self.id.as_str().into(),
            starter.program.clone(),
        ]);
        args.extend_from_slice(&starter.args);
        Ok(Launch {
            executable: &starter.ur_hold,
            args,
            path: starter.search_path.as_deref(),
        })
    }
}

#[derive(Debug)]
enum Ready {
    CheckPublished,
    WaitAndRemove,
    Reap(io::Result<()>),
}

fn readiness(result: io::Result<usize>) -> Ready {
    match result {
        Ok(_) => Ready::CheckPublished,
        Err(e) => Ready::Reap(Err(e)),
    }
}

fn publication(exists: Option<bool>) -> Ready {
    match exists {
        Some(false) => Ready::WaitAndRemove,
        Some(true) | None => Ready::Reap(Ok(())),
    }
}

fn failed_start(message: &[u8]) -> io::Error {
    io::Error::other(if message.is_empty() {
        "ur-hold exited before publication".to_owned()
    } else {
        String::from_utf8_lossy(message).trim_end().to_owned()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::ffi::OsStrExt;

    #[test]
    fn registration_precedes_launch() {
        let id = "fixture2".parse().unwrap();
        let starter = Starter::new("ur-hold", "/tmp/holders", "/bin/sh")
            .current_dir("/tmp/working directory")
            .search_path("/some/bin:/other/bin")
            .segment_size(16)
            .kill_delay(Duration::from_micros(31_999))
            .output_grace(Duration::from_millis(47))
            .args(["-c", "echo ok"]);
        assert_eq!(
            starter.candidate(&id, true).unwrap_err().kind(),
            io::ErrorKind::AlreadyExists
        );
        let request = starter.candidate(&id, false).unwrap();
        assert_eq!(request.id, &id);
        let denied = io::ErrorKind::PermissionDenied;
        assert_eq!(
            request.registered(Err(denied.into())).unwrap_err().kind(),
            denied
        );
        let launch = starter
            .candidate(&id, false)
            .unwrap()
            .registered(Ok(()))
            .unwrap();
        assert_eq!(launch.executable, Path::new("ur-hold"));
        assert_eq!(launch.path, Some(OsStr::new("/some/bin:/other/bin")));
        assert_eq!(
            launch.args,
            [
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
                "echo ok"
            ]
        );
        let raw = OsStr::from_bytes(b"\xff");
        let plain = Starter::new("hold", "root", "child").arg(raw);
        let launch = plain
            .candidate(&id, false)
            .unwrap()
            .registered(Ok(()))
            .unwrap();
        assert_eq!(launch.path, None);
        assert_eq!(
            launch.args,
            [
                OsStr::new("root"),
                "fixture2".as_ref(),
                "child".as_ref(),
                raw
            ]
        );
    }

    #[test]
    fn only_confirmed_absence_allows_cleanup() {
        let denied = io::ErrorKind::PermissionDenied;
        assert!(matches!(readiness(Ok(0)), Ready::CheckPublished));
        assert!(matches!(readiness(Err(denied.into())), Ready::Reap(Err(e)) if e.kind() == denied));
        assert!(matches!(publication(Some(true)), Ready::Reap(Ok(()))));
        assert!(matches!(publication(None), Ready::Reap(Ok(()))));
        assert!(matches!(publication(Some(false)), Ready::WaitAndRemove));
        assert_eq!(
            failed_start(b"").to_string(),
            "ur-hold exited before publication"
        );
        assert_eq!(failed_start(b"ur-hold: \xff \n").to_string(), "ur-hold: �");
    }
}
