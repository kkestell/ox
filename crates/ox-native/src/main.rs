//! `ox-agent`, Ox's own agent. `oxd` runs it for each session, and to list its models.

use std::process::ExitCode;

fn main() -> ExitCode {
    match ox_native::run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("ox-agent: {error:#}");
            ExitCode::FAILURE
        }
    }
}
