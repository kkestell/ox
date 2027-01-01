mod watch;

use std::fs;
use std::io::{self, BufReader};
use std::net::{Shutdown, TcpStream};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::thread;
pub(crate) use watch::Watch;
use watch::{Replies, Streams, Subject};

use anyhow::{Context, Result, bail};
use ox_protocol::{
    FilesRequest, GitRequest, HarnessInfo, HarnessModel, McpServersRequest, Model, Output, Paths,
    Request, RequestBody, Response, ResponseBody, SkillInfo, StartRequest, WorkspaceRequest,
    read_message, write_message,
};
use ox_tools::Contents;

use crate::{
    conversation::{Action, Harness, Sessions},
    log::Log,
    remote::Remote,
};

/// Publish a listening socket in one rename, replacing even a dead daemon's socket.
pub fn bind(paths: &Paths) -> Result<UnixListener> {
    let pending = paths.state().join("oxd.sock.new");
    if let Err(error) = fs::remove_file(&pending)
        && error.kind() != io::ErrorKind::NotFound
    {
        return Err(error).context("removing the temporary socket");
    }
    let listener = UnixListener::bind(&pending).context("binding the client socket")?;
    fs::rename(&pending, paths.socket()).context("publishing the client socket")?;
    Ok(listener)
}

/// What oxd's clients share.
pub struct Server {
    log: Log,
    sessions: Arc<Sessions>,
    remote: Option<Arc<Remote>>,
}

impl Server {
    pub fn new(log: Log, sessions: Arc<Sessions>, remote: Option<Arc<Remote>>) -> Arc<Self> {
        Arc::new(Self {
            log,
            sessions,
            remote,
        })
    }

    /// Serves the clients on this machine until accepting one fails.
    pub fn serve(self: &Arc<Self>, listener: &UnixListener) -> io::Error {
        loop {
            let result = listener.accept().and_then(|(stream, _)| {
                let pairing = PairingAccess::Local(self.remote.clone());
                self.attach(stream, pairing)
            });
            if let Err(error) = result {
                return error;
            }
        }
    }

    /// Serves paired devices on the port of `remote` until accepting a connection fails.
    pub fn serve_devices(self: &Arc<Self>, remote: &Arc<Remote>) -> io::Error {
        loop {
            let (server, admitting) = (Arc::clone(self), Arc::clone(remote));
            let result = remote.accept().and_then(|stream| {
                thread::Builder::new().spawn(move || {
                    if let Err(error) = server.serve_device(&admitting, stream) {
                        server.log.line(&format!("dropping a device: {error:#}"));
                    }
                })
            });
            if let Err(error) = result {
                return error;
            }
        }
    }

    /// Serves the device behind `stream`, if it is paired, as a client of its own.
    fn serve_device(self: &Arc<Self>, remote: &Remote, stream: TcpStream) -> Result<()> {
        let (device, _admission) = remote.admit(stream)?;
        let (near, far) = UnixStream::pair()?;
        self.attach(near, PairingAccess::Device)?;
        device.relay(&far);
        Ok(())
    }

    /// Handles the client on `stream` on a thread of its own.
    fn attach(self: &Arc<Self>, stream: UnixStream, pairing: PairingAccess) -> io::Result<()> {
        let server = Arc::clone(self);
        let client = Arc::new(Client {
            stream,
            writer: Mutex::new(()),
            sessions: Arc::clone(&self.sessions),
            pairing,
        });
        thread::Builder::new().spawn(move || {
            if let Err(error) = requests(&client) {
                server.log.line(&format!("dropping a client: {error}"));
            }
            let _ = client.stream.shutdown(Shutdown::Both);
        })?;
        Ok(())
    }
}

/// Which clients can see and replace the code that pairs devices.
enum PairingAccess {
    /// One on this machine, if oxd has a port for devices.
    Local(Option<Arc<Remote>>),
    /// None that the code let in: one unpaired could learn the code that replaces its own.
    Device,
}

impl PairingAccess {
    /// Refuses a device, which has no use for the secrets in the user's settings.
    fn local(&self) -> Result<()> {
        match self {
            Self::Local(_) => Ok(()),
            Self::Device => bail!("a device can't see the secrets of MCP servers"),
        }
    }

    fn read(&self) -> Result<ResponseBody> {
        let code = match self {
            Self::Local(Some(remote)) => Some(remote.code()?),
            Self::Local(None) => None,
            Self::Device => bail!("a device can't see the pairing"),
        };
        Ok(ResponseBody::Pairing { code })
    }

    fn unpair(&self) -> Result<ResponseBody> {
        let code = match self {
            Self::Local(Some(remote)) => Some(remote.unpair()?),
            Self::Local(None) => bail!("oxd has no port for devices"),
            Self::Device => bail!("a device can't replace the pairing"),
        };
        Ok(ResponseBody::Pairing { code })
    }
}

struct Client {
    stream: UnixStream,
    // Serialize lines, not shutdown: a blocked write must be interruptible.
    writer: Mutex<()>,
    sessions: Arc<Sessions>,
    pairing: PairingAccess,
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

fn harnesses() -> ResponseBody {
    let harnesses = Harness::ALL.map(|harness| HarnessInfo {
        id: harness.id().into(),
        name: harness.name().into(),
    });
    ResponseBody::Harnesses {
        harnesses: harnesses.into(),
    }
}

fn accepted<T>(result: anyhow::Result<T>) -> anyhow::Result<ResponseBody> {
    result.map(|_| ResponseBody::Accepted)
}

fn started(result: anyhow::Result<i64>) -> anyhow::Result<ResponseBody> {
    result.map(|session| ResponseBody::SessionStarted { session })
}

fn models(result: anyhow::Result<Vec<Model>>) -> anyhow::Result<ResponseBody> {
    result.map(|models| ResponseBody::Models { models })
}

fn listed(result: anyhow::Result<Vec<HarnessModel>>) -> anyhow::Result<ResponseBody> {
    result.map(|models| ResponseBody::HarnessModels { models })
}

fn search_key(saved: anyhow::Result<bool>) -> anyhow::Result<ResponseBody> {
    saved.map(|saved| ResponseBody::SearchKey { saved })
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
    client: &Arc<Client>,
    streams: Option<&Streams>,
    id: u64,
    work: impl FnOnce(&Arc<Sessions>) -> Result<ResponseBody> + Send + 'static,
) -> io::Result<Outcome> {
    let sessions = Arc::clone(&client.sessions);
    let replies = Replies::new(client, streams);
    thread::Builder::new().spawn(move || {
        let body = work(&sessions).unwrap_or_else(|error| refusal(&error));
        // Fails only once the client is gone.
        let _ = replies.send(id, body);
    })?;
    Ok(None)
}

/// Answer request `id` with the models `harness` offers, which delays no other request.
fn list_models(
    client: &Arc<Client>,
    streams: Option<&Streams>,
    id: u64,
    harness: String,
) -> io::Result<Outcome> {
    later(client, streams, id, move |sessions| {
        models(sessions.list_models(&harness))
    })
}

/// Answer request `id` once `key` is checked and saved, which delays no other request.
fn save_search_key(
    client: &Arc<Client>,
    streams: Option<&Streams>,
    id: u64,
    key: String,
) -> io::Result<Outcome> {
    later(client, streams, id, move |sessions| {
        search_key(sessions.save_search_key(&key).map(|()| true))
    })
}

/// Answer request `id` with where `text` was said, which delays no other request.
fn search(
    client: &Arc<Client>,
    streams: Option<&Streams>,
    id: u64,
    text: String,
) -> io::Result<Outcome> {
    later(client, streams, id, move |sessions| {
        let passages = sessions.search(&text)?;
        Ok(ResponseBody::Passages { passages })
    })
}

/// Answer request `id` with where session `session` has the phrase `text`, which delays no other
/// request.
fn find(
    client: &Arc<Client>,
    streams: Option<&Streams>,
    id: u64,
    session: i64,
    text: String,
) -> io::Result<Outcome> {
    later(client, streams, id, move |sessions| {
        let items = sessions.find(session, &text)?;
        Ok(ResponseBody::Found { items })
    })
}

/// Answer request `id` about the user's MCP servers, which delays no other request while one is
/// checked.
fn mcp_servers(
    client: &Arc<Client>,
    streams: Option<&Streams>,
    id: u64,
    request: McpServersRequest,
) -> io::Result<Outcome> {
    let sessions = &client.sessions;
    let done = match request {
        McpServersRequest::Read => Ok(()),
        McpServersRequest::Switch { name, on } => sessions.switch_mcp_server(&name, on),
        McpServersRequest::Remove { name } => sessions.remove_mcp_server(&name),
        McpServersRequest::Save { replaces, server } => {
            return later(client, streams, id, move |sessions| {
                sessions.save_mcp_server(replaces.as_ref(), server)?;
                let servers = sessions.mcp_servers()?;
                Ok(ResponseBody::McpServers { servers })
            });
        }
        McpServersRequest::Launch => {
            return Ok(Some(client.pairing.local().and_then(|()| {
                let servers = sessions.launch_mcp_servers()?;
                Ok(ResponseBody::LaunchMcpServers { servers })
            })));
        }
    };
    let servers = done.and_then(|()| sessions.mcp_servers());
    Ok(Some(
        servers.map(|servers| ResponseBody::McpServers { servers }),
    ))
}

/// Answer request `id` to start a session, which delays no other request.
fn start(
    client: &Arc<Client>,
    streams: Option<&Streams>,
    id: u64,
    request: StartRequest,
) -> io::Result<Outcome> {
    later(client, streams, id, move |sessions| {
        started(sessions.start(request))
    })
}

/// Answer request `id` once `session` is deleted, which delays no other request.
fn delete(
    client: &Arc<Client>,
    streams: Option<&Streams>,
    id: u64,
    session: i64,
) -> io::Result<Outcome> {
    later(client, streams, id, move |sessions| {
        accepted(sessions.delete(session))
    })
}

/// Have request `id` get `subject` on the client's `streams`, which the first such request starts.
fn subscribe(
    client: &Arc<Client>,
    streams: &mut Option<Streams>,
    id: u64,
    subject: Subject,
) -> io::Result<Outcome> {
    let streams = match streams {
        Some(streams) => streams,
        none => none.insert(Streams::new(client)?),
    };
    streams.subscribe(client, id, subject)?;
    Ok(None)
}

/// Answer request `id` about Git repositories, which delays no other request.
fn git(
    client: &Arc<Client>,
    streams: &mut Option<Streams>,
    id: u64,
    request: GitRequest,
) -> io::Result<Outcome> {
    match request {
        GitRequest::Watch => subscribe(client, streams, id, Subject::Repositories),
        GitRequest::Refresh { directories } => {
            later(client, streams.as_ref(), id, move |sessions| {
                sessions.repositories().refresh(&directories);
                Ok(ResponseBody::Accepted)
            })
        }
        GitRequest::ListChanges {
            directory,
            comparison,
        } => later(client, streams.as_ref(), id, move |sessions| {
            let git = sessions.repositories().git();
            let files = git.changes(Path::new(&directory), comparison)?;
            Ok(ResponseBody::Changes { files })
        }),
        GitRequest::ReadDiff {
            directory,
            comparison,
            path,
            from,
        } => later(client, streams.as_ref(), id, move |sessions| {
            let (directory, from) = (Path::new(&directory), from.as_deref());
            let git = sessions.repositories().git();
            let diff = git.file(directory, comparison, &path, from)?;
            Ok(ResponseBody::Diff { diff })
        }),
    }
}

/// Answer request `id` about files, which delays no other request.
fn files(
    client: &Arc<Client>,
    streams: Option<&Streams>,
    id: u64,
    request: FilesRequest,
) -> io::Result<Outcome> {
    later(client, streams, id, move |_| {
        Ok(match request {
            FilesRequest::List { path } => ResponseBody::Folder {
                entries: ox_tools::list_folder(Path::new(&path))?,
            },
            FilesRequest::Read { path } => match ox_tools::read_file(Path::new(&path))? {
                Contents::Text(text) => ResponseBody::Text { text },
                Contents::Image(image) => ResponseBody::Image { data: image.base64 },
            },
            FilesRequest::Find { directory, paths } => ResponseBody::FoundFiles {
                files: ox_tools::find_files(Path::new(&directory), &paths),
            },
        })
    })
}

fn workspace(sessions: &Sessions, request: WorkspaceRequest) -> anyhow::Result<ResponseBody> {
    match request {
        WorkspaceRequest::Add { path } => {
            let path = sessions.add_workspace(&path)?;
            Ok(ResponseBody::Workspace { path })
        }
        WorkspaceRequest::Rename { path, name } => {
            accepted(sessions.rename_workspace(&path, name.as_deref()))
        }
        WorkspaceRequest::Remove { path } => accepted(sessions.remove_workspace(&path)),
    }
}

fn skills(result: anyhow::Result<Vec<SkillInfo>>) -> anyhow::Result<ResponseBody> {
    result.map(|skills| ResponseBody::Skills { skills })
}

fn requests(client: &Arc<Client>) -> io::Result<()> {
    let mut reader = BufReader::new(&client.stream);
    let mut streams = None;
    while let Some(request) = read_message::<Request>(&mut reader)? {
        let id = request.id;
        if let Some(result) = carry_out(client, &mut streams, request)? {
            let body = result.unwrap_or_else(|error| refusal(&error));
            Replies::new(client, streams.as_ref()).send(id, body)?;
        }
    }
    Ok(())
}

fn carry_out(
    client: &Arc<Client>,
    streams: &mut Option<Streams>,
    Request { id, body }: Request,
) -> io::Result<Outcome> {
    let sessions = &client.sessions;
    let act = |session, action| accepted(sessions.request(session, action));
    let open = streams.as_ref();
    Ok(Some(match body {
        RequestBody::WatchSessions => return subscribe(client, streams, id, Subject::Sessions),
        RequestBody::OpenConversation { session, span } => {
            return subscribe(client, streams, id, Subject::Conversation(session, span));
        }
        RequestBody::Workspace(request) => workspace(sessions, request),
        RequestBody::Git(request) => return git(client, streams, id, request),
        RequestBody::Files(request) => return files(client, open, id, request),
        RequestBody::ListHarnesses => Ok(harnesses()),
        RequestBody::ListModels { harness } => return list_models(client, open, id, harness),
        RequestBody::ListSkills { directory } => skills(sessions.list_skills(&directory)),
        RequestBody::ReadChosenModels { purpose } => listed(sessions.chosen_models(purpose)),
        RequestBody::ChooseModels { purpose, models } => {
            accepted(sessions.choose_models(purpose, &models))
        }
        RequestBody::ReadPairing => client.pairing.read(),
        RequestBody::UnpairDevices => client.pairing.unpair(),
        RequestBody::ReadSearchKey => search_key(sessions.has_search_key()),
        RequestBody::SaveSearchKey { key } => return save_search_key(client, open, id, key),
        RequestBody::RemoveSearchKey => search_key(sessions.remove_search_key().map(|()| false)),
        RequestBody::McpServers(request) => return mcp_servers(client, open, id, request),
        RequestBody::ListChildModels { token } => listed(sessions.child_models(&token)),
        RequestBody::Configure {
            session,
            setting,
            value,
        } => act(session, Action::Configure(setting, value)),
        RequestBody::Search { text } => return search(client, open, id, text),
        RequestBody::Find { session, text } => return find(client, open, id, session, text),
        RequestBody::StartSession(request) => return start(client, open, id, request),
        RequestBody::Send {
            session,
            text,
            images,
            queued,
        } => accepted(sessions.prompt(session, text, images, queued)),
        RequestBody::EditPrompt {
            session,
            prompt,
            text,
            images,
        } => accepted(sessions.edit(session, prompt, text, images)),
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
        RequestBody::CallWeb { caller, call } => did(sessions.call_web(&caller, &call)),
        RequestBody::PermitCall { caller, call } => accepted(sessions.permit_call(&caller, &call)),
        RequestBody::RunShell { caller, call } => did(sessions.run_shell(&caller, call)),
        RequestBody::ManageProcess { caller, call } => did(sessions.manage_process(&caller, &call)),
        RequestBody::Cron { caller, call } => did(sessions.cron(&caller, call)),
        RequestBody::SetDirectory { caller, directory } => {
            did(sessions.set_directory(&caller, &directory))
        }
        RequestBody::NotifyUser { token } => accepted(sessions.notify_user(&token)),
        RequestBody::RenameSession { token, call } => accepted(sessions.rename_own(&token, call)),
        RequestBody::SetTitle { session, title } => accepted(sessions.set_title(session, title)),
        RequestBody::MarkRead { session, unread } => act(session, Action::Read(unread)),
        RequestBody::StopProcess { session, process } => {
            accepted(sessions.stop_process(session, &process))
        }
        RequestBody::DeleteJob { session, job } => accepted(sessions.delete_job(session, job)),
        RequestBody::AnswerApproval {
            session,
            approval,
            decision,
        } => act(session, Action::Answer(approval, decision)),
        RequestBody::SetApprovalMode { session, mode } => {
            accepted(sessions.set_mode(session, mode))
        }
        RequestBody::Interrupt { session, work } => act(session, Action::Interrupt(work)),
        RequestBody::ArchiveSession { session, archived } => {
            accepted(sessions.archive(session, archived))
        }
        RequestBody::DeleteSession { session } => return delete(client, open, id, session),
    }))
}
