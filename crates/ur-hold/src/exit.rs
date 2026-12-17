//! The terminal record, published only after draining the child's output.

use std::fmt;
use std::fs;
use std::io;
use std::path::Path;
use std::str::FromStr;

use crate::layout::{EXIT, invalid};

/// How the held child ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChildExit {
    /// The child exited with this status.
    Code(i32),
    /// This signal ended the child.
    Signal(i32),
}

/// What a holder records when its child has exited and its output has ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ExitRecord {
    /// How the child ended.
    pub exit: ChildExit,
    /// Number of bytes recorded from the child's standard output.
    pub end: u64,
    /// The holder stopped the child because it could not forward input.
    pub input_failed: bool,
}

impl ExitRecord {
    pub(crate) fn publish(self, dir: &Path) -> io::Result<()> {
        let tmp = dir.join("exit.tmp");
        fs::write(&tmp, self.to_string())?;
        fs::rename(tmp, dir.join(EXIT))
    }
}

impl fmt::Display for ExitRecord {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self.exit {
            ChildExit::Code(code) => writeln!(f, "code {code}")?,
            ChildExit::Signal(signal) => writeln!(f, "signal {signal}")?,
        }
        writeln!(f, "end {}", self.end)?;
        if self.input_failed {
            writeln!(f, "input failed")?;
        }
        Ok(())
    }
}

impl FromStr for ExitRecord {
    type Err = io::Error;

    fn from_str(text: &str) -> io::Result<Self> {
        let (status, end) = text
            .strip_suffix('\n')
            .and_then(|s| s.split_once("\nend "))
            .ok_or_else(invalid)?;
        let (kind, number) = status.split_once(' ').ok_or_else(invalid)?;
        let number = number
            .parse()
            .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
        let exit = match kind {
            "code" if (0..=255).contains(&number) => ChildExit::Code(number),
            "signal" if number > 0 => ChildExit::Signal(number),
            _ => return Err(invalid()),
        };
        let failure = end.strip_suffix("\ninput failed");
        let record = Self {
            exit,
            input_failed: failure.is_some(),
            end: failure
                .unwrap_or(end)
                .parse()
                .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?,
        };
        if record.to_string() != text {
            return Err(invalid());
        }
        Ok(record)
    }
}
