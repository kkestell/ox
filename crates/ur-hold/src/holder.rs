//! Access to a published holder without relying on its PID for liveness.

use std::fs::{self, File, TryLockError};
use std::io::{self, Read, Write};
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};

use crate::layout::{self, BUILD, CHILD, CONTROL, EXIT, INPUT, LOCK, PID, STOP, VERSION};
use crate::{ExitRecord, Follower, Id};

/// One published holder directory.
#[derive(Debug, Clone)]
pub struct Holder {
    dir: PathBuf,
    id: Id,
    pid: u32,
    child: u32,
    build: String,
}

/// Whether a holder is running, and how it ended if it is not.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Status {
    /// The holder owns its lock, possibly still draining output.
    Running,
    /// The holder finished recording the child's output and exit.
    Exited(ExitRecord),
    /// The holder released its lock without publishing an exit record.
    Lost,
}

impl Holder {
    /// Opens the published directory for `id` under `holders`.
    ///
    /// # Errors
    /// Returns `NotFound` before publication, `Unsupported` for an unknown format,
    /// `InvalidData` for malformed metadata, or the underlying file error.
    pub fn open(holders: &Path, id: &Id) -> io::Result<Self> {
        let dir = holders.join(id.as_str());
        layout::version(fs::read_to_string(dir.join(VERSION))?)?;
        Ok(Self {
            pid: layout::pid(fs::read_to_string(dir.join(PID))?)?,
            child: layout::pid(fs::read_to_string(dir.join(CHILD))?)?,
            build: layout::line(fs::read_to_string(dir.join(BUILD))?)?,
            id: id.clone(),
            dir,
        })
    }

    /// Returns the name of this holder.
    #[must_use]
    pub fn id(&self) -> &Id {
        &self.id
    }

    /// Returns the recorded process ID of the holder, not a liveness check.
    #[must_use]
    pub fn pid(&self) -> u32 {
        self.pid
    }

    /// Returns the recorded process ID of the child.
    #[must_use]
    pub fn child(&self) -> u32 {
        self.child
    }

    /// Returns the build identifier of the holder executable.
    #[must_use]
    pub fn build(&self) -> &str {
        &self.build
    }

    /// Probes the holder lock and reads the exit record only after release.
    ///
    /// # Errors
    /// Returns an error if the lock cannot be probed or the exit record is unreadable or malformed.
    pub fn status(&self) -> io::Result<Status> {
        Ok(match probed(self.is_running()?) {
            StatusAction::Report(status) => status,
            StatusAction::ReadExit => released(read_exit(&self.dir)?),
        })
    }

    /// Probes the holder lock without reading the exit record.
    ///
    /// # Errors
    /// Returns an error if the lock cannot be opened or probed.
    pub fn is_running(&self) -> io::Result<bool> {
        lock_held(&self.dir)
    }

    /// Waits for the holder to release its lock without reading the exit record.
    ///
    /// # Errors
    /// Returns an error if the lock cannot be opened or acquired.
    pub fn wait_for_release(&self) -> io::Result<()> {
        File::open(self.dir.join(LOCK))?.lock_shared()
    }

    /// Connects to `in`. Bytes written to the stream go to the child's standard input.
    /// The holder reads one connection at a time. Dropping the stream lets the next
    /// writer proceed without closing the child's input.
    ///
    /// # Errors
    /// Returns the socket error if input is closed or the holder is unavailable.
    pub fn input(&self) -> io::Result<UnixStream> {
        UnixStream::connect(self.dir.join(INPUT))
    }

    /// Returns the last 4 KiB of standard error after exit, replacing invalid UTF-8.
    ///
    /// # Errors
    /// Returns an error if the tail cannot be read or exceeds the format limit.
    pub fn stderr_tail(&self) -> io::Result<String> {
        let mut bytes = Vec::new();
        File::open(self.dir.join(layout::STDERR))?
            .take(layout::STDERR_LIMIT as u64 + 1)
            .read_to_end(&mut bytes)?;
        layout::diagnostic(&bytes)
    }

    /// Follows the child's standard output from byte `offset`.
    ///
    /// # Errors
    /// Returns `NotFound` for discarded output or an error if the directory cannot be read.
    pub fn follow(&self, offset: u64) -> io::Result<Follower> {
        Follower::open(&self.dir, offset)
    }

    /// Returns the offset of the oldest output still on disk.
    ///
    /// # Errors
    /// Returns an error if the directory cannot be listed or has no segment.
    pub fn first_retained(&self) -> io::Result<u64> {
        layout::segments(&self.dir)?
            .first()
            .copied()
            .ok_or_else(layout::invalid)
    }

    /// Removes segments ending at or before `through`, always keeping the latest segment.
    ///
    /// # Errors
    /// Returns an error if listing or removing a segment fails.
    pub fn remove_closed_segments(&self, through: u64) -> io::Result<()> {
        for start in closed(&layout::segments(&self.dir)?, through) {
            fs::remove_file(self.dir.join(layout::segment(start)))?;
        }
        Ok(())
    }

    /// Removes the directory after its final output and status have been read.
    ///
    /// # Errors
    /// Returns the underlying error if removing the directory fails.
    pub fn remove(&self) -> io::Result<()> {
        // Unpublish atomically. If the daemon dies partway through deletion,
        // the next one can clear the unlocked directory without its metadata.
        let pending = self.dir.with_file_name(self.id.pending());
        fs::rename(&self.dir, &pending)?;
        fs::remove_dir_all(pending)
    }

    /// Requests `SIGTERM`, followed by `SIGKILL` if the child is still running after the
    /// kill delay (five seconds by default).
    ///
    /// # Errors
    /// Returns an error if connecting or sending the command fails.
    pub fn stop(&self) -> io::Result<()> {
        UnixStream::connect(self.dir.join(CONTROL))?.write_all(STOP)
    }
}

fn closed(starts: &[u64], through: u64) -> impl Iterator<Item = u64> + '_ {
    starts
        .windows(2)
        .take_while(move |pair| pair[1] <= through)
        .map(|pair| pair[0])
}

#[derive(Debug, PartialEq, Eq)]
enum StatusAction {
    ReadExit,
    Report(Status),
}

fn probed(held: bool) -> StatusAction {
    if held {
        StatusAction::Report(Status::Running)
    } else {
        StatusAction::ReadExit
    }
}

fn released(record: Option<ExitRecord>) -> Status {
    record.map_or(Status::Lost, Status::Exited)
}

pub(crate) fn lock_held(dir: &Path) -> io::Result<bool> {
    held(File::open(dir.join(LOCK))?.try_lock_shared())
}

pub(crate) fn held(probe: Result<(), TryLockError>) -> io::Result<bool> {
    match probe {
        Err(TryLockError::WouldBlock) => Ok(true),
        Err(TryLockError::Error(e)) => Err(e),
        Ok(()) => Ok(false),
    }
}

/// Call only after the holder released its lock, so a missing record really means lost.
pub(crate) fn read_exit(dir: &Path) -> io::Result<Option<ExitRecord>> {
    layout::optional(fs::read_to_string(dir.join(EXIT)))?
        .map(|text| text.parse())
        .transpose()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_released_lock_allows_reading_exit() {
        assert_eq!(
            probed(held(Err(TryLockError::WouldBlock)).unwrap()),
            StatusAction::Report(Status::Running)
        );
        assert_eq!(probed(held(Ok(())).unwrap()), StatusAction::ReadExit);
        let denied = io::ErrorKind::PermissionDenied;
        assert_eq!(
            held(Err(TryLockError::Error(denied.into())))
                .unwrap_err()
                .kind(),
            denied
        );
        assert_eq!(released(None), Status::Lost);
        let record = ExitRecord {
            exit: crate::ChildExit::Code(7),
            end: 10,
            input_failed: false,
        };
        assert_eq!(
            released(Some("code 7\nend 10\n".parse().unwrap())),
            Status::Exited(record)
        );
        for bad in [
            "code 7\nend 10",
            "code 7\nend 10\n\n",
            "code 256\nend 0\n",
            "signal 0\nend 0\n",
            "code 7\nend 01\n",
            "code 7\nend 0\ninput failure\n",
        ] {
            assert_eq!(
                bad.parse::<ExitRecord>().unwrap_err().kind(),
                io::ErrorKind::InvalidData
            );
        }
    }

    #[test]
    fn retirement_keeps_the_latest_segment() {
        let starts = [0, 16, 32, 48, 64];
        assert!(closed(&starts, 31).eq([0]));
        assert!(closed(&starts, 32).eq([0, 16]));
        assert!(closed(&starts, 40).eq([0, 16]));
        assert!(closed(&starts, u64::MAX).eq([0, 16, 32, 48]));
        assert!(closed(&[64], u64::MAX).eq([]));
    }
}
