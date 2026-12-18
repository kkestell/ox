//! Bundle placement, registration from the installed copy, and removal on macOS.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::thread;
use std::time::{Duration, Instant};

use anyhow::{Context, Result, bail, ensure};
use rustix::fs::{CWD, RenameFlags, renameat_with};
use ur_protocol::{
    Connection, HANDOFF, INSTALLER, Paths, Request, RequestBody, Response, ResponseBody,
};

use crate::{BUILD_ID, client, service};

/// How long to wait for this build's `urd` to answer a handshake.
const HANDSHAKE_WAIT: Duration = Duration::from_secs(10);

/// A bundle left at the staging path until its replacement has started.
#[derive(Debug)]
struct ReplacedBundle {
    path: PathBuf,
    _handoff: Option<Connection>,
}

impl ReplacedBundle {
    fn remove(self) -> io::Result<()> {
        fs::remove_dir_all(self.path)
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
    let replaced = place_bundle(
        &source,
        &applications.join(".Ur.staged"),
        &installed,
        &Paths::from_env()?,
    )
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
    paths: &Paths,
) -> Result<Option<ReplacedBundle>> {
    let database = paths.database();
    let checking = || format!("checking {}", database.display());
    if database.try_exists().with_context(checking)? {
        let output = Command::new(source.join("Contents/MacOS/urd"))
            .arg("--check-database")
            .arg(&database)
            .output()
            .with_context(checking)?;
        if !output.status.success() {
            let message = String::from_utf8_lossy(&output.stderr);
            if message.trim().is_empty() {
                bail!("{}: {}", checking(), output.status);
            }
            bail!("{}: {}", checking(), message.trim());
        }
    }

    if staging.try_exists()? {
        fs::remove_dir_all(staging)?;
    }
    copy_tree(source, staging)?;
    if installed.try_exists()? {
        let mut offline = None;
        let handoff = match Connection::connect_with_timeout(
            paths.socket(),
            INSTALLER,
            BUILD_ID,
            HANDSHAKE_WAIT,
        ) {
            Ok(mut daemon) => {
                daemon.send(&Request {
                    id: 1,
                    body: RequestBody::Prepare { format: HANDOFF },
                })?;
                match daemon.receive()? {
                    Some(Response {
                        id: 1,
                        body: ResponseBody::Accepted,
                    }) => Some(daemon),
                    Some(Response {
                        body: ResponseBody::Error { message },
                        ..
                    }) => bail!(message),
                    _ => bail!("urd did not confirm preparation; try again"),
                }
            }
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::NotFound | io::ErrorKind::ConnectionRefused
                ) =>
            {
                if paths.lock().try_exists()? {
                    let lock = fs::File::open(paths.lock())?;
                    lock.try_lock_shared()
                        .context("urd is starting; try again")?;
                    offline = Some(lock);
                }
                None
            }
            Err(error) => return Err(error.into()),
        };
        renameat_with(CWD, staging, CWD, installed, RenameFlags::EXCHANGE)?;
        drop(offline);
        Ok(Some(ReplacedBundle {
            path: staging.to_owned(),
            _handoff: handoff,
        }))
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
    fn first_install_moves_a_copy_into_place() -> Result<()> {
        let root = tempfile::tempdir()?;
        let source = root.path().join("built.app");
        let staging = root.path().join(".Ur.staged");
        let installed = root.path().join("Ur.app");
        bundle(&source, b"new")?;
        assert_eq!(app_bundle(Path::new("target/debug/ur")), None);
        assert_eq!(app_bundle(&source.join(EXECUTABLE)), None);
        fs::write(source.join("Contents/Info.plist"), b"plist")?;
        assert_eq!(app_bundle(&source.join(EXECUTABLE)), Some(source.as_path()));

        let paths = Paths::new(root.path().join("state"), root.path().join("data"));
        assert!(place_bundle(&source, &staging, &installed, &paths)?.is_none());
        assert!(!paths.database().try_exists()?);
        assert!(!staging.try_exists()?);
        assert_eq!(fs::read(installed.join(EXECUTABLE))?, b"new");
        let copy = fs::metadata(installed.join(EXECUTABLE))?;
        assert_eq!(copy.mode() & 0o777, 0o755);
        assert_ne!(copy.ino(), fs::metadata(source.join(EXECUTABLE))?.ino());
        assert_eq!(fs::read(source.join(EXECUTABLE))?, b"new");
        Ok(())
    }

    #[test]
    fn incompatible_database_blocks_first_install_and_upgrade() -> Result<()> {
        let root = tempfile::tempdir()?;
        let paths = Paths::new(root.path().join("state"), root.path().join("data"));
        let source = root.path().join("built.app");
        let staging = root.path().join(".Ur.staged");
        let installed = root.path().join("Ur.app");
        bundle(&source, b"new")?;
        fs::copy(
            crate::bin_dir().join("urd"),
            source.join("Contents/MacOS/urd"),
        )?;

        fs::create_dir(paths.data())?;
        let database = paths.database();
        let status = Command::new("/usr/bin/sqlite3")
            .env_clear()
            .env("HOME", root.path())
            .args(["-init", "/dev/null"])
            .arg(&database)
            .arg("CREATE TABLE holders(id TEXT); PRAGMA user_version=1;")
            .status()?;
        assert!(status.success());
        let original = fs::read(&database)?;
        let refused = || -> Result<()> {
            let error = place_bundle(&source, &staging, &installed, &paths).unwrap_err();
            let message = error.to_string();
            assert!(
                message.contains(&database.display().to_string()),
                "{message}"
            );
            assert!(message.contains("unsupported ur.db version 1"), "{message}");
            assert_eq!(fs::read(&database)?, original);
            Ok(())
        };
        refused()?;
        assert!(!installed.try_exists()?);
        bundle(&installed, b"old")?;
        refused()?;
        assert_eq!(fs::read(installed.join(EXECUTABLE))?, b"old");
        Ok(())
    }

    #[test]
    fn swap_requires_acceptance_and_keeps_the_connection_open() -> Result<()> {
        use std::io::{BufReader, Read};
        use std::os::unix::net::UnixListener;
        use ur_protocol::{Hello, HelloReply, PROTOCOL, Welcome, read_message, write_message};

        let root = tempfile::tempdir_in("/tmp")?;
        let paths = Paths::new(root.path().join("state"), root.path().join("data"));
        let source = root.path().join("built.app");
        let staging = root.path().join(".Ur.staged");
        let installed = root.path().join("Ur.app");
        bundle(&source, b"new")?;
        bundle(&installed, b"old")?;
        fs::create_dir(paths.state())?;
        let listener = UnixListener::bind(paths.socket())?;
        let daemon = thread::spawn(move || {
            let reply = |body| {
                let (socket, _) = listener.accept().unwrap();
                let mut reader = BufReader::new(&socket);
                let hello = read_message::<Hello>(&mut reader).unwrap().unwrap();
                assert_eq!(hello.name, "ur-install");
                write_message(
                    &socket,
                    &HelloReply::Welcome(Welcome {
                        protocol: PROTOCOL + 1,
                        pid: 1,
                        build: "old".into(),
                    }),
                )
                .unwrap();
                let request = read_message::<Request>(&mut reader).unwrap().unwrap();
                assert_eq!(request.body, RequestBody::Prepare { format: HANDOFF });
                write_message(
                    &socket,
                    &Response {
                        id: request.id,
                        body,
                    },
                )
                .unwrap();
                socket
            };
            reply(ResponseBody::Error {
                message: "session starting; try again".into(),
            });
            reply(ResponseBody::Accepted)
        });
        let refusal = place_bundle(&source, &staging, &installed, &paths).unwrap_err();
        assert_eq!(refusal.to_string(), "session starting; try again");
        assert_eq!(fs::read(installed.join(EXECUTABLE))?, b"old");
        let replaced = place_bundle(&source, &staging, &installed, &paths)?.unwrap();
        assert_eq!(fs::read(installed.join(EXECUTABLE))?, b"new");
        let mut socket = daemon.join().unwrap();
        socket.set_nonblocking(true)?;
        assert_eq!(
            socket.read(&mut [0]).unwrap_err().kind(),
            io::ErrorKind::WouldBlock
        );
        socket.set_nonblocking(false)?;
        socket.set_read_timeout(Some(Duration::from_secs(60)))?;
        replaced.remove()?;
        assert_eq!(
            socket
                .read(&mut [0])
                .expect("test hung or failed waiting for handoff EOF"),
            0
        );
        Ok(())
    }

    #[test]
    fn replacing_keeps_the_previous_bundle_until_removed() -> Result<()> {
        let root = tempfile::tempdir()?;
        let source = root.path().join("built.app");
        let staging = root.path().join(".Ur.staged");
        let installed = root.path().join("Ur.app");
        bundle(&source, b"new")?;
        bundle(&staging, b"stale")?;
        bundle(&installed, b"old")?;
        let original = fs::metadata(installed.join(EXECUTABLE))?.ino();

        let paths = Paths::new(root.path().join("state"), root.path().join("data"));
        let replaced =
            place_bundle(&source, &staging, &installed, &paths)?.expect("previous bundle");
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
