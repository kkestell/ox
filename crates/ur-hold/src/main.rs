//! Runs one holder independently of the daemon that started it.

use std::process::ExitCode;

fn main() -> ExitCode {
    ur_hold::run()
}
