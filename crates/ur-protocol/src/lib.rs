//! The socket and one-line daemon handshake used by the install spike.

use std::io::{self, BufRead, BufReader, Read, Write};
use std::os::unix::net::UnixStream;
use std::path::PathBuf;
use std::time::Duration;

/// What `urd` reports about itself to a client that connects.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Handshake {
    /// Build identifier of the answering `urd`.
    pub build: String,
    /// Process ID of the answering `urd`.
    pub pid: u32,
}

/// Returns the state directory, `~/.local/state/ur`.
///
/// # Errors
/// Returns an error if the home directory cannot be determined.
pub fn state_dir() -> io::Result<PathBuf> {
    let home = std::env::home_dir().ok_or_else(|| io::Error::other("no home directory"))?;
    Ok(home.join(".local/state/ur"))
}

/// Returns the path of the client socket, `urd.sock` in the state directory.
///
/// # Errors
/// Returns an error if [`state_dir`] cannot be determined.
pub fn socket_path() -> io::Result<PathBuf> {
    Ok(state_dir()?.join("urd.sock"))
}

/// Writes `urd`'s side of the handshake to a connected client.
///
/// # Errors
/// Returns an error if writing to the socket fails.
pub fn answer(mut client: &UnixStream, build: &str) -> io::Result<()> {
    writeln!(client, "{build} {}", std::process::id())
}

/// Connects to `urd` and reads its handshake.
///
/// # Errors
/// Returns socket and path errors, or [`io::ErrorKind::InvalidData`] for a malformed reply.
pub fn handshake() -> io::Result<Handshake> {
    let stream = UnixStream::connect(socket_path()?)?;
    // A daemon that accepts but never answers must not stall the install loop.
    stream.set_read_timeout(Some(Duration::from_secs(1)))?;
    let mut line = String::new();
    // Even a full commit hash, timestamp and PID fit comfortably in one KiB.
    BufReader::new(stream.take(1024)).read_line(&mut line)?;
    parse(&line)
}

fn parse(line: &str) -> io::Result<Handshake> {
    let malformed = || io::Error::new(io::ErrorKind::InvalidData, "invalid urd handshake");
    let (build, pid) = line
        .strip_suffix('\n')
        .and_then(|line| line.split_once(' '))
        .ok_or_else(malformed)?;
    if build.is_empty()
        || build.contains(char::is_whitespace)
        || !pid.bytes().all(|b| b.is_ascii_digit())
    {
        return Err(malformed());
    }
    let pid = pid
        .parse()
        .ok()
        .filter(|&pid| pid != 0)
        .ok_or_else(malformed)?;
    Ok(Handshake {
        build: build.to_owned(),
        pid,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_malformed_handshakes() {
        for line in ["", "dev 1", " 1\n", "dev 0\n", "dev x\n", "dev 1 2\n"] {
            assert_eq!(
                parse(line).unwrap_err().kind(),
                io::ErrorKind::InvalidData,
                "{line:?}"
            );
        }
    }
}
