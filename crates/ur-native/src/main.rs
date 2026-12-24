//! `ur-agent`, Ur's own agent. `urd` runs it for each session, and to list its models.

use std::process::ExitCode;

fn main() -> ExitCode {
    match ur_native::run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("ur-agent: {error:#}");
            ExitCode::FAILURE
        }
    }
}
