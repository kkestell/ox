use std::io::{self, BufReader};
use std::os::unix::net::UnixStream;
use std::path::Path;

use crate::{Request, Response, read_message, write_message};

/// A blocking connection to `oxd`.
#[derive(Debug)]
pub struct Connection(BufReader<UnixStream>);

impl Connection {
    /// Connects to the `oxd` that serves `socket`.
    ///
    /// # Errors
    /// Returns an error if none does.
    pub fn connect(socket: impl AsRef<Path>) -> io::Result<Self> {
        Ok(Self(BufReader::new(UnixStream::connect(socket)?)))
    }

    /// Sends one request without waiting for its response.
    ///
    /// # Errors
    /// Returns errors from [`write_message`].
    pub fn send(&mut self, request: &Request) -> io::Result<()> {
        write_message(self.0.get_ref(), request)
    }

    /// Reads the next response, or `None` once `oxd` closes the connection.
    ///
    /// # Errors
    /// Returns errors from [`read_message`].
    pub fn receive(&mut self) -> io::Result<Option<Response>> {
        read_message(&mut self.0)
    }
}
