use std::fs::{File, OpenOptions, TryLockError};
use std::path::Path;
use std::sync::mpsc::{self, RecvTimeoutError};
use std::thread;
use std::time::Duration;

use anyhow::{Context, Result, bail};

/// Holds an exclusive lock for as long as the returned file is open.
///
/// When the lock is held, calls `waiting` once and blocks for up to `wait`.
pub fn take(path: &Path, wait: Duration, waiting: impl FnOnce()) -> Result<File> {
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(path)
        .context("opening the daemon lock")?;
    match try_lock(&file) {
        Ok(()) => return Ok(file),
        Err(TryLockError::Error(error)) => return Err(error).context("taking the daemon lock"),
        Err(TryLockError::WouldBlock) => waiting(),
    }
    // On timeout urd exits, ending the thread blocked in flock.
    let (send, receive) = mpsc::channel();
    thread::Builder::new().spawn(move || {
        let _ = send.send(file.lock().map(|()| file));
    })?;
    match receive.recv_timeout(wait) {
        Ok(result) => result.context("taking the daemon lock"),
        Err(RecvTimeoutError::Timeout) => bail!("another urd holds the daemon lock"),
        Err(RecvTimeoutError::Disconnected) => bail!("daemon lock thread stopped"),
    }
}

fn try_lock(file: &File) -> Result<(), TryLockError> {
    #[cfg(test)]
    tests::TRIES.update(|n| n + 1);
    file.try_lock()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    const HANG: Duration = Duration::from_secs(60);
    thread_local! { pub(super) static TRIES: Cell<usize> = const { Cell::new(0) }; }

    #[test]
    fn waiting_take_tries_the_lock_once() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("urd.lock");
        let first = take(&path, HANG, || panic!("lock already held")).unwrap();
        let (waiting, started) = mpsc::channel();
        let second = thread::spawn(move || {
            let lock = take(&path, HANG, || waiting.send(()).unwrap())
                .expect("test hung or failed taking the lock");
            (lock, TRIES.get())
        });
        started.recv_timeout(HANG).expect("test hung: no waiter");
        assert!(!second.is_finished());
        drop(first);
        let (_lock, tries) = second.join().unwrap();
        assert_eq!(tries, 1);
    }
}
