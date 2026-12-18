//! Access to a published holder without relying on its PID for liveness.

use std::fs::{self, File, TryLockError};
use std::io::{self, Read, Write};
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};

use crate::layout::{self, BUILD, CHILD, CONTROL, EXIT, FORMAT, INPUT, LOCK, PID, STOP, VERSION};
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
        let version = layout::line(&dir, VERSION)?;
        if !version.bytes().all(|b| b.is_ascii_digit()) {
            return Err(layout::invalid());
        }
        if version != FORMAT.trim_end() {
            return Err(io::Error::new(
                io::ErrorKind::Unsupported,
                format!("unsupported holder version {version}"),
            ));
        }
        Ok(Self {
            pid: layout::pid(&dir, PID)?,
            child: layout::pid(&dir, CHILD)?,
            build: layout::line(&dir, BUILD)?,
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
        if self.is_running()? {
            return Ok(Status::Running);
        }
        Ok(read_exit(&self.dir)?.map_or(Status::Lost, Status::Exited))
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
        if bytes.len() > layout::STDERR_LIMIT {
            return Err(layout::invalid());
        }
        Ok(String::from_utf8_lossy(&bytes).into_owned())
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
        for pair in layout::segments(&self.dir)?.windows(2) {
            if pair[1] > through {
                break;
            }
            fs::remove_file(self.dir.join(layout::segment(pair[0])))?;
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

pub(crate) fn lock_held(dir: &Path) -> io::Result<bool> {
    match File::open(dir.join(LOCK))?.try_lock_shared() {
        Err(TryLockError::WouldBlock) => Ok(true),
        Err(TryLockError::Error(e)) => Err(e),
        Ok(()) => Ok(false),
    }
}

/// Call only after the holder released its lock, so a missing record really means lost.
pub(crate) fn read_exit(dir: &Path) -> io::Result<Option<ExitRecord>> {
    match fs::read_to_string(dir.join(EXIT)) {
        Ok(text) => text.parse().map(Some),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::{list, wait_for_start};
    use std::io::ErrorKind::{InvalidData, NotFound, Unsupported};

    #[test]
    fn open_rejects_an_unknown_version() -> io::Result<()> {
        let root = tempfile::tempdir_in("/tmp")?;
        let id = "fixture2".parse()?;
        let copy = root.path().join("fixture2");
        fs::create_dir(&copy)?;
        for entry in fs::read_dir("tests/fixtures/v3/fixture2")? {
            let entry = entry?;
            fs::copy(entry.path(), copy.join(entry.file_name()))?;
        }
        let open = || Holder::open(root.path(), &id);
        fs::write(copy.join(CHILD), b"04243\n")?;
        assert_eq!(open().unwrap_err().kind(), InvalidData);
        layout::write_child(&copy, 4243)?;
        let holder = open()?;
        fs::write(copy.join(EXIT), b"broken\n")?;
        assert_eq!(holder.status().unwrap_err().kind(), InvalidData);
        fs::write(copy.join(EXIT), b"code 3\nend 25\n")?;
        assert_eq!(holder.follow(0).unwrap_err().kind(), InvalidData);
        fs::write(copy.join(EXIT), b"code 3\nend 26\n")?;
        fs::write(copy.join(VERSION), b"999\n")?;
        assert_eq!(open().unwrap_err().kind(), Unsupported);
        assert_eq!(fs::read(copy.join(VERSION))?, b"999\n");
        Ok(())
    }

    #[test]
    fn late_publication_and_abandoned_starts() -> io::Result<()> {
        let root = tempfile::tempdir()?;
        let dir = root.path();
        let id: Id = "fixture2".parse()?;
        let pending = dir.join(id.pending());
        fs::create_dir(&pending)?;
        let lock = File::create(pending.join(LOCK))?;
        lock.try_lock().unwrap();
        layout::write_metadata(&pending)?;
        layout::write_child(&pending, 4243)?;
        let scan = list(dir)?;
        assert_eq!(scan.published, []);
        assert_eq!(scan.starting, std::slice::from_ref(&id));
        assert_eq!(Holder::open(dir, &id).unwrap_err().kind(), NotFound);
        fs::rename(&pending, dir.join(id.as_str()))?;
        let holder = wait_for_start(dir, &scan.starting[0])?.unwrap();
        assert_eq!(holder.id(), &id);
        assert_eq!(holder.status()?, Status::Running);
        lock.unlock()?;
        assert_eq!(holder.status()?, Status::Lost);

        fs::create_dir(pending)?;
        let scan = list(dir)?;
        assert_eq!(scan.published, [id]);
        assert_eq!(scan.starting, []);
        for (name, has_lock) in [("fixture3", false), ("fixture4", true)] {
            let id: Id = name.parse()?;
            let pending = dir.join(id.pending());
            fs::create_dir(&pending)?;
            if has_lock {
                File::create(pending.join(LOCK))?;
            }
            assert!(wait_for_start(dir, &id)?.is_none());
            assert!(!pending.try_exists()?);
        }
        Ok(())
    }
}
