//! Bundle placement, registration from the installed copy, and removal on macOS.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::thread;
use std::time::{Duration, Instant};

use anyhow::{Context, Result, bail, ensure};
use rustix::fs::{CWD, RenameFlags, renameat_with};
use ur_protocol::{Connection, Paths};

use crate::{BUILD_ID, client, service};

/// How long to wait for this build's `urd` to answer a handshake.
const HANDSHAKE_WAIT: Duration = Duration::from_secs(10);

/// A bundle left at the staging path until its replacement has started.
#[derive(Debug)]
struct ReplacedBundle(PathBuf);

impl ReplacedBundle {
    fn remove(self) -> io::Result<()> {
        fs::remove_dir_all(self.0)
    }
}

/// Installs this bundle as `~/Applications/Ur.app` and restarts `urd` and the client from it.
pub fn install() -> Result<()> {
    let source = own_bundle()?;
    let applications = std::env::home_dir()
        .context("no home directory")?
        .join("Applications");
    fs::create_dir_all(&applications).context("creating ~/Applications")?;
    let installed = applications.join("Ur.app");
    let replaced = place_bundle(&source, &applications.join(".Ur.staged"), &installed)
        .context("installing the bundle")?;

    // SMAppService registers the agent belonging to the *calling* bundle.
    let registered = Command::new(installed.join("Contents/MacOS/ur"))
        .arg("register")
        .status()
        .context("running the installed ur")?;
    ensure!(
        registered.success(),
        "the installed ur did not register urd"
    );

    client::quit_running()?;
    let opened = Command::new("/usr/bin/open")
        .arg(&installed)
        .status()
        .context("running open")?;
    ensure!(
        opened.success(),
        "open could not start the installed client"
    );

    if let Some(replaced) = replaced {
        replaced.remove().context("removing the previous bundle")?;
    }
    Ok(())
}

/// Registers `urd` again and waits for this build's daemon to answer.
pub fn register() -> Result<()> {
    let socket = Paths::from_env()?.socket();
    service::register_again()?;
    let deadline = Instant::now() + HANDSHAKE_WAIT;
    loop {
        let answer = Connection::connect(&socket, "ur-register", BUILD_ID)
            .map(|connection| connection.urd().clone());
        if answer.as_ref().is_ok_and(|urd| urd.build == BUILD_ID) {
            return Ok(());
        }
        if Instant::now() >= deadline {
            bail!(
                "urd did not answer with build {BUILD_ID}; registration status: {}; last answer: {answer:?}",
                service::status()
            );
        }
        thread::sleep(Duration::from_millis(100));
    }
}

/// Quits the client, unregisters `urd`, and removes this bundle.
pub fn uninstall() -> Result<()> {
    let bundle = own_bundle()?;
    client::quit_running()?;
    service::unregister()?;
    fs::remove_dir_all(bundle).context("removing the bundle")
}

/// Returns the bundle whose `Contents/MacOS` holds this executable.
fn own_bundle() -> Result<PathBuf> {
    let executable = std::env::current_exe()?;
    app_bundle(&executable)
        .map(Path::to_owned)
        .with_context(|| format!("{} is not in an app bundle", executable.display()))
}

pub(super) fn app_bundle(executable: &Path) -> Option<&Path> {
    executable.ancestors().nth(3).filter(|path| {
        executable.ends_with("Contents/MacOS/ur") && path.join("Contents/Info.plist").is_file()
    })
}

/// Publishes a fresh copy without overwriting any file running processes still use.
fn place_bundle(
    source: &Path,
    staging: &Path,
    installed: &Path,
) -> io::Result<Option<ReplacedBundle>> {
    if staging.try_exists()? {
        fs::remove_dir_all(staging)?;
    }
    copy_tree(source, staging)?;
    if installed.try_exists()? {
        renameat_with(CWD, staging, CWD, installed, RenameFlags::EXCHANGE)?;
        Ok(Some(ReplacedBundle(staging.to_owned())))
    } else {
        fs::rename(staging, installed)?;
        Ok(None)
    }
}

/// Copies the bundle's directories and regular files into a new directory.
fn copy_tree(source: &Path, destination: &Path) -> io::Result<()> {
    fs::create_dir(destination)?;
    for entry in fs::read_dir(source)? {
        let entry = entry?;
        let target = destination.join(entry.file_name());
        let kind = entry.file_type()?;
        if kind.is_dir() {
            copy_tree(&entry.path(), &target)?;
        } else if kind.is_file() {
            fs::copy(entry.path(), target)?;
        } else {
            return Err(io::Error::other(format!(
                "unsupported bundle entry: {}",
                entry.path().display()
            )));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::{MetadataExt, PermissionsExt};

    use super::*;

    const EXECUTABLE: &str = "Contents/MacOS/ur";

    fn bundle(path: &Path, bytes: &[u8]) -> io::Result<()> {
        fs::create_dir_all(path.join("Contents/MacOS"))?;
        let executable = path.join(EXECUTABLE);
        fs::write(&executable, bytes)?;
        fs::set_permissions(executable, fs::Permissions::from_mode(0o755))
    }

    #[test]
    fn first_install_moves_a_copy_into_place() -> io::Result<()> {
        let root = tempfile::tempdir()?;
        let source = root.path().join("built.app");
        let staging = root.path().join(".Ur.staged");
        let installed = root.path().join("Ur.app");
        bundle(&source, b"new")?;
        assert_eq!(app_bundle(Path::new("target/debug/ur")), None);
        assert_eq!(app_bundle(&source.join(EXECUTABLE)), None);
        fs::write(source.join("Contents/Info.plist"), b"plist")?;
        assert_eq!(app_bundle(&source.join(EXECUTABLE)), Some(source.as_path()));

        assert!(place_bundle(&source, &staging, &installed)?.is_none());
        assert!(!staging.try_exists()?);
        assert_eq!(fs::read(installed.join(EXECUTABLE))?, b"new");
        let copy = fs::metadata(installed.join(EXECUTABLE))?;
        assert_eq!(copy.mode() & 0o777, 0o755);
        assert_ne!(copy.ino(), fs::metadata(source.join(EXECUTABLE))?.ino());
        assert_eq!(fs::read(source.join(EXECUTABLE))?, b"new");
        Ok(())
    }

    #[test]
    fn replacing_keeps_the_previous_bundle_until_removed() -> io::Result<()> {
        let root = tempfile::tempdir()?;
        let source = root.path().join("built.app");
        let staging = root.path().join(".Ur.staged");
        let installed = root.path().join("Ur.app");
        bundle(&source, b"new")?;
        bundle(&staging, b"stale")?;
        bundle(&installed, b"old")?;
        let original = fs::metadata(installed.join(EXECUTABLE))?.ino();

        let replaced = place_bundle(&source, &staging, &installed)?.expect("previous bundle");
        assert_eq!(fs::read(installed.join(EXECUTABLE))?, b"new");
        let copy = fs::metadata(installed.join(EXECUTABLE))?.ino();
        assert_ne!(copy, original);
        assert_ne!(copy, fs::metadata(source.join(EXECUTABLE))?.ino());
        assert_eq!(fs::read(staging.join(EXECUTABLE))?, b"old");
        assert_eq!(fs::metadata(staging.join(EXECUTABLE))?.ino(), original);
        replaced.remove()?;
        assert!(!staging.try_exists()?);
        assert_eq!(fs::read(installed.join(EXECUTABLE))?, b"new");
        Ok(())
    }
}
