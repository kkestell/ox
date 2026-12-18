mod watch;

use std::collections::BTreeMap;
use std::fs;
use std::io::{self, BufReader, Read};
use std::net::Shutdown;
use std::os::unix::net::{UnixListener, UnixStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use watch::Streams;
pub(crate) use watch::Watch;

use anyhow::{Context, Result};
use ur_protocol::{
    ClientInfo, Hello, HelloReply, INSTALLER, PROTOCOL, Paths, Request, RequestBody, Response,
    ResponseBody, Welcome, read_message, write_message,
};

use crate::{BUILD_ID, conversation::Action, holders::Holders, log::Log};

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

pub fn serve(listener: &UnixListener, log: &Log, holders: &Arc<Holders>) -> io::Error {
    let clients = Arc::new(Mutex::new(Clients::default()));
    loop {
        let stream = match listener.accept() {
            Ok((stream, _)) => stream,
            Err(error) => return error,
        };
        let clients = Arc::clone(&clients);
        let log = log.clone();
        let client = Arc::new(Client {
            stream,
            writer: Mutex::new(()),
            closed: AtomicBool::new(false),
            holders: Arc::clone(holders),
        });
        if let Err(error) = thread::Builder::new().spawn(move || {
            if let Err(error) = handle(&client, &clients) {
                log.line(&format!("dropping a client: {}", diagnostic(&error)));
            }
            client.closed.store(true, Ordering::Relaxed);
            let _ = client.stream.shutdown(Shutdown::Both);
            client.holders.wake();
        }) {
            return error;
        }
    }
}

// Parse errors can quote a whole field, including embedded line breaks. Keep
// the diagnostic on one log line and leave room for the refusal's JSON wrapper.
fn diagnostic(error: &impl std::fmt::Display) -> String {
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

struct Client {
    stream: UnixStream,
    // Serialize lines, not shutdown: a blocked write must be interruptible.
    writer: Mutex<()>,
    closed: AtomicBool,
    holders: Arc<Holders>,
}

impl Client {
    fn send(&self, id: u64, body: ResponseBody) -> io::Result<()> {
        let _writer = self.writer.lock().unwrap();
        let result = write_message(&self.stream, &Response { id, body });
        if result.is_err() {
            let _ = self.stream.shutdown(Shutdown::Both);
        }
        result
    }

    fn watch(&self, id: u64) -> io::Result<()> {
        let (holders, mut seen) = self.holders.snapshot();
        self.send(id, ResponseBody::Holders { holders })?;
        while let Some((changes, version)) = self.holders.changes(seen, &self.closed) {
            for holder in changes {
                self.send(id, ResponseBody::Holder { holder })?;
            }
            seen = version;
        }
        Ok(())
    }
}

fn refusal(error: &anyhow::Error) -> ResponseBody {
    ResponseBody::Error {
        message: diagnostic(error),
    }
}

fn handle(client: &Arc<Client>, clients: &Mutex<Clients>) -> io::Result<()> {
    let stream = &client.stream;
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
    let mismatch = (hello.protocol != PROTOCOL).then(|| {
        format!(
            "client speaks protocol {}, urd speaks protocol {PROTOCOL}",
            hello.protocol
        )
    });
    if hello.name != INSTALLER
        && let Some(message) = mismatch
    {
        return refuse(message);
    }
    let _registration = Registration::add(clients, hello);
    let welcome = Welcome {
        protocol: PROTOCOL,
        build: BUILD_ID.to_owned(),
        pid: std::process::id(),
    };
    write_message(stream, &HelloReply::Welcome(welcome))?;
    requests(client, clients, reader, mismatch.as_deref())
}

fn requests(
    client: &Arc<Client>,
    clients: &Mutex<Clients>,
    mut reader: BufReader<&UnixStream>,
    mismatch: Option<&str>,
) -> io::Result<()> {
    let mut streams = None;
    while let Some(Request { id, body }) = read_message(&mut reader)? {
        let sessions = &client.holders.sessions;
        if let RequestBody::Prepare { format } = body {
            if streams.is_some() {
                client.send(
                    id,
                    refusal(&anyhow::anyhow!("prepare requires a separate connection")),
                )?;
                continue;
            }
            let Ok(exclusive) = sessions.commands.try_write() else {
                client.send(id, refusal(&anyhow::anyhow!("command pending; try again")))?;
                continue;
            };
            match sessions.prepare(format) {
                Ok(paused) => {
                    let result = client
                        .send(id, ResponseBody::Accepted)
                        .and_then(|()| reader.read(&mut [0]).map(|_| ()));
                    sessions.resume(paused);
                    return result;
                }
                Err(error) => {
                    drop(exclusive);
                    client.send(id, refusal(&error))?;
                    continue;
                }
            }
        }
        if let Some(message) = mismatch {
            client.send(id, refusal(&anyhow::anyhow!("{message}")))?;
            continue;
        }
        let Ok(command) = sessions.commands.try_read() else {
            client.send(
                id,
                refusal(&anyhow::anyhow!("installation in progress; try again")),
            )?;
            continue;
        };
        let result = match body {
            RequestBody::Prepare { .. } => unreachable!(),
            RequestBody::ListClients => Ok(ResponseBody::Clients {
                clients: clients
                    .lock()
                    .unwrap()
                    .connected
                    .values()
                    .cloned()
                    .collect(),
            }),
            RequestBody::WatchHolders => {
                let client = Arc::clone(client);
                thread::Builder::new().spawn(move || client.watch(id))?;
                continue;
            }
            RequestBody::WatchSessions | RequestBody::OpenConversation { .. } => {
                if streams.is_none() {
                    streams = Some(Streams::new(client)?);
                }
                let session = match body {
                    RequestBody::OpenConversation { session } => Some(session),
                    _ => None,
                };
                streams.as_mut().unwrap().subscribe(client, id, session)?;
                continue;
            }
            RequestBody::StartHolder { args } => client
                .holders
                .start(&args)
                .map(|holder| ResponseBody::Started { holder }),
            RequestBody::StopHolder { holder } => client
                .holders
                .stop(&holder)
                .map(|()| ResponseBody::Stopping),
            RequestBody::StartSession { directory } => sessions
                .start(&directory)
                .map(|session| ResponseBody::SessionStarted { session }),
            RequestBody::Send { session, text } => sessions
                .request(session, Action::Send(text))
                .map(|()| ResponseBody::Accepted),
            RequestBody::Interrupt { session, work } => sessions
                .request(session, Action::Interrupt(work))
                .map(|()| ResponseBody::Accepted),
            RequestBody::EndSession { session } => sessions
                .request(session, Action::End)
                .map(|()| ResponseBody::Accepted),
        };
        drop(command);
        let body = result.unwrap_or_else(|error| refusal(&error));
        if let Some(streams) = &streams {
            streams.reply(id, body)?;
        } else {
            client.send(id, body)?;
        }
    }
    Ok(())
}
