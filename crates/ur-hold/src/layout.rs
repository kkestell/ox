//! Holder directory names and version 3 metadata.

use std::fmt;
use std::fs;
use std::io::{self, Read};
use std::path::Path;
use std::str::FromStr;

pub(crate) const VERSION: &str = "version";
pub(crate) const FORMAT: &str = "3\n";
pub(crate) const BUILD: &str = "build";
pub(crate) const PID: &str = "pid";
pub(crate) const CHILD: &str = "child";
pub(crate) const LOCK: &str = "lock";
pub(crate) const INPUT: &str = "in";
pub(crate) const CONTROL: &str = "ctl";
pub(crate) const STDERR: &str = "stderr";
pub(crate) const STDERR_LIMIT: usize = 4096;
pub(crate) const EXIT: &str = "exit";
pub(crate) const STOP: &[u8] = b"stop\n";

const BASE32: &[u8; 32] = b"abcdefghijklmnopqrstuvwxyz234567";

/// Name of one holder: eight lowercase base32 characters (`a`–`z`, `2`–`7`).
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Id(String);

impl Id {
    /// Returns the directory name.
    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.0
    }

    pub(crate) fn random() -> io::Result<Self> {
        // Eight base32 digits carry exactly five random bytes.
        let mut bytes = [0; 8];
        fs::File::open("/dev/urandom")?.read_exact(&mut bytes[..5])?;
        let bits = u64::from_le_bytes(bytes);
        let name = (0..8)
            .map(|i| char::from(BASE32[((bits >> (5 * i)) & 31) as usize]))
            .collect();
        Ok(Self(name))
    }

    pub(crate) fn pending(&self) -> String {
        format!(".start-{self}")
    }
}

impl FromStr for Id {
    type Err = io::Error;

    fn from_str(text: &str) -> io::Result<Self> {
        if text.len() != 8 || !text.bytes().all(|byte| BASE32.contains(&byte)) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "invalid holder ID",
            ));
        }
        Ok(Self(text.to_owned()))
    }
}

impl fmt::Display for Id {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

pub(crate) fn segment(start: u64) -> String {
    format!("out-{start}")
}

pub(crate) fn segments(dir: &Path) -> io::Result<Vec<u64>> {
    let mut offsets = Vec::new();
    for entry in fs::read_dir(dir)? {
        let name = entry?.file_name();
        if let Some(text) = name.to_str().and_then(|s| s.strip_prefix("out-")) {
            let start: u64 = text
                .parse()
                .ok()
                .filter(|n: &u64| n.to_string() == text)
                .ok_or_else(invalid)?;
            offsets.push(start);
        }
    }
    offsets.sort_unstable();
    Ok(offsets)
}

pub(crate) fn line(dir: &Path, name: &str) -> io::Result<String> {
    let mut text = fs::read_to_string(dir.join(name))?;
    if text.pop() != Some('\n') || text.is_empty() || text.contains('\n') {
        return Err(invalid());
    }
    Ok(text)
}

pub(crate) fn pid(dir: &Path, name: &str) -> io::Result<u32> {
    let text = line(dir, name)?;
    text.parse()
        .ok()
        .filter(|n: &u32| *n > 0 && n.to_string() == text)
        .ok_or_else(invalid)
}

pub(crate) fn write_metadata(dir: &Path) -> io::Result<()> {
    fs::write(dir.join(VERSION), FORMAT)?;
    fs::write(dir.join(BUILD), format!("{}\n", env!("UR_BUILD_ID")))?;
    fs::write(dir.join(PID), format!("{}\n", std::process::id()))
}

pub(crate) fn write_child(dir: &Path, pid: u32) -> io::Result<()> {
    fs::write(dir.join(CHILD), format!("{pid}\n"))
}

pub(crate) fn invalid() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "malformed holder data")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn id_accepts_only_eight_base32_characters() {
        assert_eq!("fixture2".parse::<Id>().unwrap().as_str(), "fixture2");
        for bad in [
            ".start-ab",
            "../aaaaa",
            "ABCDEFGH",
            "abcdefg1",
            "abcdefg",
            "abcdefghi",
        ] {
            bad.parse::<Id>().unwrap_err();
        }
    }
}
