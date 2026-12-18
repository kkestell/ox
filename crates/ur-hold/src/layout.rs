//! Holder directory names and version 3 metadata.

use std::ffi::OsString;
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
        let mut bytes = [0; 5];
        fs::File::open("/dev/urandom")?.read_exact(&mut bytes)?;
        Ok(id_from_bytes(bytes))
    }

    pub(crate) fn pending(&self) -> String {
        format!(".start-{self}")
    }
}

fn id_from_bytes(bytes: [u8; 5]) -> Id {
    let mut padded = [0; 8];
    padded[..5].copy_from_slice(&bytes);
    let bits = u64::from_le_bytes(padded);
    Id((0..8)
        .map(|i| char::from(BASE32[((bits >> (5 * i)) & 31) as usize]))
        .collect())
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
    let names = fs::read_dir(dir)?
        .map(|entry| Ok(entry?.file_name()))
        .collect::<io::Result<Vec<_>>>()?;
    offsets(names)
}

fn offsets(names: impl IntoIterator<Item = OsString>) -> io::Result<Vec<u64>> {
    let mut offsets = Vec::new();
    for name in names {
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

pub(crate) fn line(mut text: String) -> io::Result<String> {
    if text.pop() != Some('\n') || text.is_empty() || text.contains('\n') {
        return Err(invalid());
    }
    Ok(text)
}

pub(crate) fn version(text: String) -> io::Result<()> {
    let version = line(text)?;
    if !version.bytes().all(|b| b.is_ascii_digit()) {
        return Err(invalid());
    }
    if version != FORMAT.trim_end() {
        return Err(io::Error::new(
            io::ErrorKind::Unsupported,
            format!("unsupported holder version {version}"),
        ));
    }
    Ok(())
}

pub(crate) fn pid(text: String) -> io::Result<u32> {
    let text = line(text)?;
    text.parse()
        .ok()
        .filter(|n: &u32| *n > 0 && n.to_string() == text)
        .ok_or_else(invalid)
}

pub(crate) fn diagnostic(bytes: &[u8]) -> io::Result<String> {
    if bytes.len() > STDERR_LIMIT {
        return Err(invalid());
    }
    Ok(String::from_utf8_lossy(bytes).into_owned())
}

pub(crate) fn optional<T>(result: io::Result<T>) -> io::Result<Option<T>> {
    match result {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        other => other.map(Some),
    }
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
        assert_eq!(id_from_bytes([0; 5]).as_str(), "aaaaaaaa");
        assert_eq!(id_from_bytes([255; 5]).as_str(), "77777777");
        assert_eq!(id_from_bytes([32, 0, 0, 0, 0]).as_str(), "abaaaaaa");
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

    #[test]
    fn only_canonical_segment_offsets() {
        assert_eq!(
            offsets(["out-14", "ctl", "out-0"].map(Into::into)).unwrap(),
            [0, 14]
        );
        for bad in ["out-01", "out-invalid", "out-18446744073709551616"] {
            assert_eq!(
                offsets([bad.into()]).unwrap_err().kind(),
                io::ErrorKind::InvalidData
            );
        }
    }

    #[test]
    fn metadata_requires_one_complete_line() {
        assert_eq!(line("dev\n".into()).unwrap(), "dev");
        for bad in ["", "\n", "dev", "dev\nextra\n"] {
            assert_eq!(
                line(bad.into()).unwrap_err().kind(),
                io::ErrorKind::InvalidData
            );
        }
        version("3\n".into()).unwrap();
        assert_eq!(
            version("999\n".into()).unwrap_err().kind(),
            io::ErrorKind::Unsupported
        );
        assert_eq!(
            version("v3\n".into()).unwrap_err().kind(),
            io::ErrorKind::InvalidData
        );
        assert_eq!(pid("42\n".into()).unwrap(), 42);
        for bad in ["0\n", "042\n", "-1\n", "4294967296\n"] {
            assert_eq!(
                pid(bad.into()).unwrap_err().kind(),
                io::ErrorKind::InvalidData
            );
        }
        assert_eq!(diagnostic(&[0; 4096]).unwrap().len(), 4096);
        assert_eq!(
            diagnostic(&[0; 4097]).unwrap_err().kind(),
            io::ErrorKind::InvalidData
        );
    }
}
