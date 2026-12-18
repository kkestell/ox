use std::env;
use std::ffi::OsString;
use std::io;
use std::path::{Path, PathBuf};

/// The state and data directories and the paths in them.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Paths {
    state: PathBuf,
    data: PathBuf,
}

impl Paths {
    /// Uses the given roots without consulting the environment.
    pub fn new(state: impl Into<PathBuf>, data: impl Into<PathBuf>) -> Self {
        Self {
            state: state.into(),
            data: data.into(),
        }
    }

    /// Reads `UR_STATE_DIR` and `UR_DATA_DIR`, treating empty values as unset.
    ///
    /// Defaults to `~/.local/state/ur` and `~/.local/share/ur`, respectively.
    ///
    /// # Errors
    /// Returns an error if a default is needed but there is no home directory.
    pub fn from_env() -> io::Result<Self> {
        resolve(
            env::var_os("UR_STATE_DIR"),
            env::var_os("UR_DATA_DIR"),
            env::home_dir().as_deref(),
        )
    }

    /// State directory for daemon and holder files.
    #[must_use]
    pub fn state(&self) -> &Path {
        &self.state
    }

    /// Data directory for persistent storage.
    #[must_use]
    pub fn data(&self) -> &Path {
        &self.data
    }

    /// Client socket in the state directory.
    #[must_use]
    pub fn socket(&self) -> PathBuf {
        self.state.join("urd.sock")
    }

    /// Exclusive daemon lock in the state directory.
    #[must_use]
    pub fn lock(&self) -> PathBuf {
        self.state.join("urd.lock")
    }

    /// Parent directory of the holders' directories.
    #[must_use]
    pub fn holders(&self) -> PathBuf {
        self.state.join("holders")
    }

    /// Daemon log in the state directory.
    #[must_use]
    pub fn log(&self) -> PathBuf {
        self.state.join("urd.log")
    }

    /// Reserved database path in the data directory; the file need not exist.
    #[must_use]
    pub fn database(&self) -> PathBuf {
        self.data.join("ur.db")
    }

    /// Pi session files, one per session, in the data directory.
    #[must_use]
    pub fn pi_sessions(&self) -> PathBuf {
        self.data.join("pi")
    }
}

fn resolve(
    state: Option<OsString>,
    data: Option<OsString>,
    home: Option<&Path>,
) -> io::Result<Paths> {
    let root = |value: Option<OsString>, default: &str| match value.filter(|v| !v.is_empty()) {
        Some(path) => Ok(PathBuf::from(path)),
        None => home
            .map(|p| p.join(default))
            .ok_or_else(|| io::Error::other("no home directory")),
    };
    Ok(Paths::new(
        root(state, ".local/state/ur")?,
        root(data, ".local/share/ur")?,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_derive_from_the_two_roots() {
        let paths = Paths::new("/s", "/d");
        assert_eq!(paths.socket(), Path::new("/s/urd.sock"));
        assert_eq!(paths.lock(), Path::new("/s/urd.lock"));
        assert_eq!(paths.holders(), Path::new("/s/holders"));
        assert_eq!(paths.log(), Path::new("/s/urd.log"));
        assert_eq!(paths.database(), Path::new("/d/ur.db"));
        assert_eq!(
            resolve(Some("/s".into()), Some("/d".into()), None).unwrap(),
            paths
        );
        let home = Some(Path::new("/home"));
        assert_eq!(
            resolve(None, None, home).unwrap(),
            Paths::new("/home/.local/state/ur", "/home/.local/share/ur")
        );
        assert_eq!(
            resolve(Some("".into()), Some("/d".into()), home).unwrap(),
            Paths::new("/home/.local/state/ur", "/d")
        );
        resolve(Some("/s".into()), None, None).unwrap_err();
    }
}
