use std::env;
use std::ffi::OsString;
use std::io;
use std::path::{Path, PathBuf};

/// The state, data and configuration directories and the paths in them.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Paths {
    state: PathBuf,
    data: PathBuf,
    config: PathBuf,
}

impl Paths {
    /// Uses the given roots without consulting the environment.
    pub fn new(
        state: impl Into<PathBuf>,
        data: impl Into<PathBuf>,
        config: impl Into<PathBuf>,
    ) -> Self {
        Self {
            state: state.into(),
            data: data.into(),
            config: config.into(),
        }
    }

    /// Reads `OX_STATE_DIR` and `OX_DATA_DIR`, treating empty values as unset.
    ///
    /// Defaults to `~/.local/state/ox` and `~/.local/share/ox`, respectively. The configuration
    /// directory is `~/.config/ox`.
    ///
    /// # Errors
    /// Returns an error if there is no home directory.
    pub fn from_env() -> io::Result<Self> {
        Ok(resolve(
            env::var_os("OX_STATE_DIR"),
            env::var_os("OX_DATA_DIR"),
            &env::home_dir().ok_or_else(|| io::Error::other("no home directory"))?,
        ))
    }

    /// State directory for daemon files.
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
        self.state.join("oxd.sock")
    }

    /// Exclusive daemon lock in the state directory.
    #[must_use]
    pub fn lock(&self) -> PathBuf {
        self.state.join("oxd.lock")
    }

    /// Daemon log in the state directory.
    #[must_use]
    pub fn log(&self) -> PathBuf {
        self.state.join("oxd.log")
    }

    /// Output of shell commands, in the state directory.
    #[must_use]
    pub fn shell(&self) -> PathBuf {
        self.state.join("shell")
    }

    /// Reserved database path in the data directory; the file need not exist.
    #[must_use]
    pub fn database(&self) -> PathBuf {
        self.data.join("ox.db")
    }

    /// The pairing that admits devices, in the data directory; the file need not exist.
    #[must_use]
    pub fn pairing(&self) -> PathBuf {
        self.data.join("pairing.json")
    }

    /// The skills the user installed for every project, in the configuration directory, which
    /// need not exist.
    #[must_use]
    pub fn skills(&self) -> PathBuf {
        self.config.join("skills")
    }
}

fn resolve(state: Option<OsString>, data: Option<OsString>, home: &Path) -> Paths {
    let root = |value: Option<OsString>, default| {
        let path = value.filter(|v| !v.is_empty()).map(PathBuf::from);
        path.unwrap_or_else(|| home.join(default))
    };
    Paths::new(
        root(state, ".local/state/ox"),
        root(data, ".local/share/ox"),
        home.join(".config/ox"),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_derive_from_the_roots() {
        let paths = Paths::new("/s", "/d", "/c");
        assert_eq!(paths.socket(), Path::new("/s/oxd.sock"));
        assert_eq!(paths.lock(), Path::new("/s/oxd.lock"));
        assert_eq!(paths.log(), Path::new("/s/oxd.log"));
        assert_eq!(paths.database(), Path::new("/d/ox.db"));
        assert_eq!(paths.skills(), Path::new("/c/skills"));
        let home = Path::new("/home");
        let config = "/home/.config/ox";
        assert_eq!(
            resolve(None, None, home),
            Paths::new("/home/.local/state/ox", "/home/.local/share/ox", config)
        );
        assert_eq!(
            resolve(Some("".into()), Some("/d".into()), home),
            Paths::new("/home/.local/state/ox", "/d", config)
        );
    }
}
