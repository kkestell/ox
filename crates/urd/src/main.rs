//! `urd`, the per-user Ur daemon. For the install spike it starts two stand-ins and answers handshakes.

use std::fs::{self, File, OpenOptions, TryLockError};
use std::io::Write;
use std::os::unix::net::UnixListener;
use std::path::Path;
use std::process::{Command, ExitCode, Stdio};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use anyhow::{Context, Result, bail};
use mimalloc::MiMalloc;

#[global_allocator]
static GLOBAL: MiMalloc = MiMalloc;

/// Build identifier embedded by the build script.
const BUILD_ID: &str = env!("UR_BUILD_ID");

/// How long to wait for a running `urd` to release the daemon lock.
const LOCK_WAIT: Duration = Duration::from_secs(10);

fn main() -> ExitCode {
    let state = match ur_protocol::state_dir() {
        Ok(state) => state,
        Err(error) => {
            eprintln!("urd: {error}");
            return ExitCode::FAILURE;
        }
    };
    if let Err(error) = serve(&state) {
        log(&state, &format!("{error:#}"));
        return ExitCode::FAILURE;
    }
    ExitCode::SUCCESS
}

fn serve(state: &Path) -> Result<()> {
    fs::create_dir_all(state).context("creating the state directory")?;
    let _lock = take_lock(&state.join("urd.lock"))?;
    start_stand_in(&state.join("spike/standin"), true)?;
    start_stand_in(&state.join("spike/control"), false)?;

    let pending = state.join(format!("urd.sock.{}", std::process::id()));
    let listener = UnixListener::bind(&pending).context("binding the client socket")?;
    fs::rename(&pending, ur_protocol::socket_path()?).context("publishing the client socket")?;
    log(state, "serving");
    for client in listener.incoming() {
        // A client may disconnect before reading the answer.
        let _ = ur_protocol::answer(&client.context("accepting a client")?, BUILD_ID);
    }
    Ok(())
}

/// Holds an exclusive lock for as long as the returned file is open.
fn take_lock(path: &Path) -> Result<File> {
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(path)
        .context("opening the daemon lock")?;
    let deadline = Instant::now() + LOCK_WAIT;
    loop {
        match file.try_lock() {
            Ok(()) => return Ok(file),
            Err(TryLockError::Error(error)) => return Err(error).context("taking the daemon lock"),
            Err(TryLockError::WouldBlock) if Instant::now() >= deadline => {
                bail!("another urd holds the daemon lock");
            }
            Err(TryLockError::WouldBlock) => thread::sleep(Duration::from_millis(50)),
        }
    }
}

/// Starts the `ur-hold` beside this executable as a stand-in writing to `dir`.
fn start_stand_in(dir: &Path, detach: bool) -> Result<()> {
    fs::create_dir_all(dir).context("creating the stand-in directory")?;
    let mut command = Command::new(std::env::current_exe()?.with_file_name("ur-hold"));
    if !detach {
        command.arg("--stay");
    }
    let mut child = command
        .arg(dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .context("starting ur-hold")?;
    // A surviving stand-in already owns its lock. Reap the redundant child in that case.
    thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

fn log(state: &Path, message: &str) {
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_millis());
    let line = format!(
        "{millis} urd {BUILD_ID} {}: {message}\n",
        std::process::id()
    );
    let result = OpenOptions::new()
        .create(true)
        .append(true)
        .open(state.join("urd.log"))
        .and_then(|mut log| log.write_all(line.as_bytes()));
    if result.is_err() {
        eprint!("{line}");
    }
}
