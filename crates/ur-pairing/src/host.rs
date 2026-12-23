use anyhow::Result;

/// The name devices on the local network reach this machine by, which it answers to over mDNS.
#[cfg(target_os = "macos")]
pub(crate) fn name() -> Result<String> {
    use anyhow::{Context, ensure};

    let output = std::process::Command::new("/usr/sbin/scutil")
        .args(["--get", "LocalHostName"])
        .output()
        .context("reading this machine's local name")?;
    ensure!(output.status.success(), "this machine has no local name");
    let name = String::from_utf8(output.stdout)?;
    Ok(format!("{}.local", name.trim()))
}

/// The name devices on the local network reach this machine by, which it answers to over mDNS.
#[cfg(not(target_os = "macos"))]
pub(crate) fn name() -> Result<String> {
    let system = rustix::system::uname();
    let name = system.nodename().to_str()?;
    let label = name.split('.').next().unwrap_or(name);
    Ok(format!("{label}.local"))
}
