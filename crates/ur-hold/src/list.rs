//! Discover published holders and resolve starts left by an earlier daemon.

use std::fs::{self, File, TryLockError};
use std::io;
use std::path::Path;
use std::thread;
use std::time::Duration;

use crate::{Holder, Id, layout::LOCK};

const START_POLL: Duration = Duration::from_millis(10);

/// What a `holders` directory contains.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Listing {
    /// Published holders, sorted by ID.
    pub published: Vec<Id>,
    /// Pending directories, sorted by ID. Unlocked ones include interrupted deletions.
    pub starting: Vec<Id>,
}

/// Lists holders, ignoring unrelated names. A missing directory is empty.
///
/// # Errors
/// Returns the underlying error if the directory cannot be read.
pub fn list(holders: &Path) -> io::Result<Listing> {
    let mut result = Listing::default();
    let entries = match fs::read_dir(holders) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(result),
        other => other?,
    };
    for entry in entries {
        let entry = entry?;
        if !entry.file_type()?.is_dir() {
            continue;
        }
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        if let Ok(id) = name.parse() {
            result.published.push(id);
        } else if let Some(id) = name.strip_prefix(".start-").and_then(|s| s.parse().ok()) {
            result.starting.push(id);
        }
    }
    result
        .published
        .sort_unstable_by(|a, b| a.as_str().cmp(b.as_str()));
    result
        .starting
        .sort_unstable_by(|a, b| a.as_str().cmp(b.as_str()));
    // A rename during enumeration can show us both names.
    result.starting.retain(|id| !result.published.contains(id));
    Ok(result)
}

/// Waits for publication or removes an abandoned directory and returns `None`.
///
/// # Errors
/// Returns an error if the lock cannot be probed, the published holder cannot
/// be opened, or the abandoned directory cannot be removed.
pub fn wait_for_start(holders: &Path, id: &Id) -> io::Result<Option<Holder>> {
    let pending = holders.join(id.pending());
    loop {
        match Holder::open(holders, id) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            result => return result.map(Some),
        }
        let lock = match File::open(pending.join(LOCK)) {
            Ok(file) => Some(file),
            Err(e) if e.kind() == io::ErrorKind::NotFound => None,
            Err(e) => return Err(e),
        };
        if let Some(file) = &lock {
            match file.try_lock_shared() {
                Err(TryLockError::WouldBlock) => {
                    thread::sleep(START_POLL);
                    continue;
                }
                Err(TryLockError::Error(e)) => return Err(e),
                Ok(()) => {}
            }
        }
        // The holder may have renamed the directory and exited between
        // our first open and the lock probe.
        if let Err(e) = fs::remove_dir_all(&pending)
            && e.kind() != io::ErrorKind::NotFound
        {
            return Err(e);
        }
        return if holders.join(id.as_str()).try_exists()? {
            Holder::open(holders, id).map(Some)
        } else {
            Ok(None)
        };
    }
}
