//! `urd`, the per-user Ur daemon, serves clients on a private Unix socket.

mod conversation;
mod lock;
mod log;
mod mcp;
mod remote;
mod server;
mod told;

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

use crate::conversation::{Sessions, search_path};
use crate::log::Log;
use crate::remote::Remote;
use crate::server::Server;

#[cfg(target_os = "macos")]
#[global_allocator]
static GLOBAL: mimalloc::MiMalloc = mimalloc::MiMalloc;

/// Build identifier for the log and the handshake.
const BUILD_ID: &str = "dev";

/// How urd was asked to run.
struct Options {
    /// How long a ready session waits for input before urd parks it.
    park_after: Duration,
    /// The port for paired devices, if they can connect.
    remote_port: Option<u16>,
}

impl Options {
    fn parse(args: &[String]) -> Option<Self> {
        let mut options = Self {
            park_after: Duration::from_mins(10),
            remote_port: None,
        };
        let (flags, []) = args.as_chunks() else {
            return None;
        };
        for [flag, value] in flags {
            match flag.as_str() {
                "--park-after" => options.park_after = Duration::from_millis(value.parse().ok()?),
                "--remote-port" => options.remote_port = Some(value.parse().ok()?),
                _ => return None,
            }
        }
        Some(options)
    }
}

fn main() -> ExitCode {
    let args: Vec<_> = std::env::args().skip(1).collect();
    if let [command, socket, session, token] = args.as_slice()
        && command == "mcp"
    {
        let (input, output) = (std::io::stdin().lock(), std::io::stdout());
        return match mcp::serve(Path::new(socket), session, token, input, output) {
            Ok(()) => ExitCode::SUCCESS,
            Err(error) => {
                eprintln!("urd mcp: {error:#}");
                ExitCode::FAILURE
            }
        };
    }
    let Some(options) = Options::parse(&args) else {
        eprintln!(
            "usage: urd [--park-after <milliseconds>] [--remote-port <port>]\n       urd mcp <socket> <session> <token>"
        );
        return ExitCode::from(2);
    };
    daemon(&options)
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

fn daemon(options: &Options) -> ExitCode {
    let (paths, log) = match prepare() {
        Ok(pair) => pair,
        Err(error) => {
            eprintln!("urd: {error:#}");
            return ExitCode::FAILURE;
        }
    };
    if let Err(error) = serve(&paths, &log, options) {
        log.line(&format!("{error:#}"));
        return ExitCode::FAILURE;
    }
    ExitCode::SUCCESS
}

fn serve(paths: &Paths, log: &Log, options: &Options) -> Result<()> {
    let lock = lock::take(&paths.lock(), || {
        log.line("waiting for the daemon lock");
    })?;
    let mut signals = Signals::new([SIGTERM, SIGINT]).context("registering shutdown signals")?;
    let path = std::env::var_os("PATH").unwrap_or_default();
    let path = search_path(&path, std::env::home_dir().as_deref())?;
    let sessions = Sessions::open(paths, path, log.clone(), options.park_after)?;
    let remote = match options.remote_port {
        Some(port) => Some(Arc::new(Remote::open(port, paths.pairing())?)),
        None => None,
    };
    let listener = server::bind(paths)?;
    log.line("serving");

    // Process exit closes the listener and all clients, including idle connections.
    let (failed, stop) = mpsc::channel();
    let signalled = failed.clone();
    let server = Server::new(log.clone(), Arc::clone(&sessions), remote.clone());
    if let Some(remote) = remote {
        let (server, failed) = (Arc::clone(&server), failed.clone());
        thread::Builder::new().spawn(move || {
            let _ = failed.send(Err(server.serve_devices(&remote)));
        })?;
    }
    thread::Builder::new().spawn(move || {
        // Keep the lock while this thread can accept, even as main returns on a signal.
        let _lock = lock;
        let _ = failed.send(Err(server.serve(&listener)));
    })?;
    thread::Builder::new().spawn(move || {
        if let Some(signal) = signals.forever().next() {
            let _ = signalled.send(Ok(signal));
        }
    })?;
    let stopped = stop.recv()?;
    sessions.stop_all();
    let signal = stopped.context("accepting a client")?;
    log.line(&format!("stopping on signal {signal}"));
    Ok(())
}
