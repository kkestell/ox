//! `oxd`, the per-user Ox daemon, serves clients on a private Unix socket.

mod conversation;
mod lock;
mod log;
mod mcp;
mod remote;
mod repositories;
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
use ox_protocol::Paths;
use signal_hook::consts::{SIGINT, SIGTERM};
use signal_hook::iterator::Signals;

use crate::conversation::{Sessions, search_path};
use crate::log::Log;
use crate::remote::Remote;
use crate::server::Server;

#[cfg(target_os = "macos")]
#[global_allocator]
static GLOBAL: mimalloc::MiMalloc = mimalloc::MiMalloc;

/// How oxd was asked to run.
struct Options {
    /// How long a ready session waits for input before oxd parks it.
    park_after: Duration,
    /// The port for paired devices, if they can connect.
    remote_port: Option<u16>,
}

impl Options {
    fn parse(args: &[&str]) -> Option<Self> {
        let mut options = Self {
            park_after: Duration::from_mins(10),
            remote_port: None,
        };
        let (flags, []) = args.as_chunks() else {
            return None;
        };
        for [flag, value] in flags {
            match *flag {
                "--park-after" => options.park_after = Duration::from_millis(value.parse().ok()?),
                "--remote-port" => options.remote_port = Some(value.parse().ok()?),
                _ => return None,
            }
        }
        Some(options)
    }
}

const USAGE: &str = "\
usage: oxd [--park-after <milliseconds>] [--remote-port <port>]
       oxd login [<provider>]
       oxd mcp <socket> <session> <token>";

fn main() -> ExitCode {
    let args: Vec<_> = std::env::args().skip(1).collect();
    let args: Vec<_> = args.iter().map(String::as_str).collect();
    let done = match *args {
        ["mcp", socket, session, token] => {
            let (input, output) = (std::io::stdin().lock(), std::io::stdout());
            mcp::serve(Path::new(socket), session, token, input, output)
        }
        ["login"] => {
            println!("Available providers:");
            for (_, provider) in ox_agents::providers() {
                println!("  {:<14} {}", provider.id, provider.name);
            }
            Ok(())
        }
        ["login", provider] => login(provider),
        _ => {
            let Some(options) = Options::parse(&args) else {
                eprintln!("{USAGE}");
                return ExitCode::from(2);
            };
            return daemon(&options);
        }
    };
    match done {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("oxd {}: {error:#}", args[0]);
            ExitCode::FAILURE
        }
    }
}

/// Create the directory `dir` if it is missing, and keep it to the user.
fn private(dir: &Path) -> Result<()> {
    DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(dir)
        .with_context(|| format!("creating {}", dir.display()))?;
    fs::set_permissions(dir, Permissions::from_mode(0o700))
        .with_context(|| format!("setting permissions on {}", dir.display()))
}

/// Sign in with the harness that offers `id`.
fn login(id: &str) -> Result<()> {
    let (harness, provider) = ox_agents::provider(id)?;
    let paths = Paths::from_env()?;
    private(paths.data())?;
    let home = paths.data().join(harness.id());
    private(&home)?;
    (provider.login)(&home)
}

fn prepare() -> Result<(Paths, Log)> {
    let paths = Paths::from_env()?;
    for dir in [paths.state(), paths.data()] {
        private(dir)?;
    }
    let log = Log::open(&paths.log()).context("opening the daemon log")?;
    Ok((paths, log))
}

fn daemon(options: &Options) -> ExitCode {
    let (paths, log) = match prepare() {
        Ok(pair) => pair,
        Err(error) => {
            eprintln!("oxd: {error:#}");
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
    let oxd = std::env::current_exe().context("finding this program")?;
    let sessions = Sessions::open(paths, oxd, path, log.clone(), options.park_after)?;
    sessions.follow_pulls()?;
    let remote = match options.remote_port {
        Some(port) => Some(Arc::new(Remote::open(port, paths.pairing())?)),
        None => None,
    };
    let listener = server::bind(paths)?;
    log.line("serving");

    // Process exit closes the listener and all clients, including idle connections.
    let (failed, stop) = mpsc::channel();
    let signaled = failed.clone();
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
            let _ = signaled.send(Ok(signal));
        }
    })?;
    let stopped = stop.recv()?;
    sessions.stop_all();
    let signal = stopped.context("accepting a client")?;
    log.line(&format!("stopping on signal {signal}"));
    Ok(())
}
