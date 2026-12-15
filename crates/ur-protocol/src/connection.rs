use std::io::{self, BufReader};
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::time::Duration;

use crate::{Hello, HelloReply, PROTOCOL, Request, Response, Welcome, read_message, write_message};

/// Default read timeout for the reply to a hello.
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(1);

/// A blocking connection to `urd` that has completed the handshake.
#[derive(Debug)]
pub struct Connection {
    reader: BufReader<UnixStream>,
    urd: Welcome,
}

impl Connection {
    /// Connects and sends a hello with this build's [`PROTOCOL`] and this process's PID.
    ///
    /// The handshake has a one-second read timeout. Subsequent reads wait indefinitely.
    ///
    /// # Errors
    /// Returns socket or framing errors, [`io::ErrorKind::UnexpectedEof`] for no reply,
    /// or [`io::ErrorKind::Unsupported`] with the daemon's reason for refusing the hello.
    pub fn connect(socket: impl AsRef<Path>, name: &str, build: &str) -> io::Result<Self> {
        Self::connect_with_timeout(socket, name, build, HANDSHAKE_TIMEOUT)
    }

    /// Like [`Self::connect`], with a specified handshake read timeout instead of one second.
    /// Subsequent reads wait indefinitely.
    ///
    /// # Errors
    /// Returns [`io::ErrorKind::InvalidInput`] for a zero timeout, or the errors of [`Self::connect`].
    pub fn connect_with_timeout(
        socket: impl AsRef<Path>,
        name: &str,
        build: &str,
        handshake: Duration,
    ) -> io::Result<Self> {
        let stream = UnixStream::connect(socket)?;
        stream.set_read_timeout(Some(handshake))?;
        let hello = Hello {
            protocol: PROTOCOL,
            name: name.to_owned(),
            build: build.to_owned(),
            pid: std::process::id(),
        };
        write_message(&stream, &hello)?;
        let mut reader = BufReader::new(stream);
        match read_message(&mut reader)? {
            Some(HelloReply::Welcome(urd)) => {
                reader.get_ref().set_read_timeout(None)?;
                Ok(Self { reader, urd })
            }
            Some(HelloReply::Error { message }) => {
                Err(io::Error::new(io::ErrorKind::Unsupported, message))
            }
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

    /// Splits into independent halves for [`read_message`] and [`write_message`].
    /// The reader retains any bytes buffered during the handshake.
    ///
    /// # Errors
    /// Returns an error if duplicating the socket descriptor fails.
    pub fn into_split(self) -> io::Result<(BufReader<UnixStream>, UnixStream)> {
        let writer = self.reader.get_ref().try_clone()?;
        Ok((self.reader, writer))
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
    use std::io::{BufRead, Write};
    use std::net::Shutdown;

    use crate::{RequestBody, ResponseBody};
    use std::os::unix::net::UnixListener;
    use std::thread;
    use std::time::Instant;

    use super::*;

    const HANG: Duration = Duration::from_secs(60);
    const TIMER: Duration = Duration::from_millis(200);

    #[test]
    fn split_preserves_buffered_responses_and_allows_writes() {
        let (stream, peer) = UnixStream::pair().unwrap();
        for socket in [&stream, &peer] {
            socket.set_read_timeout(Some(HANG)).unwrap();
        }
        let mut connection = Connection {
            reader: BufReader::new(stream),
            urd: Welcome {
                protocol: PROTOCOL,
                pid: 1,
                build: "dev".into(),
            },
        };
        let first = Response {
            id: 1,
            body: ResponseBody::Holders { holders: vec![] },
        };
        write_message(&peer, &first).unwrap();
        assert_ne!(connection.reader.fill_buf().unwrap(), b"");
        let (mut reader, writer) = connection.into_split().unwrap();
        assert_eq!(
            read_message(&mut reader).expect("test hung reading buffered response"),
            Some(first)
        );
        let second = Response {
            id: 2,
            body: ResponseBody::Clients { clients: vec![] },
        };
        thread::scope(|scope| {
            let reading =
                scope.spawn(|| read_message(&mut reader).expect("test hung reading next response"));
            let request = Request {
                id: 2,
                body: RequestBody::ListClients,
            };
            write_message(&writer, &request).unwrap();
            assert_eq!(
                read_message(BufReader::new(&peer)).expect("test hung reading request"),
                Some(request)
            );
            write_message(&peer, &second).unwrap();
            assert_eq!(reading.join().unwrap(), Some(second));
        });
        peer.shutdown(Shutdown::Both).unwrap();
        assert_eq!(
            read_message::<Response>(reader).expect("test hung awaiting EOF"),
            None
        );
    }

    fn refused(reply: &[u8]) -> io::Error {
        let dir = tempfile::Builder::new()
            .prefix("ur-")
            .tempdir_in("/tmp")
            .unwrap();
        let socket = dir.path().join("urd.sock");
        let listener = UnixListener::bind(&socket).unwrap();
        thread::scope(|scope| {
            scope.spawn(|| {
                let (mut stream, _) = listener.accept().unwrap();
                read_message::<Hello>(BufReader::new(&stream))
                    .unwrap()
                    .unwrap();
                stream.write_all(reply).unwrap();
            });
            Connection::connect_with_timeout(socket, "test", "dev", HANG).unwrap_err()
        })
    }

    #[test]
    fn connect_reports_a_refusal_as_unsupported() {
        let error = refused(b"{\"type\":\"error\",\"message\":\"no\"}\n");
        assert_eq!(error.kind(), io::ErrorKind::Unsupported);
        assert_eq!(error.to_string(), "no");
        assert_eq!(refused(b"").kind(), io::ErrorKind::UnexpectedEof);
    }

    #[test]
    fn connect_gives_up_on_a_silent_urd() {
        let dir = tempfile::Builder::new()
            .prefix("ur-")
            .tempdir_in("/tmp")
            .unwrap();
        let socket = dir.path().join("urd.sock");
        let listener = UnixListener::bind(&socket).unwrap();
        thread::scope(|scope| {
            let (done, wait) = std::sync::mpsc::channel::<()>();
            scope.spawn(move || {
                let (_stream, _) = listener.accept().unwrap();
                let _ = wait.recv_timeout(HANG);
            });
            let start = Instant::now();
            let result = Connection::connect_with_timeout(socket, "test", "dev", TIMER);
            let elapsed = start.elapsed();
            drop(done);
            let error = result.unwrap_err();
            assert!(
                matches!(
                    error.kind(),
                    io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut
                ),
                "test hung or unexpected handshake error: {error}"
            );
            assert!(elapsed >= TIMER, "handshake timed out after {elapsed:?}");
        });
    }
}
