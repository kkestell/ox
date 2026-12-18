//! `urd`, the per-user Ur daemon, serves clients on a private Unix socket.

mod conversation;
mod lock;
mod log;
mod server;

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

use crate::{conversation::Sessions, log::Log};

#[cfg(target_os = "macos")]
#[global_allocator]
static GLOBAL: mimalloc::MiMalloc = mimalloc::MiMalloc;

/// Build identifier embedded by the build script.
const BUILD_ID: &str = env!("UR_BUILD_ID");

/// How long to wait for a running `urd` to release the daemon lock.
const LOCK_WAIT: Duration = Duration::from_secs(10);

/// How long a ready session waits for input before urd parks it.
const PARK_AFTER: Duration = Duration::from_mins(10);

fn main() -> ExitCode {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    if let [flag, path] = args.as_slice()
        && flag == "--check-database"
    {
        if let Err(error) = conversation::check_database(Path::new(path)) {
            eprintln!("{error:#}");
            return ExitCode::FAILURE;
        }
        return ExitCode::SUCCESS;
    }
    let mut flags = args.as_slice();
    let mut lock_wait = LOCK_WAIT;
    let mut segment_size = None;
    let mut park_after = PARK_AFTER;
    while let [flag, value, rest @ ..] = flags {
        let Some(n) = value.to_str().and_then(|s| s.parse().ok()) else {
            return usage();
        };
        match flag.to_str() {
            Some("--lock-wait") => lock_wait = Duration::from_millis(n),
            Some("--segment-size") if n > 0 => segment_size = Some(n),
            Some("--park-after") => park_after = Duration::from_millis(n),
            _ => return usage(),
        }
        flags = rest;
    }
    if !flags.is_empty() {
        return usage();
    }
    daemon(lock_wait, segment_size, park_after)
}

fn usage() -> ExitCode {
    eprintln!(
        "usage: urd [--lock-wait <milliseconds>] [--segment-size <bytes>] [--park-after <milliseconds>] | urd --check-database <path>"
    );
    ExitCode::from(2)
}

fn prepare() -> Result<(Paths, Log)> {
    let paths = Paths::from_env()?;
    for dir in [paths.state(), paths.data(), &paths.pi_sessions()] {
        DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(dir)
            .with_context(|| format!("creating {}", dir.display()))?;
        fs::set_permissions(dir, Permissions::from_mode(0o700))
            .with_context(|| format!("setting permissions on {}", dir.display()))?;
    }
    let log = Log::open(&paths.log()).context("opening the daemon log")?;
    Ok((paths, log))
}

fn daemon(lock_wait: Duration, segment_size: Option<u64>, park_after: Duration) -> ExitCode {
    let (paths, log) = match prepare() {
        Ok(pair) => pair,
        Err(error) => {
            eprintln!("urd: {error:#}");
            return ExitCode::FAILURE;
        }
    };
    if let Err(error) = serve(&paths, &log, lock_wait, segment_size, park_after) {
        log.line(&format!("{error:#}"));
        return ExitCode::FAILURE;
    }
    ExitCode::SUCCESS
}

fn serve(
    paths: &Paths,
    log: &Log,
    lock_wait: Duration,
    segment_size: Option<u64>,
    park_after: Duration,
) -> Result<()> {
    let lock = lock::take(&paths.lock(), lock_wait, || {
        log.line("waiting for the daemon lock");
    })?;
    let mut signals = Signals::new([SIGTERM, SIGINT]).context("registering shutdown signals")?;
    let sessions = Sessions::open(paths, log.clone(), segment_size, park_after)?;
    let listener = server::bind(paths)?;
    log.line("serving");

    // Process exit closes the listener and all clients, including idle connections.
    let (failed, stop) = mpsc::channel();
    let signalled = failed.clone();
    let server_log = log.clone();
    thread::Builder::new().spawn(move || {
        // Keep the lock while this thread can accept, even as main returns on a signal.
        let _lock = lock;
        let _ = failed.send(Err(server::serve(&listener, &server_log, &sessions)));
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
