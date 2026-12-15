//! Registration of the calling bundle's `urd` launch agent with `SMAppService`.

use std::fmt;
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

use anyhow::{Result, anyhow, bail};
use block2::RcBlock;
use objc2::rc::Retained;
use objc2_foundation::{NSError, NSString};
use objc2_service_management::{SMAppService, SMAppServiceStatus};

/// File name in the bundle's `Contents/Library/LaunchAgents`.
const PLIST_NAME: &str = "org.kkestell.ur.plist";

/// How long to retry registration after an unregistration.
const REGISTER_RETRY: Duration = Duration::from_secs(5);

/// How long to wait for the completion handler after asking launchd to end `urd`.
const UNREGISTER_WAIT: Duration = Duration::from_secs(30);

/// Whether launchd will run `urd`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Status {
    NotRegistered,
    Enabled,
    RequiresApproval,
    NotFound,
}

impl fmt::Display for Status {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::NotRegistered => "not registered",
            Self::Enabled => "enabled",
            Self::RequiresApproval => "requires approval",
            Self::NotFound => "not found",
        })
    }
}

/// Returns the registration status of `urd`.
pub fn status() -> Status {
    // SAFETY: `status` takes no arguments and may be called from any thread.
    match unsafe { agent().status() } {
        SMAppServiceStatus::Enabled => Status::Enabled,
        SMAppServiceStatus::RequiresApproval => Status::RequiresApproval,
        SMAppServiceStatus::NotFound => Status::NotFound,
        _ => Status::NotRegistered,
    }
}

/// Registers a missing agent and opens Login Items if the user needs to approve it.
pub fn ensure_registered() -> Result<()> {
    let result = match status() {
        Status::Enabled => return Ok(()),
        Status::RequiresApproval => Ok(()),
        Status::NotRegistered | Status::NotFound => register(),
    };
    // A denied registration can itself change the status to RequiresApproval.
    if status() == Status::RequiresApproval {
        // SAFETY: `openSystemSettingsLoginItems` takes no arguments and runs on our main thread.
        unsafe { SMAppService::openSystemSettingsLoginItems() };
    }
    result
}

/// Replaces the registration after changing the agent executable.
pub fn register_again() -> Result<()> {
    unregister()?;
    let deadline = Instant::now() + REGISTER_RETRY;
    loop {
        match register() {
            Ok(()) => return Ok(()),
            Err(error) if Instant::now() >= deadline => return Err(error),
            Err(_) => thread::sleep(Duration::from_millis(250)),
        }
    }
}

/// Unregisters `urd` and waits until launchd has ended it, if registered.
pub fn unregister() -> Result<()> {
    if matches!(status(), Status::NotRegistered | Status::NotFound) {
        return Ok(());
    }
    let (sender, receiver) = mpsc::channel();
    let handler = RcBlock::new(move |error: *mut NSError| {
        // SAFETY: the callback receives null or a valid NSError that lives for the call.
        let failure = unsafe { error.as_ref() }.map(describe);
        // A timeout may have dropped the receiver.
        let _ = sender.send(failure);
    });
    // SAFETY: the block owns its thread-safe capture and accepts the nullable NSError pointer.
    unsafe { agent().unregisterWithCompletionHandler(&handler) };
    match receiver.recv_timeout(UNREGISTER_WAIT) {
        Ok(None) => Ok(()),
        Ok(Some(failure)) => bail!("unregistering urd: {failure}"),
        Err(_) => bail!("unregistering urd: no answer from launchd"),
    }
}

fn register() -> Result<()> {
    // SAFETY: `registerAndReturnError` takes no arguments and may be called from any thread.
    unsafe { agent().registerAndReturnError() }
        .map_err(|error| anyhow!("registering urd: {}", describe(&error)))
}

fn agent() -> Retained<SMAppService> {
    // SAFETY: the NSString names the launch agent plist shipped in Ur.app.
    unsafe { SMAppService::agentServiceWithPlistName(&NSString::from_str(PLIST_NAME)) }
}

fn describe(error: &NSError) -> String {
    format!(
        "{} ({} {})",
        error.localizedDescription(),
        error.domain(),
        error.code()
    )
}
