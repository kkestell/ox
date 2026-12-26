//! The accounts the user gave Ox, in a file only they can read.

use std::fs::{self, File, OpenOptions};
use std::io::{ErrorKind, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};

/// A sign-in with `ChatGPT`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChatGpt {
    pub access: String,
    pub refresh: String,
    /// When `access` expires, in seconds since the Unix epoch.
    pub expires: u64,
    /// The account that pays.
    pub account: String,
}

/// Every account, each missing until the user signs in.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Accounts {
    pub chatgpt: Option<ChatGpt>,
    /// The API key of an `OpenCode` Go subscription.
    pub opencode_go: Option<String>,
    /// The API key of an `OpenRouter` account.
    pub openrouter: Option<String>,
}

/// The file that keeps the accounts.
#[derive(Clone, Debug)]
pub struct Vault {
    file: PathBuf,
}

impl Vault {
    pub fn new(home: &Path) -> Self {
        Self {
            file: home.join("accounts.json"),
        }
    }

    pub fn read(&self) -> Result<Accounts> {
        match fs::read(&self.file) {
            Ok(text) => serde_json::from_slice(&text),
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Accounts::default()),
            Err(error) => return Err(error).context("reading the accounts"),
        }
        .context("reading the accounts")
    }

    /// Make `change`, with which no other process's change interleaves.
    pub fn update<T>(&self, change: impl FnOnce(&mut Accounts) -> Result<T>) -> Result<T> {
        let lock = File::create(self.file.with_extension("lock"))?;
        lock.lock()?;
        let mut accounts = self.read()?;
        let done = change(&mut accounts)?;
        let new = self.file.with_extension("new");
        let mut options = OpenOptions::new();
        let mut file = (options.write(true).create(true).truncate(true).mode(0o600)).open(&new)?;
        file.write_all(&serde_json::to_vec(&accounts)?)?;
        fs::rename(new, &self.file)?;
        Ok(done)
    }
}
