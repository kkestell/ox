use std::collections::BTreeMap;
use std::io;
use std::net::{Ipv6Addr, Shutdown, TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use anyhow::{Context, Result};
use ur_pairing::{Device, Pairing, Visitor};

/// The port that paired devices connect to, and the pairing that admits them.
pub struct Remote {
    listener: TcpListener,
    port: u16,
    path: PathBuf,
    state: Mutex<State>,
}

/// Together, so that no device outlives the pairing it was admitted by.
struct State {
    pairing: Arc<Pairing>,
    next: u64,
    admitted: BTreeMap<u64, TcpStream>,
}

impl Remote {
    /// Listens on `port` of every interface, for devices paired by the pairing at `path`.
    pub fn open(port: u16, path: PathBuf) -> Result<Self> {
        let pairing = Arc::new(Pairing::open(&path)?);
        let listener = TcpListener::bind((Ipv6Addr::UNSPECIFIED, port))
            .with_context(|| format!("listening on port {port}"))?;
        let port = listener.local_addr()?.port();
        let state = Mutex::new(State {
            pairing,
            next: 0,
            admitted: BTreeMap::new(),
        });
        Ok(Self {
            listener,
            port,
            path,
            state,
        })
    }

    /// The code a device reads to pair.
    pub fn code(&self) -> Result<String> {
        self.state.lock().unwrap().pairing.code(self.port)
    }

    /// Hangs up every device and replaces the pairing, so that none can return. Returns the new
    /// code.
    pub fn unpair(&self) -> Result<String> {
        let mut state = self.state.lock().unwrap();
        state.pairing = Arc::new(Pairing::replace(&self.path)?);
        for stream in state.admitted.values() {
            let _ = stream.shutdown(Shutdown::Both);
        }
        state.pairing.code(self.port)
    }

    /// Waits for the next connection, from anyone.
    pub fn accept(&self) -> io::Result<TcpStream> {
        loop {
            match self.listener.accept() {
                // It hung up first, which is its business.
                Err(error) if error.kind() == io::ErrorKind::ConnectionAborted => {}
                accepted => return accepted.map(|(stream, _)| stream),
            }
        }
    }

    /// Admits the device behind `stream`, until the returned admission drops, if it is paired.
    pub fn admit(&self, stream: TcpStream) -> Result<(Device, Admission<'_>)> {
        let pairing = Arc::clone(&self.state.lock().unwrap().pairing);
        let visitor = Visitor::greet(stream, &pairing)?;
        // The pairing can have been replaced since.
        let mut state = self.state.lock().unwrap();
        let device = visitor.admit(&state.pairing)?;
        let key = state.next;
        state.next += 1;
        state.admitted.insert(key, device.handle()?);
        Ok((device, Admission { remote: self, key }))
    }
}

/// Forgets a device's connection once it is over.
pub struct Admission<'a> {
    remote: &'a Remote,
    key: u64,
}

impl Drop for Admission<'_> {
    fn drop(&mut self) {
        let mut state = self.remote.state.lock().unwrap();
        state.admitted.remove(&self.key);
    }
}
