//! Install spike stand-in: record a heartbeat inside or outside `urd`'s session.

use std::fs::{File, OpenOptions, TryLockError};
use std::io::{self, Write};
use std::path::Path;
use std::process::ExitCode;
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// Build identifier embedded by the build script.
const BUILD_ID: &str = env!("UR_BUILD_ID");

/// Time between the stand-in's lines.
const TICK: Duration = Duration::from_millis(100);

fn main() -> ExitCode {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let (detach, dir) = match args.as_slice() {
        [dir] if dir != "--stay" => (true, dir),
        [flag, dir] if flag == "--stay" => (false, dir),
        _ => {
            eprintln!("usage: ur-hold [--stay] <directory>");
            return ExitCode::from(2);
        }
    };
    match stand_in(detach, Path::new(dir)) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("ur-hold {BUILD_ID}: {error}");
            ExitCode::FAILURE
        }
    }
}

/// Appends a numbered line every tick unless another stand-in owns this directory.
fn stand_in(detach: bool, dir: &Path) -> io::Result<()> {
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
