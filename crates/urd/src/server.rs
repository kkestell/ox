mod watch;

use std::collections::BTreeMap;
use std::fs;
use std::io::{self, BufReader};
use std::net::Shutdown;
use std::os::unix::net::{UnixListener, UnixStream};
use std::sync::{Arc, Mutex};
use std::thread;
use watch::Streams;
pub(crate) use watch::Watch;

use anyhow::{Context, Result};
use ur_protocol::{
    Author, ClientInfo, HarnessInfo, Hello, HelloReply, Message, PROTOCOL, Paths, Request,
    RequestBody, Response, ResponseBody, Welcome, read_message, write_message,
};

use crate::{
    BUILD_ID,
    conversation::{Action, Sessions},
    log::Log,
};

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

pub fn serve(listener: &UnixListener, log: &Log, sessions: &Arc<Sessions>) -> io::Error {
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
            sessions: Arc::clone(sessions),
        });
        if let Err(error) = thread::Builder::new().spawn(move || {
            if let Err(error) = handle(&client, &clients) {
                log.line(&format!("dropping a client: {error}"));
            }
            let _ = client.stream.shutdown(Shutdown::Both);
        }) {
            return error;
        }
    }
}

#[derive(Default)]
struct Clients {
    next: u64,
    connected: BTreeMap<u64, ClientInfo>,
}

impl Clients {
    fn list(&self) -> Vec<ClientInfo> {
        self.connected.values().cloned().collect()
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

struct Client {
    stream: UnixStream,
    // Serialize lines, not shutdown: a blocked write must be interruptible.
    writer: Mutex<()>,
    sessions: Arc<Sessions>,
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
}

fn refusal(error: &anyhow::Error) -> ResponseBody {
    ResponseBody::Error {
        message: format!("{error:#}"),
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
            return refuse(format!("invalid hello: {error}"));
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
    requests(client, clients, reader)
}

fn harnesses(sessions: &Sessions) -> Vec<HarnessInfo> {
    let harnesses = sessions.harnesses().iter().map(|harness| HarnessInfo {
        id: harness.id().into(),
        name: harness.name().into(),
    });
    harnesses.collect()
}

fn requests(
    client: &Arc<Client>,
    clients: &Mutex<Clients>,
    mut reader: BufReader<&UnixStream>,
) -> io::Result<()> {
    let mut streams = None;
    while let Some(Request { id, body }) = read_message(&mut reader)? {
        let sessions = &client.sessions;
        let result = match body {
            RequestBody::ListClients => Ok(ResponseBody::Clients {
                clients: clients.lock().unwrap().list(),
            }),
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
            RequestBody::ListHarnesses => Ok(ResponseBody::Harnesses {
                harnesses: harnesses(sessions),
            }),
            RequestBody::Configure {
                session,
                setting,
                value,
            } => sessions
                .configure(session, setting, value)
                .map(|()| ResponseBody::Accepted),
            RequestBody::StartSession {
                directory,
                harness,
                mode,
            } => sessions
                .start(&directory, &harness, mode)
                .map(|session| ResponseBody::SessionStarted { session }),
            RequestBody::Send { session, text } => {
                let from = Author::User;
                let sent = sessions.send(session, &Message { from, text });
                sent.map(|()| ResponseBody::Accepted)
            }
            RequestBody::StartChild {
                token,
                name,
                message,
                directory,
                harness,
                settings,
            } => sessions
                .start_child(&token, name, message, directory, harness, settings)
                .map(|session| ResponseBody::SessionStarted { session }),
            RequestBody::SendMessage { token, to, text } => sessions
                .send_from(&token, &to, text)
                .map(|()| ResponseBody::Accepted),
            RequestBody::InterruptChild {
                token,
                name,
                message,
            } => sessions
                .interrupt_child(&token, &name, message)
                .map(|()| ResponseBody::Accepted),
            RequestBody::ArchiveChild {
                token,
                name,
                archived,
            } => sessions
                .archive_child(&token, &name, archived)
                .map(|()| ResponseBody::Accepted),
            RequestBody::CallTool { token, call } => sessions
                .call_tool(&token, call)
                .map(|text| ResponseBody::ToolResult { text }),
            RequestBody::AnswerApproval {
                session,
                approval,
                decision,
            } => sessions
                .request(session, Action::Answer(approval, decision))
                .map(|()| ResponseBody::Accepted),
            RequestBody::SetApprovalMode { session, mode } => sessions
                .set_mode(session, mode)
                .map(|()| ResponseBody::Accepted),
            RequestBody::Interrupt { session, work } => sessions
                .request(session, Action::Interrupt(work))
                .map(|()| ResponseBody::Accepted),
            RequestBody::StopSession { session } => sessions
                .request(session, Action::Stop)
                .map(|()| ResponseBody::Accepted),
            RequestBody::ArchiveSession { session, archived } => sessions
                .archive(session, archived)
                .map(|()| ResponseBody::Accepted),
        };
        let body = result.unwrap_or_else(|error| refusal(&error));
        if let Some(streams) = &streams {
            streams.reply(id, body)?;
        } else {
            client.send(id, body)?;
        }
    }
    Ok(())
}
