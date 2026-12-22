//! `ur`, the macOS bundle installer for `urd`.

mod install;
mod service;

use std::process::ExitCode;

use anyhow::{Result, bail};

/// Build identifier embedded by the build script.
const BUILD_ID: &str = env!("UR_BUILD_ID");

/// What one run of `ur` does, chosen by its first argument.
enum Mode {
    Install,
    Register,
    Uninstall,
}

impl Mode {
    fn from_args() -> Result<Self> {
        let mut args = std::env::args_os().skip(1);
        match (args.next().as_deref(), args.next()) {
            (Some(arg), None) if arg == "install" => Ok(Self::Install),
            (Some(arg), None) if arg == "register" => Ok(Self::Register),
            (Some(arg), None) if arg == "uninstall" => Ok(Self::Uninstall),
            _ => bail!("usage: ur install | register | uninstall"),
        }
    }
}

fn main() -> ExitCode {
    let result = Mode::from_args().and_then(|mode| match mode {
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
