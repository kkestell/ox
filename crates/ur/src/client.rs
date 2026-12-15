//! The stub desktop client and the installer's client shutdown step.

use std::thread;
use std::time::{Duration, Instant};

use anyhow::{Context, Result, bail};
use objc2::MainThreadMarker;
use objc2_app_kit::{NSApplication, NSRunningApplication};
use objc2_foundation::NSString;
use rustix::io::Errno;
use rustix::process::{Pid, Signal, getpid, kill_process, test_kill_process};

use crate::{BUNDLE_ID, service};

/// How long to wait for a client to exit after `SIGTERM`.
const QUIT_WAIT: Duration = Duration::from_secs(10);

/// Runs the client until it is quit or receives `SIGTERM`.
pub fn run() -> Result<()> {
    service::ensure_registered()?;
    let main_thread = MainThreadMarker::new().context("the client must run on the main thread")?;
    NSApplication::sharedApplication(main_thread).run();
    Ok(())
}

/// Sends `SIGTERM` to every running client except this process and waits for each to exit.
pub fn quit_running() -> Result<()> {
    let own = getpid();
    let running = NSRunningApplication::runningApplicationsWithBundleIdentifier(
        &NSString::from_str(BUNDLE_ID),
    );
    for application in running {
        // AppKit reports -1 for an application without a PID. Never signal a group.
        let Some(pid) = Pid::from_raw(application.processIdentifier().max(0)) else {
            continue;
        };
        if pid == own {
            continue;
        }
        match kill_process(pid, Signal::TERM) {
            Ok(()) => wait_for_exit(pid)?,
            Err(Errno::SRCH) => {}
            Err(error) => return Err(error).with_context(|| format!("signalling client {pid}")),
        }
    }
    Ok(())
}

fn wait_for_exit(pid: Pid) -> Result<()> {
    let deadline = Instant::now() + QUIT_WAIT;
    loop {
        match test_kill_process(pid) {
            Err(Errno::SRCH) => return Ok(()),
            Err(error) => return Err(error).with_context(|| format!("checking client {pid}")),
            Ok(()) if Instant::now() >= deadline => {
                bail!("client {pid} did not exit after SIGTERM")
            }
            Ok(()) => thread::sleep(Duration::from_millis(50)),
        }
    }
}
