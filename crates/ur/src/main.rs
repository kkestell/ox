//! `ur`, the Ur desktop client and macOS bundle installer.

#![expect(
    clippy::multiple_crate_versions,
    reason = "GPUI Kit requires incompatible transitive versions"
)]

mod client;
mod install;
mod service;

use std::process::ExitCode;

use anyhow::{Result, bail};
use mimalloc::MiMalloc;

#[global_allocator]
static GLOBAL: MiMalloc = MiMalloc;

/// Build identifier embedded by the build script.
const BUILD_ID: &str = env!("UR_BUILD_ID");

/// Bundle identifier of `Ur.app`, also the launch agent label.
const BUNDLE_ID: &str = "org.kkestell.ur";

#[cfg(test)]
fn bin_dir() -> &'static std::path::Path {
    std::path::Path::new(env!("OUT_DIR"))
        .ancestors()
        .find(|dir| dir.ends_with("build"))
        .unwrap()
        .parent()
        .unwrap()
}

/// What one run of `ur` does, chosen by its first argument.
enum Mode {
    Client,
    Install,
    Register,
    Uninstall,
}

impl Mode {
    fn from_args() -> Result<Self> {
        let mut args = std::env::args_os().skip(1);
        match (args.next().as_deref(), args.next()) {
            (None, None) => Ok(Self::Client),
            (Some(arg), None) if arg == "install" => Ok(Self::Install),
            (Some(arg), None) if arg == "register" => Ok(Self::Register),
            (Some(arg), None) if arg == "uninstall" => Ok(Self::Uninstall),
            _ => bail!("usage: ur [install | register | uninstall]"),
        }
    }
}

fn main() -> ExitCode {
    let result = Mode::from_args().and_then(|mode| match mode {
        Mode::Client => client::run(),
        Mode::Install => install::install(),
        Mode::Register => install::register(),
        Mode::Uninstall => install::uninstall(),
    });
    if let Err(error) = result {
        eprintln!("ur: {error:#}");
        return ExitCode::FAILURE;
    }
    ExitCode::SUCCESS
}
