use std::collections::BTreeMap;
use std::fs;
use std::io::{self, BufReader};
use std::os::unix::net::{UnixListener, UnixStream};
use std::sync::{Arc, Mutex};
use std::thread;

use anyhow::{Context, Result};
use ur_protocol::{
    ClientInfo, Hello, HelloReply, PROTOCOL, Paths, Request, RequestBody, Response, ResponseBody,
    Welcome, read_message, write_message,
};

use crate::{BUILD_ID, log::Log};

/// Publish a listening socket in one rename, replacing even a dead daemon's socket.
pub fn bind(paths: &Paths) -> Result<UnixListener> {
    let pending = paths.state().join("urd.sock.new");
    if let Err(error) = fs::remove_file(&pending)
        && error.kind() != io::ErrorKind::NotFound
    {
        return Err(error).context("removing the temporary socket");
    }
    let listener = UnixListener::bind(&pending).context("binding the client socket")?;
    fs::rename(&pending, paths.socket()).context("publishing the client socket")?;
    Ok(listener)
}

pub fn serve(listener: &UnixListener, log: &Log) -> io::Error {
    let clients = Arc::new(Mutex::new(Clients::default()));
    loop {
        let stream = match listener.accept() {
            Ok((stream, _)) => stream,
            Err(error) => return error,
        };
        let clients = Arc::clone(&clients);
        let log = log.clone();
        if let Err(error) = thread::Builder::new().spawn(move || {
            if let Err(error) = handle(&stream, &clients) {
                log.line(&format!("dropping a client: {}", diagnostic(&error)));
            }
        }) {
            return error;
        }
    }
}

// Parse errors can quote a whole field, including embedded line breaks. Keep
// the diagnostic on one log line and leave room for the refusal's JSON wrapper.
fn diagnostic(error: &io::Error) -> String {
    error
        .to_string()
        .chars()
        .take(512)
        .flat_map(char::escape_debug)
        .collect()
}

#[derive(Default)]
struct Clients {
    next: u64,
    connected: BTreeMap<u64, ClientInfo>,
}

impl Clients {
    fn list(&self, id: u64) -> Response {
        Response {
            id,
            body: ResponseBody::Clients {
                clients: self.connected.values().cloned().collect(),
            },
        }
    }
}

/// Removes this connection on every exit, including a failed write of the welcome.
struct Registration<'a> {
    clients: &'a Mutex<Clients>,
    key: u64,
}

impl<'a> Registration<'a> {
    fn add(clients: &'a Mutex<Clients>, hello: Hello) -> Self {
        let mut registry = clients.lock().unwrap();
        let key = registry.next;
        registry.next += 1;
        registry.connected.insert(
            key,
            ClientInfo {
                name: hello.name,
                build: hello.build,
                pid: hello.pid,
            },
        );
        Self { clients, key }
    }
}

impl Drop for Registration<'_> {
    fn drop(&mut self) {
        self.clients.lock().unwrap().connected.remove(&self.key);
    }
}

fn handle(stream: &UnixStream, clients: &Mutex<Clients>) -> io::Result<()> {
    let mut reader = BufReader::new(stream);
    let refuse = |message| write_message(stream, &HelloReply::Error { message });
    let hello = match read_message::<Hello>(&mut reader) {
        Ok(None) => return Ok(()),
        Ok(Some(hello)) => hello,
        Err(error) if error.kind() == io::ErrorKind::InvalidData => {
            return refuse(format!("invalid hello: {}", diagnostic(&error)));
        }
        Err(error) => return Err(error),
    };
    if hello.protocol != PROTOCOL {
        return refuse(format!(
            "client speaks protocol {}, urd speaks protocol {PROTOCOL}",
            hello.protocol
        ));
    }
    let _registration = Registration::add(clients, hello);
    let welcome = Welcome {
        protocol: PROTOCOL,
        build: BUILD_ID.to_owned(),
        pid: std::process::id(),
    };
    write_message(stream, &HelloReply::Welcome(welcome))?;
    while let Some(request) = read_message::<Request>(&mut reader)? {
        let response = match request.body {
            RequestBody::ListClients => clients.lock().unwrap().list(request.id),
        };
        write_message(stream, &response)?;
    }
    Ok(())
}
