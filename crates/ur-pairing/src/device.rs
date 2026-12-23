use std::io::{self, Read, Write};
use std::net::{Shutdown, TcpStream};
use std::os::unix::net::UnixStream;
use std::sync::Mutex;
use std::thread;
use std::time::Duration;

use anyhow::{Context, Result, bail};
use base64::Engine;
use base64::prelude::BASE64_STANDARD;
use rustix::net::sockopt;
use rustls::{ServerConnection, Stream};
use serde::{Deserialize, Serialize};
use ur_protocol::{read_message, write_message};

use crate::Pairing;

/// How long a visitor has for each step of proving itself, and a device to take what it is sent.
const PATIENCE: Duration = Duration::from_secs(10);

/// The most bytes read of a visitor's proof, which takes under 100.
const PROOF_LIMIT: u64 = 1024;

/// The line each side sends to prove it holds the secret.
#[derive(Serialize, Deserialize)]
struct Proof {
    /// In base64.
    proof: String,
}

#[derive(Serialize)]
struct Refusal {
    error: &'static str,
}

/// A connection over TLS that has sent a proof no one has checked.
#[derive(Debug)]
pub struct Visitor {
    tls: ServerConnection,
    stream: TcpStream,
    proof: Vec<u8>,
}

impl Visitor {
    /// Completes the TLS handshake on `stream` with the certificate of `pairing` and reads the
    /// proof that follows.
    ///
    /// # Errors
    /// Returns an error if the other end fails the handshake, sends no proof or takes too long.
    pub fn greet(stream: TcpStream, pairing: &Pairing) -> Result<Self> {
        stream.set_read_timeout(Some(PATIENCE))?;
        stream.set_write_timeout(Some(PATIENCE))?;
        let mut tls = pairing.connection()?;
        let mut socket = &stream;
        let line = Stream::new(&mut tls, &mut socket).take(PROOF_LIMIT);
        let Some(Proof { proof }) = read_message(line).context("reading a proof")? else {
            bail!("no proof");
        };
        let proof = BASE64_STANDARD.decode(proof).context("reading a proof")?;
        Ok(Self { tls, stream, proof })
    }

    /// Makes this a device if its proof shows it is paired by `pairing`, and otherwise tells it
    /// that it is not.
    ///
    /// # Errors
    /// Returns an error if it is not paired or is gone.
    pub fn admit(self, pairing: &Pairing) -> Result<Device> {
        let Self {
            mut tls,
            stream,
            proof,
        } = self;
        let Some(own) = pairing.answer(&tls, &proof)? else {
            let error = "not paired";
            write_message(Stream::new(&mut tls, &mut &stream), &Refusal { error })?;
            bail!(error);
        };
        let proof = BASE64_STANDARD.encode(own);
        write_message(Stream::new(&mut tls, &mut &stream), &Proof { proof })?;
        // From here on a silent device is idle, and keepalive notices one that is gone.
        stream.set_read_timeout(None)?;
        sockopt::set_socket_keepalive(&stream, true)?;
        sockopt::set_tcp_keepidle(&stream, Duration::from_secs(15))?;
        sockopt::set_tcp_keepintvl(&stream, Duration::from_secs(5))?;
        sockopt::set_tcp_keepcnt(&stream, 3)?;
        Ok(Device { tls, stream })
    }
}

/// A connection to a paired device.
#[derive(Debug)]
pub struct Device {
    tls: ServerConnection,
    stream: TcpStream,
}

impl Device {
    /// Another handle on the connection, whose shutdown ends [`Device::relay`].
    ///
    /// # Errors
    /// Returns an error if the process has no file descriptor left.
    pub fn handle(&self) -> io::Result<TcpStream> {
        self.stream.try_clone()
    }

    /// Carries bytes between the device and `local` until either hangs up, then hangs up both.
    pub fn relay(self, local: &UnixStream) {
        let Self { tls, stream } = self;
        let tls = Mutex::new(tls);
        // An error is an end like any other: the connection is over.
        let hang_up = |_ended: io::Result<()>| {
            let _ = stream.shutdown(Shutdown::Both);
            let _ = local.shutdown(Shutdown::Both);
        };
        thread::scope(|scope| {
            scope.spawn(|| hang_up(send(&tls, &stream, local)));
            hang_up(receive(&tls, &stream, local));
        });
    }
}

/// Writes all that `tls` has for the other end. The lock its caller holds keeps records in order.
fn flush(tls: &mut ServerConnection, mut stream: &TcpStream) -> io::Result<()> {
    while tls.wants_write() {
        tls.write_tls(&mut stream)?;
    }
    Ok(())
}

fn send(
    tls: &Mutex<ServerConnection>,
    stream: &TcpStream,
    mut local: &UnixStream,
) -> io::Result<()> {
    let mut bytes = [0; 16 * 1024];
    loop {
        let read = local.read(&mut bytes)?;
        let mut tls = tls.lock().unwrap();
        if read == 0 {
            tls.send_close_notify();
            return flush(&mut tls, stream);
        }
        tls.writer().write_all(&bytes[..read])?;
        flush(&mut tls, stream)?;
    }
}

fn receive(
    tls: &Mutex<ServerConnection>,
    mut stream: &TcpStream,
    mut local: &UnixStream,
) -> io::Result<()> {
    let mut bytes = [0; 16 * 1024];
    let mut records: &[u8] = &[];
    loop {
        // Read what is there already first: it can come with the proof.
        let (plain, closed) = {
            let mut tls = tls.lock().unwrap();
            if !records.is_empty() {
                tls.read_tls(&mut records)?;
            }
            let state = tls.process_new_packets().map_err(io::Error::other)?;
            let mut plain = vec![0; state.plaintext_bytes_to_read()];
            tls.reader().read_exact(&mut plain)?;
            flush(&mut tls, stream)?;
            (plain, state.peer_has_closed())
        };
        local.write_all(&plain)?;
        if closed {
            return Ok(());
        }
        if records.is_empty() {
            let read = stream.read(&mut bytes)?;
            if read == 0 {
                return Ok(());
            }
            records = &bytes[..read];
        }
    }
}
