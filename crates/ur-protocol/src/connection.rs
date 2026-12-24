use std::io::{self, BufReader};
use std::os::unix::net::UnixStream;
use std::path::Path;

use crate::{Hello, Request, Response, Welcome, read_message, write_message};

/// A blocking connection to `urd` that has completed the handshake.
#[derive(Debug)]
pub struct Connection {
    reader: BufReader<UnixStream>,
    urd: Welcome,
}

impl Connection {
    /// Connects and sends a hello with this process's PID.
    ///
    /// # Errors
    /// Returns socket or framing errors, or [`io::ErrorKind::UnexpectedEof`] for no reply.
    pub fn connect(socket: impl AsRef<Path>, name: &str, build: &str) -> io::Result<Self> {
        let stream = UnixStream::connect(socket)?;
        let hello = Hello {
            name: name.to_owned(),
            build: build.to_owned(),
            pid: std::process::id(),
        };
        write_message(&stream, &hello)?;
        let mut reader = BufReader::new(stream);
        match read_message(&mut reader)? {
            Some(urd) => Ok(Self { reader, urd }),
            None => Err(io::Error::new(
                io::ErrorKind::UnexpectedEof,
                "urd closed before replying",
            )),
        }
    }

    /// What `urd` reported in the handshake.
    #[must_use]
    pub fn urd(&self) -> &Welcome {
        &self.urd
    }

    /// Sends one request without waiting for its response.
    ///
    /// # Errors
    /// Returns errors from [`write_message`].
    pub fn send(&mut self, request: &Request) -> io::Result<()> {
        write_message(self.reader.get_ref(), request)
    }

    /// Reads the next response, or `None` once `urd` closes the connection.
    ///
    /// # Errors
    /// Returns errors from [`read_message`].
    pub fn receive(&mut self) -> io::Result<Option<Response>> {
        read_message(&mut self.reader)
    }
}

#[cfg(test)]
mod tests {
    use std::os::unix::net::UnixListener;
    use std::thread;

    use super::*;

    #[test]
    fn connect_fails_if_urd_closes_without_a_reply() {
        let dir = tempfile::Builder::new()
            .prefix("ur-")
            .tempdir_in("/tmp")
            .unwrap();
        let socket = dir.path().join("urd.sock");
        let listener = UnixListener::bind(&socket).unwrap();
        thread::scope(|scope| {
            scope.spawn(|| {
                let (stream, _) = listener.accept().unwrap();
                read_message::<Hello>(BufReader::new(&stream))
                    .unwrap()
                    .unwrap();
            });
            let error = Connection::connect(socket, "test", "dev").unwrap_err();
            assert_eq!(error.kind(), io::ErrorKind::UnexpectedEof);
        });
    }
}
