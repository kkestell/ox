//! `urd`, the per-user Ur daemon, serves clients on a private Unix socket.

mod lock;
mod log;
mod server;
mod stand_in;

use std::fs::{self, DirBuilder, Permissions};
use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
use std::path::Path;
use std::process::ExitCode;
use std::sync::mpsc;
use std::thread;
use std::time::Duration;

use anyhow::{Context, Result};
use signal_hook::consts::{SIGINT, SIGTERM};
use signal_hook::iterator::Signals;
use ur_protocol::Paths;

use crate::log::Log;

#[cfg(target_os = "macos")]
#[global_allocator]
static GLOBAL: mimalloc::MiMalloc = mimalloc::MiMalloc;

/// Build identifier embedded by the build script.
const BUILD_ID: &str = env!("UR_BUILD_ID");

/// How long to wait for a running `urd` to release the daemon lock.
const LOCK_WAIT: Duration = Duration::from_secs(10);

fn main() -> ExitCode {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let result = match args.as_slice() {
        [] => return daemon(LOCK_WAIT),
        [flag, value] if flag == "--lock-wait" => {
            let Some(millis) = value.to_str().and_then(|s| s.parse().ok()) else {
                return usage();
            };
            return daemon(Duration::from_millis(millis));
        }
        [cmd, dir] if cmd == "stand-in" && dir != "--stay" => stand_in::run(true, Path::new(dir)),
        [cmd, flag, dir] if cmd == "stand-in" && flag == "--stay" => {
            stand_in::run(false, Path::new(dir))
        }
        _ => return usage(),
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("urd stand-in {BUILD_ID}: {error}");
            ExitCode::FAILURE
        }
    }
}

fn usage() -> ExitCode {
    eprintln!("usage: urd [--lock-wait <milliseconds> | stand-in [--stay] <directory>]");
    ExitCode::from(2)
}

fn prepare() -> Result<(Paths, Log)> {
    let paths = Paths::from_env()?;
    DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(paths.state())
        .context("creating the state directory")?;
    fs::set_permissions(paths.state(), Permissions::from_mode(0o700))
        .context("setting state directory permissions")?;
    let log = Log::open(&paths.log()).context("opening the daemon log")?;
    Ok((paths, log))
}

fn daemon(lock_wait: Duration) -> ExitCode {
    let (paths, log) = match prepare() {
        Ok(pair) => pair,
        Err(error) => {
            eprintln!("urd: {error:#}");
            return ExitCode::FAILURE;
        }
    };
    if let Err(error) = serve(&paths, &log, lock_wait) {
        log.line(&format!("{error:#}"));
        return ExitCode::FAILURE;
    }
    ExitCode::SUCCESS
}

fn serve(paths: &Paths, log: &Log, lock_wait: Duration) -> Result<()> {
    let lock = lock::take(&paths.lock(), lock_wait, || {
        log.line("waiting for the daemon lock");
    })?;
    let mut signals = Signals::new([SIGTERM, SIGINT]).context("registering shutdown signals")?;
    stand_in::start_all(paths.state())?;
    let listener = server::bind(paths)?;
    log.line("serving");

    // Process exit closes the listener and all clients, including idle connections.
    let (failed, stop) = mpsc::channel();
    let signalled = failed.clone();
    let server_log = log.clone();
    thread::Builder::new().spawn(move || {
        // Keep the lock while this thread can accept, even as main returns on a signal.
        let _lock = lock;
        let _ = failed.send(Err(server::serve(&listener, &server_log)));
    })?;
    thread::Builder::new().spawn(move || {
        if let Some(signal) = signals.forever().next() {
            let _ = signalled.send(Ok(signal));
        }
    })?;
    let signal = stop.recv()?.context("accepting a client")?;
    log.line(&format!("stopping on signal {signal}"));
    Ok(())
}
