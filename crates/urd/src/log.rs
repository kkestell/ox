use std::fs::{File, OpenOptions};
use std::io::{self, Write};
use std::path::Path;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::BUILD_ID;

/// Shared append-only handle to the daemon log.
#[derive(Clone)]
pub struct Log(Arc<File>);

impl Log {
    pub fn open(path: &Path) -> io::Result<Self> {
        let file = OpenOptions::new().create(true).append(true).open(path)?;
        Ok(Self(Arc::new(file)))
    }

    pub fn line(&self, message: &str) {
        let millis = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |elapsed| elapsed.as_millis());
        let line = format!(
            "{millis} urd {BUILD_ID} {}: {message}\n",
            std::process::id()
        );
        if self.0.as_ref().write_all(line.as_bytes()).is_err() {
            eprint!("{line}");
        }
    }
}
