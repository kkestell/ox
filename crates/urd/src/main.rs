//! `urd`, the per-user Ur daemon, serves clients on a private Unix socket.

mod conversation;
mod lock;
mod log;
mod mcp;
mod server;

use std::fs::{self, DirBuilder, Permissions};
use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
use std::path::Path;
use std::process::ExitCode;
use std::sync::{Arc, mpsc};
use std::thread;
use std::time::Duration;

use anyhow::{Context, Result};
use signal_hook::consts::{SIGINT, SIGTERM};
use signal_hook::iterator::Signals;
use ur_protocol::Paths;

use crate::conversation::{Harness, Sessions};
use crate::log::Log;

#[cfg(target_os = "macos")]
#[global_allocator]
static GLOBAL: mimalloc::MiMalloc = mimalloc::MiMalloc;

/// Build identifier for the log and the handshake.
const BUILD_ID: &str = "dev";

/// How long a ready session waits for input before urd parks it.
const PARK_AFTER: Duration = Duration::from_mins(10);

fn main() -> ExitCode {
    let args: Vec<_> = std::env::args().skip(1).collect();
    if let [command, socket, session, token] = args.as_slice()
        && command == "mcp"
    {
        let (input, output) = (std::io::stdin().lock(), std::io::stdout().lock());
        return match mcp::serve(Path::new(socket), session, token, input, output) {
            Ok(()) => ExitCode::SUCCESS,
            Err(error) => {
                eprintln!("urd mcp: {error:#}");
                ExitCode::FAILURE
            }
        };
    }
    let park_after = match args.as_slice() {
        [] => Some(PARK_AFTER),
        [flag, ms] if flag == "--park-after" => ms.parse().ok().map(Duration::from_millis),
        _ => None,
    };
    let Some(park_after) = park_after else {
        eprintln!(
            "usage: urd [--park-after <milliseconds>]\n       urd mcp <socket> <session> <token>"
        );
        return ExitCode::from(2);
    };
    daemon(park_after)
}

fn prepare() -> Result<(Paths, Log)> {
    let paths = Paths::from_env()?;
    for dir in [paths.state(), paths.data()] {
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

fn daemon(park_after: Duration) -> ExitCode {
    let (paths, log) = match prepare() {
        Ok(pair) => pair,
        Err(error) => {
            eprintln!("urd: {error:#}");
            return ExitCode::FAILURE;
        }
    };
    if let Err(error) = serve(&paths, &log, park_after) {
        log.line(&format!("{error:#}"));
        return ExitCode::FAILURE;
    }
    ExitCode::SUCCESS
}

fn serve(paths: &Paths, log: &Log, park_after: Duration) -> Result<()> {
    let lock = lock::take(&paths.lock(), || {
        log.line("waiting for the daemon lock");
    })?;
    let mut signals = Signals::new([SIGTERM, SIGINT]).context("registering shutdown signals")?;
    let home = std::env::home_dir().context("no home directory")?;
    let harnesses = Harness::configured(&home.join(".config/ur/config.json"))?;
    let sessions = Sessions::open(paths, harnesses, log.clone(), park_after)?;
    let listener = server::bind(paths)?;
    log.line("serving");

    // Process exit closes the listener and all clients, including idle connections.
    let (failed, stop) = mpsc::channel();
    let signalled = failed.clone();
    let server_log = log.clone();
    let server = Arc::clone(&sessions);
    thread::Builder::new().spawn(move || {
        // Keep the lock while this thread can accept, even as main returns on a signal.
        let _lock = lock;
        let _ = failed.send(Err(server::serve(&listener, &server_log, &server)));
    })?;
    thread::Builder::new().spawn(move || {
        if let Some(signal) = signals.forever().next() {
            let _ = signalled.send(Ok(signal));
        }
    })?;
    let stopped = stop.recv()?;
    let _agents = sessions.stop_agents();
    let signal = stopped.context("accepting a client")?;
    log.line(&format!("stopping on signal {signal}"));
    Ok(())
}
