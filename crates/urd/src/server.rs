mod watch;

use std::collections::BTreeMap;
use std::fs;
use std::io::{self, BufReader};
use std::net::Shutdown;
use std::os::unix::net::{UnixListener, UnixStream};
use std::sync::{Arc, Mutex};
use std::thread;
pub(crate) use watch::Watch;
use watch::{Replies, Streams};

use anyhow::{Context, Result};
use ur_protocol::{
    Attachments, Author, ChildModel, ClientInfo, HarnessInfo, Hello, HelloReply, ImageData,
    Message, Model, Output, PROTOCOL, Paths, Request, RequestBody, Response, ResponseBody, Welcome,
    read_message, write_message,
};

use crate::{
    BUILD_ID,
    conversation::{Action, Harness, Sessions},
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

fn connected(clients: &Mutex<Clients>) -> ResponseBody {
    ResponseBody::Clients {
        clients: clients.lock().unwrap().list(),
    }
}

fn harnesses() -> ResponseBody {
    let harnesses = Harness::ALL.map(|harness| HarnessInfo {
        id: harness.id().into(),
        name: harness.name().into(),
    });
    ResponseBody::Harnesses {
        harnesses: harnesses.into(),
    }
}

fn accepted(result: anyhow::Result<()>) -> anyhow::Result<ResponseBody> {
    result.map(|()| ResponseBody::Accepted)
}

fn started(result: anyhow::Result<i64>) -> anyhow::Result<ResponseBody> {
    result.map(|session| ResponseBody::SessionStarted { session })
}

fn models(result: anyhow::Result<Vec<Model>>) -> anyhow::Result<ResponseBody> {
    result.map(|models| ResponseBody::Models { models })
}

fn child_models(result: anyhow::Result<Vec<ChildModel>>) -> anyhow::Result<ResponseBody> {
    result.map(|models| ResponseBody::ChildModels { models })
}

fn contents(result: anyhow::Result<String>) -> anyhow::Result<ResponseBody> {
    result.map(|data| ResponseBody::Image { data })
}

fn did(result: anyhow::Result<Output>) -> anyhow::Result<ResponseBody> {
    result.map(|output| ResponseBody::ToolResult { output })
}

/// The outcome of a request, or nothing if its replies come later.
type Outcome = Option<anyhow::Result<ResponseBody>>;

/// Answer request `id` with the outcome of `work` on `sessions`, which delays no other request.
fn later(
    sessions: &Arc<Sessions>,
    replies: Replies,
    id: u64,
    work: impl FnOnce(&Arc<Sessions>) -> Result<ResponseBody> + Send + 'static,
) -> io::Result<Outcome> {
    let sessions = Arc::clone(sessions);
    thread::Builder::new().spawn(move || {
        let body = work(&sessions).unwrap_or_else(|error| refusal(&error));
        // Fails only once the client is gone.
        let _ = replies.send(id, body);
    })?;
    Ok(None)
}

/// Have request `id` watch `session`, or the list without one, on the client's `streams`, which
/// its first watch starts.
fn subscribe(
    client: &Arc<Client>,
    streams: &mut Option<Streams>,
    id: u64,
    session: Option<i64>,
) -> io::Result<Outcome> {
    let streams = match streams {
        Some(streams) => streams,
        none => none.insert(Streams::new(client)?),
    };
    streams.subscribe(client, id, session)?;
    Ok(None)
}

/// The user's prompt of `text` and `images`.
fn prompt(text: String, images: Attachments) -> Message<ImageData> {
    Message {
        from: Author::User,
        text,
        images: images.into(),
    }
}

fn requests(
    client: &Arc<Client>,
    clients: &Mutex<Clients>,
    mut reader: BufReader<&UnixStream>,
) -> io::Result<()> {
    let mut streams = None;
    while let Some(Request { id, body }) = read_message(&mut reader)? {
        if let Some(result) = carry_out(client, clients, &mut streams, id, body)? {
            let body = result.unwrap_or_else(|error| refusal(&error));
            Replies::new(client, streams.as_ref()).send(id, body)?;
        }
    }
    Ok(())
}

/// Carry out request `id`.
fn carry_out(
    client: &Arc<Client>,
    clients: &Mutex<Clients>,
    streams: &mut Option<Streams>,
    id: u64,
    body: RequestBody,
) -> io::Result<Outcome> {
    let sessions = &client.sessions;
    let replies = Replies::new(client, streams.as_ref());
    let act = |session, action| accepted(sessions.request(session, action));
    let result = match body {
        RequestBody::ListClients => Ok(connected(clients)),
        RequestBody::WatchSessions => return subscribe(client, streams, id, None),
        RequestBody::OpenConversation { session } => {
            return subscribe(client, streams, id, Some(session));
        }
        RequestBody::ListHarnesses => Ok(harnesses()),
        RequestBody::ListModels { harness } => {
            return later(sessions, replies, id, move |sessions| {
                models(sessions.list_models(&harness))
            });
        }
        RequestBody::ReadAllowedModels => child_models(sessions.allowed_models()),
        RequestBody::AllowModels { models } => accepted(sessions.allow_models(&models)),
        RequestBody::ListChildModels { token } => child_models(sessions.child_models(&token)),
        RequestBody::Configure {
            session,
            setting,
            value,
        } => act(session, Action::Configure(setting, value)),
        RequestBody::StartSession {
            directory,
            harness,
            settings,
            mode,
            text,
            images,
        } => {
            return later(sessions, replies, id, move |sessions| {
                let message = prompt(text, images);
                started(sessions.start(&directory, &harness, settings, mode, &message))
            });
        }
        RequestBody::Send {
            session,
            text,
            images,
            queued,
        } => accepted(sessions.send(session, &prompt(text, images), queued)),
        RequestBody::EditPrompt {
            session,
            prompt: edited,
            text,
            images,
        } => act(session, Action::Edit(edited, prompt(text, images))),
        RequestBody::RemovePrompt { session, prompt } => act(session, Action::Remove(prompt)),
        RequestBody::ReadImage { image } => contents(sessions.image(&image)),
        RequestBody::StartChild {
            caller,
            name,
            message,
            directory,
            harness,
            settings,
        } => did(sessions.start_child(&caller, &name, message, directory, harness, settings)),
        RequestBody::SendMessage { token, to, text } => {
            accepted(sessions.send_from(&token, &to, text))
        }
        RequestBody::InterruptChild {
            token,
            name,
            message,
        } => accepted(sessions.interrupt_child(&token, &name, message)),
        RequestBody::ArchiveChild {
            token,
            name,
            archived,
        } => accepted(sessions.archive_child(&token, &name, archived)),
        RequestBody::CallTool { caller, call } => did(sessions.call_tool(&caller, call)),
        RequestBody::RunShell { caller, call } => did(sessions.run_shell(&caller, call)),
        RequestBody::ManageProcess { caller, call } => did(sessions.manage_process(&caller, &call)),
        RequestBody::SetDirectory { caller, directory } => {
            did(sessions.set_directory(&caller, &directory))
        }
        RequestBody::NotifyUser { token } => accepted(sessions.notify_user(&token)),
        RequestBody::MarkRead { session, unread } => act(session, Action::Read(unread)),
        RequestBody::StopProcess { session, process } => {
            accepted(sessions.stop_process(session, &process))
        }
        RequestBody::AnswerApproval {
            session,
            approval,
            decision,
        } => act(session, Action::Answer(approval, decision)),
        RequestBody::SetApprovalMode { session, mode } => {
            accepted(sessions.set_mode(session, mode))
        }
        RequestBody::Interrupt { session, work } => act(session, Action::Interrupt(work)),
        RequestBody::StopSession { session } => act(session, Action::Stop),
        RequestBody::ArchiveSession { session, archived } => {
            accepted(sessions.archive(session, archived))
        }
    };
    Ok(Some(result))
}
