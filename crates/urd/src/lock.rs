use std::fs::{File, OpenOptions, TryLockError};
use std::path::Path;

use anyhow::{Context, Result};

/// Holds an exclusive lock for as long as the returned file is open.
///
/// When the lock is held, calls `waiting` once and blocks until it is released.
pub fn take(path: &Path, waiting: impl FnOnce()) -> Result<File> {
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(path)
        .context("opening the daemon lock")?;
    match file.try_lock() {
        Ok(()) => return Ok(file),
        Err(TryLockError::Error(error)) => return Err(error).context("taking the daemon lock"),
        Err(TryLockError::WouldBlock) => waiting(),
    }
    file.lock().context("taking the daemon lock")?;
    Ok(file)
}
