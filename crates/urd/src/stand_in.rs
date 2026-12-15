//! Stand-ins for the live install spike, started only by a bundled daemon.

use std::fs::{self, File, OpenOptions, TryLockError};
use std::io::{self, Write};
use std::path::Path;
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use anyhow::{Context, Result};

/// Time between the stand-in's lines.
const TICK: Duration = Duration::from_millis(100);

pub fn start_all(state: &Path) -> Result<()> {
    let exe = std::env::current_exe()?;
    if !exe.ends_with("Contents/MacOS/urd") {
        return Ok(());
    }
    start_stand_in(&exe, &state.join("spike/standin"), true)?;
    start_stand_in(&exe, &state.join("spike/control"), false)
}

/// Starts another copy of `urd` as a stand-in writing to `dir`.
fn start_stand_in(exe: &Path, dir: &Path, detach: bool) -> Result<()> {
    fs::create_dir_all(dir).context("creating the stand-in directory")?;
    let mut command = Command::new(exe);
    command.arg("stand-in");
    if !detach {
        command.arg("--stay");
    }
    let mut child = command
        .arg(dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .context("starting the stand-in")?;
    // A surviving stand-in already owns its lock. Reap the redundant child in that case.
    thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

/// Appends a numbered line every tick unless another stand-in owns this directory.
pub fn run(detach: bool, dir: &Path) -> io::Result<()> {
    if detach {
        // SAFETY: `setsid` takes no arguments and only changes this process's session.
        if unsafe { libc::setsid() } == -1 {
            return Err(io::Error::last_os_error());
        }
    }
    let lock = File::create(dir.join("lock"))?;
    match lock.try_lock() {
        Ok(()) => {}
        Err(TryLockError::WouldBlock) => return Ok(()),
        Err(TryLockError::Error(error)) => return Err(error),
    }
    let lines = dir.join("lines");
    OpenOptions::new().create(true).append(true).open(&lines)?;
    let pid = std::process::id();
    for number in 1_u64.. {
        let millis = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |elapsed| elapsed.as_millis());
        // Reopening without create ends the stand-in once its directory is removed.
        OpenOptions::new()
            .append(true)
            .open(&lines)?
            .write_all(format!("{number} {pid} {millis}\n").as_bytes())?;
        thread::sleep(TICK);
    }
    Ok(())
}
