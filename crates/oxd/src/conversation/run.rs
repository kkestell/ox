use std::collections::{BTreeMap, HashMap};
use std::env;
use std::ffi::{OsStr, OsString};
use std::fs;
use std::io::{self, Read, Write};
use std::mem;
use std::os::unix::fs::PermissionsExt;
use std::os::unix::process::ExitStatusExt;
use std::path::{Path, PathBuf};
use std::process::{self, Child, ExitStatus, Stdio};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender, SyncSender};
use std::sync::{Arc, Condvar, Mutex, RwLock, Weak};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use anyhow::{Context, Result, anyhow, bail, ensure};
use jiff::Timestamp;
use ox_harness::{Launch, ToolServer, Usage};
use ox_protocol::{
    Approval, ApprovalMode, Attachments, Caller, ChildName, Decision, FoundItem, HarnessModel,
    McpCall, McpServer, McpServerDraft, McpServerInfo, Output, Passage, Paths, Purpose, RenameCall,
    ResponseBody, ServerName, SessionInfo, SessionTitle, SkillInfo, Span, StartRequest, ToolCall,
    WebCall, Workspace,
};
use ox_skills::Skills;
use ox_tools::{Plan, Tools};
use ox_web::Web;
use rustix::process::{Pid, Signal, WaitId, WaitIdOptions, kill_process, waitid};
use serde::Serialize;
use serde_json::{Value, json};

use super::children;
use super::pending::Pending;
use super::session::{Permit, Session, undelivered};
use super::store::{NewSession, Setup, Stopped, Store};
use super::title::Titler;
use super::{
    Agent, Author, ChildExit, Command, Conversation, Harness, ImageData, Message, Prompt, Setting,
    State, Stop,
};
use crate::log::Log;
use crate::mcp;
use crate::repositories::Repositories;
use crate::server::Watch;

mod ask;
mod jobs;
mod shell;
#[cfg(test)]
mod tests;
mod title;

use jobs::Jobs;
use shell::{ENDED, Processes};

const NOT_RUNNING: &str = "session is not running";

/// Bytes of an agent's standard error kept to explain a failed start.
const STDERR_TAIL: usize = 4096;

pub(crate) struct Sessions {
    store: Store,
    /// This program, beside which Ox's others are.
    oxd: PathBuf,
    /// Where to find programs, as `PATH` lists directories.
    path: OsString,
    data: PathBuf,
    /// The skills the user installed for every project.
    skills: PathBuf,
    socket: PathBuf,
    park_after: Duration,
    /// Every session's slot.
    slots: Mutex<HashMap<i64, Arc<Slot>>>,
    /// Read to start an agent, a shell command or a run of a job and list it, written to start no
    /// more.
    spawning: RwLock<()>,
    /// The agent processes not yet reaped, with the session each serves, if it serves one.
    agents: Mutex<HashMap<Pid, Option<Holder>>>,
    stopped: Mutex<HashMap<i64, Vec<Weak<Watch>>>>,
    summaries: Mutex<Summaries>,
    tools: Tools,
    web: Web,
    repositories: Arc<Repositories>,
    /// Each session's shell commands. Locked after `spawning` and before `summaries`.
    processes: Mutex<HashMap<i64, Arc<Processes>>>,
    /// The sessions' scheduled jobs. Locked after `spawning` and before `summaries`.
    jobs: Jobs,
    /// Where the commands' and jobs' output goes, with symlinks resolved.
    shells: PathBuf,
    log: Log,
}

/// Where to reach a session's agent, if it has one. Its lock is held to launch the agent, to
/// record its end and to change the session without one, so a session has one agent at most and
/// waits for no other session's.
#[derive(Default)]
struct Slot {
    agent: Mutex<Option<SyncSender<Input>>>,
    /// Told when the agent has ended.
    ended: Condvar,
}

/// The session an agent process serves.
struct Holder {
    session: i64,
    /// What the agent's tool server shows to act for the session.
    token: String,
    /// Reaches the session for as long as this agent runs, never a later one.
    input: SyncSender<Input>,
}

struct Summaries {
    workspaces: Vec<Workspace>,
    rows: BTreeMap<i64, SessionInfo>,
    /// The latest usage of each subscription, by its agent program and models. Sessions share it.
    usage: BTreeMap<(String, String), Usage>,
    watchers: Vec<Weak<Watch>>,
}

impl Summaries {
    /// List a session, and tell the watchers.
    fn add(&mut self, info: SessionInfo) {
        let row = ResponseBody::Session {
            session: info.clone(),
        };
        self.rows.insert(info.id, info);
        Watch::publish(&mut self.watchers, &Arc::from([row]));
    }

    /// The row of session `id`.
    fn row(&self, id: i64) -> Result<&SessionInfo> {
        let row = self.rows.get(&id);
        row.with_context(|| format!("no session {id}"))
    }

    /// Change the row of session `id`, unless it was deleted, and tell the watchers.
    fn update(&mut self, id: i64, update: impl FnOnce(&mut SessionInfo)) {
        let Some(info) = self.rows.get_mut(&id) else {
            return;
        };
        update(info);
        let row = ResponseBody::Session {
            session: info.clone(),
        };
        Watch::publish(&mut self.watchers, &Arc::from([row]));
    }

    /// Replace the workspaces, and tell the watchers.
    fn set_workspaces(&mut self, workspaces: Vec<Workspace>) {
        self.workspaces.clone_from(&workspaces);
        let row = ResponseBody::Workspaces { workspaces };
        Watch::publish(&mut self.watchers, &Arc::from([row]));
    }

    /// Replace what is known of a subscription, and tell the watchers.
    fn set_usage(&mut self, usage: Usage) {
        let subscription = (usage.harness.clone(), usage.models.clone());
        self.usage.insert(subscription, usage.clone());
        let row = ResponseBody::Usage { usage };
        Watch::publish(&mut self.watchers, &Arc::from([row]));
    }
}

/// The ways to and from an agent process.
struct Pipes {
    write: Sender<Vec<u8>>,
    rx: Receiver<Input>,
    /// Gives the end of the agent's standard error once it closes that.
    stderr: JoinHandle<String>,
}

pub(crate) enum Action {
    /// Choose a value for the setting with this ID, to apply once the agent is ready.
    Configure(String, String),
    Interrupt(usize),
    /// Interrupt any work and drop the messages waiting, for the session's parent.
    Cancel,
    /// Allow or deny the tool call waiting for the approval with this ID.
    Answer(String, Decision),
    /// Mark what has this ID read.
    Read(String),
    /// Replace the queued prompt with this ID.
    Edit(i64, Message<ImageData>),
    /// Drop the queued prompt with this ID.
    Remove(i64),
    /// Change the title, which this one gives.
    Rename(SessionTitle, Titler),
}

enum Input {
    Open(Arc<Watch>, Span, Sender<()>),
    Request(Action, Sender<Result<()>>),
    /// The agent wants to run a tool call, if the user allows any approval it needs.
    Call(Option<Approval>, Sender<Result<Permit>>),
    /// The tool call with this ID, of this work, did this.
    Called(usize, String, Output),
    /// The agent wants the user to hear of its turn's end.
    Notify(Sender<Result<()>>),
    /// A message was saved for the session.
    Prompted,
    Output(Vec<u8>),
    Eof(io::Result<()>),
    WriteFailed(io::Error),
    Park,
    /// What agents start with changed, so an idle one parks and the next prompt starts another.
    Changed,
}

/// The directories of `path` and those where users install programs, as `PATH` lists directories.
pub(crate) fn search_path(path: &OsStr, home: Option<&Path>) -> Result<OsString> {
    let dirs = env::split_paths(path).filter(|dir| dir.is_absolute());
    let home = home.filter(|dir| dir.is_absolute());
    Ok(env::join_paths(
        dirs.chain(home.map(|h| h.join(".local/bin")))
            .chain([
                PathBuf::from("/opt/homebrew/bin"),
                PathBuf::from("/usr/local/bin"),
            ])
            .chain(home.map(|h| h.join(".cargo/bin"))),
    )?)
}

/// The executable `program` in the first of `dirs` that has it.
fn find(dirs: impl Iterator<Item = PathBuf>, program: &str) -> Result<PathBuf> {
    dirs.map(|dir| dir.join(program))
        .find(|file| {
            file.metadata()
                .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
        })
        .with_context(|| format!("{program} not found on PATH"))
}

/// `chosen` as settings an agent must start with, which ones without choices are.
pub(super) fn required(chosen: BTreeMap<String, String>) -> impl Iterator<Item = Setting> {
    chosen.into_iter().map(|(id, value)| Setting {
        name: id.clone(),
        id,
        value,
        choices: Vec::new(),
    })
}

/// The harness with ID `id`, if there is one.
fn harness(id: &str) -> Result<Harness> {
    let mut harnesses = Harness::ALL.into_iter();
    harnesses
        .find(|harness| harness.id() == id)
        .with_context(|| {
            let ids = Harness::ALL.map(Harness::id);
            format!("no agent {id}, only {}", ids.join(", "))
        })
}

/// The existing directory at `path`, with symlinks resolved.
fn existing(path: &Path) -> Result<PathBuf> {
    ensure!(path.is_absolute(), "expected an absolute directory");
    let directory = (path.canonicalize()).with_context(|| format!("opening {}", path.display()))?;
    ensure!(directory.is_dir(), "not a directory");
    Ok(directory)
}

fn approval(call: &str, tool: &str, path: &Path, arguments: Value) -> Approval {
    Approval {
        id: uuid::Uuid::new_v4().to_string(),
        call: call.into(),
        tool: tool.into(),
        path: path.display().to_string(),
        arguments,
    }
}

/// An approval of `tool`, which names itself beside its arguments.
fn named_approval(call: &str, tool: &impl Serialize, path: &Path) -> Result<Approval> {
    let mut tool = serde_json::to_value(tool)?;
    let arguments = tool["arguments"].take();
    let name = tool["name"].as_str().expect("a call has a name");
    Ok(approval(call, name, path, arguments))
}

impl Sessions {
    pub fn open(
        paths: &Paths,
        oxd: PathBuf,
        path: OsString,
        log: Log,
        park_after: Duration,
    ) -> Result<Arc<Self>> {
        let (store, resume) = Store::open(&paths.database()).context("opening ox.db")?;
        let mut rows = store.summaries()?;
        let now = Timestamp::now();
        let jobs = store.jobs(|schedule| jobs::next(schedule, now))?;
        for (session, job) in &jobs {
            let row = rows.get_mut(session).expect("a job has a session");
            row.jobs.push(job.clone());
        }
        // No command outlives its oxd, so neither does any output.
        let shells = paths.shell();
        if let Err(error) = fs::remove_dir_all(&shells)
            && error.kind() != io::ErrorKind::NotFound
        {
            return Err(error).context("removing old shell output");
        }
        fs::create_dir(&shells)?;
        let shells = shells.canonicalize()?;
        let sessions = Arc::new(Self {
            slots: Mutex::new(rows.keys().map(|&id| (id, Arc::default())).collect()),
            summaries: Mutex::new(Summaries {
                workspaces: store.workspaces()?,
                rows,
                usage: BTreeMap::new(),
                watchers: Vec::new(),
            }),
            store,
            oxd,
            repositories: Repositories::new(path.clone(), log.clone()),
            path,
            data: paths.data().into(),
            skills: paths.skills(),
            socket: paths.socket(),
            park_after,
            spawning: RwLock::new(()),
            agents: Mutex::new(HashMap::new()),
            stopped: Mutex::new(HashMap::new()),
            tools: Tools::default(),
            web: Web::default(),
            processes: Mutex::default(),
            jobs: Jobs::new(jobs),
            shells,
            log,
        });
        for id in resume {
            sessions.wake(id);
        }
        Ok(sessions)
    }

    /// Stops every shell command, which the next oxd tells its agent of, every run of a job, which
    /// it tells nobody of, and every agent, and waits for each to end, so no agent still writes a
    /// conversation the next oxd resumes. From then until this oxd exits, none starts and no
    /// agent's exit is recorded, so the next oxd finds their sessions running and marks them
    /// interrupted.
    pub fn stop_all(&self) {
        let spawning = self.spawning.write().unwrap();
        let agents = self.agents.lock().unwrap();
        // First, while no call that waits for one has lost its agent.
        self.stop_processes();
        for &agent in agents.keys() {
            let _ = kill_process(agent, Signal::TERM);
        }
        // Leave each exit for its thread to reap.
        for &agent in agents.keys() {
            let _ = waitid(
                WaitId::Pid(agent),
                WaitIdOptions::EXITED | WaitIdOptions::NOWAIT,
            );
        }
        self.end_runs();
        self.await_processes();
        // Released, they would let the exits be recorded before the process ends.
        mem::forget((spawning, agents));
    }

    /// The repositories the sessions work in.
    pub fn repositories(&self) -> &Arc<Repositories> {
        &self.repositories
    }

    fn slot(&self, id: i64) -> Result<Arc<Slot>> {
        let slots = self.slots.lock().unwrap();
        let slot = slots.get(&id).with_context(|| format!("no session {id}"))?;
        Ok(Arc::clone(slot))
    }

    /// The directory `harness` keeps its files in, its own.
    fn home(&self, harness: Harness) -> Result<PathBuf> {
        let home = self.data.join(harness.id());
        fs::create_dir_all(&home)?;
        Ok(home)
    }

    /// The command that runs `program` in `directory`.
    fn program(&self, program: &str, directory: &Path) -> Result<process::Command> {
        let own = self.oxd.parent().map(PathBuf::from).into_iter();
        let program = find(own.chain(env::split_paths(&self.path)), program)?;
        let mut command = process::Command::new(program);
        command.current_dir(directory).env("PATH", &self.path);
        Ok(command)
    }

    /// The command that runs `launch` in `directory`, with piped standard streams.
    fn command(&self, launch: &Launch, directory: &Path) -> Result<process::Command> {
        let mut command = self.program(&launch.program, directory)?;
        command
            .args(&launch.args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        for (key, value) in &launch.env {
            match value {
                Some(value) => command.env(key, value),
                None => command.env_remove(key),
            };
        }
        Ok(command)
    }

    /// Run `launch` in `directory`, for the session of `holder` if it serves one. The caller
    /// must [`reap`](Self::reap) the process.
    fn spawn(&self, launch: &Launch, directory: &Path, holder: Option<Holder>) -> Result<Child> {
        let mut command = self.command(launch, directory)?;
        let _spawning = self.spawning.read().unwrap();
        let child = command.spawn()?;
        let pid = Pid::from_child(&child);
        self.agents.lock().unwrap().insert(pid, holder);
        Ok(child)
    }

    /// Wait for `child` to exit, which must not have been reaped before.
    fn reap(&self, child: &mut Child) -> io::Result<ExitStatus> {
        self.agents.lock().unwrap().remove(&Pid::from_child(child));
        child.wait()
    }

    pub fn watch(&self, watch: &Arc<Watch>) {
        let mut list = self.summaries.lock().unwrap();
        let workspaces = ResponseBody::Workspaces {
            workspaces: list.workspaces.clone(),
        };
        let sessions = list.rows.values().map(|row| ResponseBody::Session {
            session: row.clone(),
        });
        let usage = (list.usage.values()).map(|usage| ResponseBody::Usage {
            usage: usage.clone(),
        });
        watch.snapshot(sessions.chain([workspaces]).chain(usage).collect());
        list.watchers.retain(|w| w.strong_count() > 0);
        list.watchers.push(Arc::downgrade(watch));
    }

    fn publish(&self, id: i64, update: impl FnOnce(&mut SessionInfo)) {
        self.summaries.lock().unwrap().update(id, update);
    }

    /// Send `watch` the items in `span` of session `id`'s conversation, and every change from then
    /// on if it has the newest.
    pub fn open_conversation(&self, id: i64, span: Span, watch: &Arc<Watch>) -> Result<()> {
        let slot = self.slot(id)?;
        loop {
            let agent = slot.agent.lock().unwrap();
            let Some(live) = agent.clone() else {
                watch.snapshot(self.store.history(id, span)?);
                if let Span::Newest(_) = span {
                    let mut stopped = self.stopped.lock().unwrap();
                    let watchers = stopped.entry(id).or_default();
                    watchers.retain(|w| w.strong_count() > 0);
                    watchers.push(Arc::downgrade(watch));
                }
                return Ok(());
            };
            drop(agent);
            let (reply, attached) = mpsc::channel();
            let open = Input::Open(Arc::clone(watch), span, reply);
            if live.send(open).is_ok() && attached.recv().is_ok() {
                return Ok(());
            }
        }
    }

    /// Start an agent as `request` says, and create a session of the user's for it to take the
    /// prompt in. Until the agent runs on its settings there is no session.
    pub fn start(self: &Arc<Self>, request: StartRequest) -> Result<i64> {
        let StartRequest {
            directory,
            harness,
            settings,
            mode,
            text,
            images,
        } = request;
        let directory = existing(Path::new(&directory))?;
        let path = directory.to_str().context("directory is not UTF-8")?;
        let message = &self.user_message(path, text, images)?;
        let harness = self::harness(&harness)?;
        let name = harness.name();
        let id = self.store.reserve()?;
        let (agent, launch, token) = self.agent(harness, id, None, path)?;
        let settings = required(settings).collect();
        let mut conversation = Conversation {
            session: Session::new(
                None,
                settings,
                Pending::default(),
                None,
                Vec::new(),
                Vec::new(),
            ),
            agent,
        };
        let (tx, rx) = mpsc::sync_channel(4);
        let input = tx.clone();
        let begin = |pid, pipes: &Pipes| {
            if !conversation.begin(pipes)? {
                return Ok(None);
            }
            let session = &mut conversation.session;
            // So an oxd that is stopping its agents creates none.
            let _spawning = self.spawning.read().unwrap();
            let new = NewSession {
                id,
                child: None,
                directory: path,
                harness: harness.id(),
                mode,
                state: session.state.clone(),
                settings: &session.settings,
                conversation: session.conversation.as_deref(),
                message,
            };
            let slot = Arc::new(Slot {
                agent: Mutex::new(Some(input.clone())),
                ended: Condvar::new(),
            });
            let first = self.create(&mut self.summaries.lock().unwrap(), &new, &slot)?;
            session.wait(vec![first]);
            let holder = Holder {
                session: id,
                token,
                input,
            };
            self.agents.lock().unwrap().insert(pid, Some(holder));
            Ok(Some(()))
        };
        let ((), child, pipes) = self.attempt(name, launch, &directory, (tx, rx), begin)?;
        self.serve(id, name, conversation, child, Ok(pipes));
        Ok(id)
    }

    /// Run `launch` in `directory`, serving no session, and do `work` with the process and its
    /// pipes, whose channel is `(tx, rx)`. If `work` fails, or gives none because the agent closed
    /// a pipe, the process has ended when this returns why.
    fn attempt<T>(
        &self,
        name: &str,
        launch: Launch,
        directory: &Path,
        (tx, rx): (SyncSender<Input>, Receiver<Input>),
        work: impl FnOnce(Pid, &Pipes) -> Result<Option<T>>,
    ) -> Result<(T, Child, Pipes)> {
        let mut child = self.spawn(&launch, directory, None)?;
        let pid = Pid::from_child(&child);
        let pipes = Pipes::open(&mut child, launch.first, tx, rx);
        let failed = match pipes.and_then(|pipes| Ok((work(pid, &pipes)?, pipes))) {
            Ok((Some(done), pipes)) => return Ok((done, child, pipes)),
            Ok((None, pipes)) => Ok(pipes),
            Err(error) => Err(error),
        };
        // An agent that closed a pipe by exiting keeps its exit code.
        let _ = child.kill();
        let exit = exit(self.reap(&mut child)?);
        let stderr = failed?.stderr.join().unwrap_or_default();
        bail!("{name} exited during startup: {exit:?} {}", stderr.trim())
    }

    /// Add the existing directory at `path` to the workspaces. Returns its path with symlinks
    /// resolved.
    pub fn add_workspace(&self, path: &str) -> Result<String> {
        ensure!(Path::new(path).is_dir(), "{path} is not a directory");
        let directory = existing(Path::new(path))?;
        let path = directory.to_str().context("directory is not UTF-8")?;
        self.change_workspaces(|store| store.add_workspace(path))?;
        Ok(path.into())
    }

    /// Call the workspace at `path` by `name`, or else by its folder's.
    pub fn rename_workspace(&self, path: &str, name: Option<&str>) -> Result<()> {
        self.change_workspaces(|store| store.rename_workspace(path, name))
    }

    /// Take `path`, where no session of the user's started, out of the workspaces.
    pub fn remove_workspace(&self, path: &str) -> Result<()> {
        self.change_workspaces(|store| store.remove_workspace(path))
    }

    fn change_workspaces(&self, change: impl FnOnce(&Store) -> Result<()>) -> Result<()> {
        // Held across both, so the watchers hear of changes in the order they were saved.
        let mut list = self.summaries.lock().unwrap();
        change(&self.store)?;
        list.set_workspaces(self.store.workspaces()?);
        Ok(())
    }

    /// The models the user chose for `purpose`.
    pub fn chosen_models(&self, purpose: Purpose) -> Result<Vec<HarnessModel>> {
        self.store.chosen_models(purpose)
    }

    /// Replace the models the user chose for `purpose`.
    pub fn choose_models(&self, purpose: Purpose, models: &[HarnessModel]) -> Result<()> {
        self.store.choose_models(purpose, models)
    }

    /// The user's MCP servers, by name.
    pub fn mcp_servers(&self) -> Result<Vec<McpServerInfo>> {
        self.store.mcp_servers()
    }

    /// How to run the MCP servers that are on.
    pub fn launch_mcp_servers(&self) -> Result<Vec<McpServer>> {
        self.store.launch_mcp_servers()
    }

    /// Save `draft` in place of the server `replaces`, if given, once it starts and lists its tools.
    pub fn save_mcp_server(
        &self,
        replaces: Option<&ServerName>,
        draft: McpServerDraft,
    ) -> Result<()> {
        let server = self.store.drafted_mcp_server(replaces, draft)?;
        let home = env::home_dir().context("you have no home directory")?;
        mcp::check(&server, &self.path, &home)?;
        self.store.save_mcp_server(replaces, &server)?;
        self.renew_agents();
        Ok(())
    }

    /// Turn the MCP server `name` on or off.
    pub fn switch_mcp_server(&self, name: &ServerName, on: bool) -> Result<()> {
        self.store.switch_mcp_server(name, on)?;
        self.renew_agents();
        Ok(())
    }

    /// Forget the MCP server `name`.
    pub fn remove_mcp_server(&self, name: &ServerName) -> Result<()> {
        self.store.remove_mcp_server(name)?;
        self.renew_agents();
        Ok(())
    }

    /// Park the idle agents, so that each session's next prompt starts one with the user's MCP
    /// servers as they are now.
    fn renew_agents(&self) {
        let slots: Vec<_> = self.slots.lock().unwrap().values().cloned().collect();
        for slot in slots {
            let agent = slot.agent.lock().unwrap().clone();
            if let Some(agent) = agent {
                let _ = agent.send(Input::Changed);
            }
        }
    }

    /// Whether the user saved a key for Brave Search.
    pub fn has_search_key(&self) -> Result<bool> {
        Ok(self.store.search_key()?.is_some())
    }

    /// Replace the user's key for Brave Search with `key`, once a search with it works.
    pub fn save_search_key(&self, key: &str) -> Result<()> {
        let key = key.trim();
        self.web.check(key)?;
        self.store.save_search_key(key)
    }

    /// Forget the user's key for Brave Search.
    pub fn remove_search_key(&self) -> Result<()> {
        self.store.remove_search_key()
    }

    /// The models a child of the session whose agent holds `token` can run on.
    pub fn child_models(&self, token: &str) -> Result<Vec<HarnessModel>> {
        let (id, _) = self.holder(token)?;
        let parent = self.store.setup(id)?;
        let allowed = self.store.chosen_models(Purpose::Children)?;
        Ok(children::models(&parent, allowed))
    }

    /// Create a child of the session whose agent is `caller`, in `directory` and on
    /// `harness` if not on its parent's, and start its agent with `chosen` settings on
    /// `message`. In Manual, the user must allow a directory outside the parent's.
    /// Refused unless the child can run on the model and effort that leaves it with.
    pub fn start_child(
        self: &Arc<Self>,
        caller: &Caller,
        name: &ChildName,
        message: String,
        directory: Option<String>,
        harness: Option<String>,
        chosen: BTreeMap<String, String>,
    ) -> Result<Output> {
        let (id, input) = self.holder(&caller.token)?;
        let parent = self.store.setup(id)?;
        ensure!(
            parent.parent.is_none(),
            "a child session can’t start sessions"
        );
        let harness = harness.unwrap_or_else(|| parent.harness.clone());
        let harness = self::harness(&harness)?;
        let arguments = json!({"name":name.as_str(), "message":message, "harness":harness.id(),
            "settings":chosen});
        let allowed = self.store.chosen_models(Purpose::Children)?;
        let settings = children::settings(&parent, harness.id(), chosen, allowed)?;
        let call = (&*caller.call, "create_session", arguments);
        let path = directory.unwrap_or_default();
        let (directory, turn) = self.reach((id, &input), &parent.directory, &path, call)?;
        let slot = Arc::<Slot>::default();
        // Until the agent starts, so nothing else can reach the session first.
        let mut agent = slot.agent.lock().unwrap();
        let child = self.store.reserve()?;
        let mut list = self.summaries.lock().unwrap();
        // Under the lock, so the parent, which is at work, is not archived meanwhile.
        ensure!(!turn.ended(), ENDED);
        let new = NewSession {
            id: child,
            child: Some((id, name)),
            directory: &directory,
            harness: harness.id(),
            mode: list.row(id)?.mode,
            state: State::Stopped(Stop::Parked),
            settings: &settings,
            conversation: None,
            message: &Message {
                from: Author::Session(list.row(id)?.name.clone()),
                text: message,
                images: Vec::new(),
                skill: None,
            },
        };
        self.create(&mut list, &new, &slot)?;
        drop(list);
        self.start_agent(&mut agent, child)
            .context("the session exists, but its agent did not start")?;
        drop(agent);
        let output = Output::Started { session: child };
        Ok(record(&input, &turn, caller, output))
    }

    /// The existing directory at `path` from `current`, the directory of session `id`, once the
    /// user allows `call`, of `tool` with these `arguments`, to use it, if in Manual it is outside
    /// `current`.
    /// Also returns the leave to go on, from the session, which `input` reaches.
    fn reach(
        &self,
        (id, input): (i64, &SyncSender<Input>),
        current: &str,
        path: &str,
        (call, tool, arguments): (&str, &str, Value),
    ) -> Result<(String, Permit)> {
        let directory = existing(&Path::new(current).join(path))?;
        let asks = self.manual(id)? && !directory.starts_with(current);
        let turn = permit(
            input,
            asks.then(|| approval(call, tool, &directory, arguments)),
        )?;
        let directory = directory.to_str().context("directory is not UTF-8")?;
        Ok((directory.into(), turn))
    }

    /// Move the session whose agent is `caller` to the directory at `path`, for the calls it
    /// makes from then on. In Manual, the user must allow one outside its current directory.
    pub fn set_directory(&self, caller: &Caller, path: &str) -> Result<Output> {
        let (id, input) = self.holder(&caller.token)?;
        let current = self.directory(id)?;
        let call = (&*caller.call, "set_directory", json!({"directory":path}));
        let (directory, turn) = self.reach((id, &input), &current, path, call)?;
        let mut list = self.summaries.lock().unwrap();
        ensure!(!turn.ended(), ENDED);
        // Under the lock, so changes are published in the order they are saved.
        self.store.set_directory(id, &directory)?;
        list.update(id, |info| info.directory.clone_from(&directory));
        drop(list);
        Ok(record(&input, &turn, caller, Output::Moved { directory }))
    }

    /// Carry out `call` for the agent that is `caller`, once the user allows it if its
    /// session's mode requires that.
    pub fn call_tool(&self, caller: &Caller, call: ToolCall) -> Result<Output> {
        let (id, input) = self.holder(&caller.token)?;
        let directory = self.directory(id)?;
        let plan = Plan::new(call, Path::new(&directory))?;
        let asks = self.manual(id)?
            && plan.needs_approval()
            && !self.reads_skill(&directory, &plan)
            && !self.reads_output(id, &plan);
        let approval = if asks {
            Some(named_approval(&caller.call, plan.call(), plan.target())?)
        } else {
            None
        };
        let turn = permit(&input, approval)?;
        let keep = |image: &ImageData| self.store.keep(image);
        let output = self.tools.run(&plan, || turn.ended(), keep)?;
        if plan.changes()
            && let Some(changed) = plan.target().parent()
        {
            self.repositories.changed(changed);
        }
        Ok(record(&input, &turn, caller, output))
    }

    /// Search the web or read a page for the agent that is `caller`. In Manual, the user must
    /// allow it.
    pub fn call_web(&self, caller: &Caller, call: &WebCall) -> Result<Output> {
        let (id, input) = self.holder(&caller.token)?;
        let approval = if self.manual(id)? {
            Some(named_approval(&caller.call, call, Path::new(""))?)
        } else {
            None
        };
        let turn = permit(&input, approval)?;
        let key = self.store.search_key()?;
        let output = self.web.run(call, key.as_deref(), || turn.ended())?;
        Ok(record(&input, &turn, caller, output))
    }

    /// Give the agent that is `caller` leave to have an MCP server carry out `call`. In Manual, the
    /// user must allow it, whatever the server says of the tool.
    pub fn permit_call(&self, caller: &Caller, call: &McpCall) -> Result<()> {
        let (id, input) = self.holder(&caller.token)?;
        let approval = if self.manual(id)? {
            Some(named_approval(&caller.call, call, Path::new(""))?)
        } else {
            None
        };
        permit(&input, approval).map(|_| ())
    }

    /// Mark the session whose agent holds `token` unread once its turn ends.
    pub fn notify_user(&self, token: &str) -> Result<()> {
        let (_, input) = self.holder(token)?;
        let (reply, answer) = mpsc::channel();
        let _ = input.send(Input::Notify(reply));
        answer.recv().context("the agent stopped")?
    }

    /// Change the title of the session whose agent holds `token`. Unless the user asked for that,
    /// one they chose stays.
    pub fn rename_own(self: &Arc<Self>, token: &str, call: RenameCall) -> Result<()> {
        let (id, _) = self.holder(token)?;
        let by = if call.asked {
            Titler::User
        } else {
            Titler::Agent
        };
        self.rename(id, call.title, by)
    }

    /// Change the title of session `id` to the user's `title`.
    pub fn set_title(self: &Arc<Self>, id: i64, title: String) -> Result<()> {
        let title = SessionTitle::try_from(title).map_err(anyhow::Error::msg)?;
        self.rename(id, title, Titler::User)
    }

    fn rename(self: &Arc<Self>, id: i64, title: SessionTitle, by: Titler) -> Result<()> {
        ensure!(
            self.summaries.lock().unwrap().row(id)?.parent.is_none(),
            "a child session goes by its name, which can’t change"
        );
        self.request(id, Action::Rename(title, by))
    }

    /// Where session `id`'s tools work.
    fn directory(&self, id: i64) -> Result<String> {
        let list = self.summaries.lock().unwrap();
        Ok(list.row(id)?.directory.clone())
    }

    /// Follow up what `session`, whose ID is `id`, did since its state was `before`. Once it no
    /// longer works, look again at its repository, whose files its turn may have changed. Once its
    /// turn is over, see that it has a title.
    fn follow_up(self: &Arc<Self>, id: i64, before: &State, session: &Session) -> Result<()> {
        let worked = matches!(before, State::Working(_));
        if worked && !matches!(session.state, State::Working(_)) {
            self.repositories.changed(Path::new(&self.directory(id)?));
        }
        if (worked || matches!(before, State::Interrupting(_))) && session.state == State::Ready {
            self.title(id, session);
        }
        Ok(())
    }

    /// The skills for work in `directory`.
    fn skills(&self, directory: &str) -> Skills {
        Skills::new(Path::new(directory), &self.skills)
    }

    /// Whether `plan` only reads the user's own skills, which they installed for agents to read.
    fn reads_skill(&self, directory: &str, plan: &Plan) -> bool {
        !plan.changes() && self.skills(directory).personal(plan.target())
    }

    /// The skills the user can run in `directory`.
    pub fn list_skills(&self, directory: &str) -> Result<Vec<SkillInfo>> {
        self.skills(directory).list()
    }

    /// The user's message of `text` and `images` for work in `directory`, with the instructions of
    /// the skill it runs, if any. Refused if there is no such skill.
    fn user_message(
        &self,
        directory: &str,
        text: String,
        images: Attachments,
    ) -> Result<Message<ImageData>> {
        Ok(Message {
            from: Author::User,
            skill: self.skills(directory).run(&text)?,
            text,
            images: images.into(),
        })
    }

    fn manual(&self, id: i64) -> Result<bool> {
        let list = self.summaries.lock().unwrap();
        Ok(list.row(id)?.mode == ApprovalMode::Manual)
    }

    /// Change when session `id`'s tool calls need approval, from the next call on.
    pub fn set_mode(&self, id: i64, mode: ApprovalMode) -> Result<()> {
        let mut list = self.summaries.lock().unwrap();
        list.row(id)?;
        // Under the lock, so changes are published in the order they are saved.
        self.store.set_mode(id, mode)?;
        list.update(id, |info| info.mode = mode);
        Ok(())
    }

    /// Send `text` from the session whose agent holds `token` to its parent or child `to`.
    pub fn send_from(self: &Arc<Self>, token: &str, to: &str, text: String) -> Result<()> {
        let (id, _) = self.holder(token)?;
        let (to, from) = {
            let list = self.summaries.lock().unwrap();
            let sender = list.row(id)?;
            let mut rows = list.rows.values();
            let to = rows
                .find(|s| s.name == to && (s.parent == Some(id) || sender.parent == Some(s.id)))
                .with_context(|| format!("you have no parent or child named {to}"))?;
            (to.id, Author::Session(sender.name.clone()))
        };
        let message = Message {
            from,
            text,
            images: Vec::new(),
            skill: None,
        };
        self.send(to, &message, false)
    }

    /// End the turn of the child `name` of the session whose agent holds `token`, drop what it
    /// has yet to take from that session, and send it `text`.
    pub fn interrupt_child(
        self: &Arc<Self>,
        token: &str,
        name: &str,
        text: Option<String>,
    ) -> Result<()> {
        let (child, from) = self.child(token, name)?;
        self.request(child, Action::Cancel)?;
        if let Some(text) = text {
            let message = Message {
                from,
                text,
                images: Vec::new(),
                skill: None,
            };
            self.send(child, &message, false)?;
        }
        Ok(())
    }

    /// Archive or unarchive the child `name` of the session whose agent holds `token`.
    pub fn archive_child(&self, token: &str, name: &str, archived: bool) -> Result<()> {
        let (child, _) = self.child(token, name)?;
        self.archive(child, archived).map(|_| ())
    }

    /// Archive session `id` and its children, stopping their idle agents and shell commands, or
    /// unarchive them. Returns their IDs.
    pub fn archive(&self, id: i64, archived: bool) -> Result<Vec<i64>> {
        let family = {
            let mut list = self.summaries.lock().unwrap();
            // Under the lock, so changes are published in the order they are saved.
            let family = self.store.archive(id, archived)?;
            let rows = family.iter().map(|id| {
                let info = list.rows.get_mut(id).expect("every session has a row");
                info.archived = archived;
                ResponseBody::Session {
                    session: info.clone(),
                }
            });
            let rows: Arc<[_]> = rows.collect();
            Watch::publish(&mut list.watchers, &rows);
            family
        };
        for &id in family.iter().filter(|_| archived) {
            self.abandon_processes(id, None);
            self.stop_runs(id);
            let slot = self.slot(id)?;
            let agent = slot.agent.lock().unwrap().clone();
            if let Some(agent) = agent {
                let _ = agent.send(Input::Park);
            }
        }
        Ok(family)
    }

    /// Delete session `id` and its children for good, with the conversations their agents saved,
    /// once their idle agents and shell commands have ended.
    pub fn delete(&self, id: i64) -> Result<()> {
        // So none of them takes work meanwhile.
        let mut family = self.archive(id, true)?;
        // A parent comes before its children, and two deletions lock slots in one order.
        family.sort_unstable();
        let slots = family.iter().map(|&id| self.slot(id));
        let slots = slots.collect::<Result<Vec<_>>>()?;
        let ended = slots.iter().map(|slot| {
            let agent = slot.agent.lock().unwrap();
            slot.ended.wait_while(agent, |agent| agent.is_some())
        });
        let _agents = ended.collect::<Result<Vec<_>, _>>().unwrap();
        for &id in &family {
            self.drop_processes(id);
            self.drop_jobs(id);
            let harness = self.summaries.lock().unwrap().row(id)?.harness.clone();
            // One this build no longer runs has no crate that knows its files.
            if let Ok(harness) = self::harness(&harness) {
                let deleted = harness.delete(&self.home(harness)?, id);
                deleted.with_context(|| format!("deleting the conversation {id}"))?;
            }
        }
        let mut list = self.summaries.lock().unwrap();
        self.store.delete(&family)?;
        for id in &family {
            self.slots.lock().unwrap().remove(id);
            self.stopped.lock().unwrap().remove(id);
            list.rows.remove(id);
        }
        let deleted = ResponseBody::SessionsDeleted { sessions: family };
        Watch::publish(&mut list.watchers, &Arc::from([deleted]));
        Ok(())
    }

    /// The child `name` of the session whose agent holds `token`, and that session as an author.
    fn child(&self, token: &str, name: &str) -> Result<(i64, Author)> {
        let (id, _) = self.holder(token)?;
        let list = self.summaries.lock().unwrap();
        let mut rows = list.rows.values();
        let child = rows
            .find(|s| s.name == name && s.parent == Some(id))
            .with_context(|| format!("you have no child named {name}"))?;
        Ok((child.id, Author::Session(list.row(id)?.name.clone())))
    }

    /// The session whose running agent holds `token`, and the way to it.
    fn holder(&self, token: &str) -> Result<(i64, SyncSender<Input>)> {
        let agents = self.agents.lock().unwrap();
        let mut holders = agents.values().flatten();
        let holder = holders.find(|holder| holder.token == token);
        let holder = holder.context("this agent has been stopped")?;
        Ok((holder.session, holder.input.clone()))
    }

    /// Save session `new` and add it to `list`, reached through `slot`. Returns its first message.
    fn create(&self, list: &mut Summaries, new: &NewSession, slot: &Arc<Slot>) -> Result<Prompt> {
        let (name, first) = self.store.create(new)?;
        self.slots.lock().unwrap().insert(new.id, Arc::clone(slot));
        let started_in = |workspace: &Workspace| workspace.path == new.directory;
        if new.child.is_none() && !list.workspaces.iter().any(started_in) {
            list.set_workspaces(self.store.workspaces()?);
        }
        list.add(SessionInfo {
            id: new.id,
            parent: new.child.map(|(parent, _)| parent),
            name,
            origin: new.directory.into(),
            directory: new.directory.into(),
            harness: new.harness.into(),
            title: String::new(),
            settings: new.settings.to_vec(),
            pending: BTreeMap::new(),
            refused: None,
            context: None,
            archived: false,
            paused: false,
            mode: new.mode,
            asking: false,
            unread: None,
            processes: Vec::new(),
            jobs: Vec::new(),
            state: new.state.summary(),
        });
        Ok(first)
    }

    /// Send session `id` the user's prompt of `text` and `images`, as [`send`](Self::send) does.
    pub fn prompt(
        self: &Arc<Self>,
        id: i64,
        text: String,
        images: Attachments,
        queued: bool,
    ) -> Result<()> {
        let message = self.user_message(&self.directory(id)?, text, images)?;
        self.send(id, &message, queued)
    }

    /// Replace `prompt`, queued for session `id`, by one of `text` and `images`.
    pub fn edit(
        self: &Arc<Self>,
        id: i64,
        prompt: i64,
        text: String,
        images: Attachments,
    ) -> Result<()> {
        let message = self.user_message(&self.directory(id)?, text, images)?;
        self.request(id, Action::Edit(prompt, message))
    }

    /// Save a message for session `id` and have its agent take it, in a turn of its own if
    /// `queued`, starting one if none runs.
    pub fn send(
        self: &Arc<Self>,
        id: i64,
        message: &Message<ImageData>,
        queued: bool,
    ) -> Result<()> {
        let slot = self.slot(id)?;
        let mut agent = slot.agent.lock().unwrap();
        // Under the lock, so a session that is ending finds the message or is gone.
        let (prompt, paused) = self.store.enqueue(id, message, queued)?;
        if let Some(session) = agent.clone() {
            drop(agent);
            let _ = session.send(Input::Prompted);
            return Ok(());
        }
        let started = self.start_agent(&mut agent, id);
        if started.is_err() {
            self.store.withdraw(id, prompt, paused)?;
        }
        started
    }

    /// The newest message to have every word of `text` in each session no other started.
    pub fn search(&self, text: &str) -> Result<Vec<Passage>> {
        self.store.search(text)
    }

    /// The items of session `id`'s conversation that have the phrase `text`, newest first.
    pub fn find(&self, id: i64, text: &str) -> Result<Vec<FoundItem>> {
        self.store.find(id, text)
    }

    /// The contents of image `id` in base64.
    pub fn image(&self, id: &str) -> Result<String> {
        self.store.image(id)
    }

    /// Have session `id`'s agent take what waits for it, starting one if none runs, unless the
    /// session was deleted.
    fn resume(self: &Arc<Self>, id: i64) {
        let Ok(slot) = self.slot(id) else {
            return;
        };
        let mut agent = slot.agent.lock().unwrap();
        if let Some(session) = agent.clone() {
            drop(agent);
            let _ = session.send(Input::Prompted);
            return;
        }
        let started = match self.store.waiting(id) {
            Ok(waiting) if waiting.is_empty() => Ok(()),
            Ok(_) => self.start_agent(&mut agent, id),
            Err(error) => Err(error),
        };
        if let Err(error) = started {
            let failure = format!("{error:#}");
            self.log.line(&format!("session {id}: {failure}"));
            if let Err(error) = self.undelivered(id, &failure) {
                self.log.line(&format!("session {id}: {error:#}"));
            }
        }
    }

    /// Resume session `id` on another thread, so the caller, itself a session, never waits
    /// for another.
    fn wake(self: &Arc<Self>, id: i64) {
        let sessions = Arc::clone(self);
        thread::spawn(move || sessions.resume(id));
    }

    /// Save `session` and any reports it makes, and wake the parent they are for.
    fn save(self: &Arc<Self>, id: i64, session: &mut Session) -> Result<()> {
        // Before the save looks for messages of ended commands, so it misses none that ends now.
        let running = self.awaited_processes(id);
        if let Some(parent) = session.save(|session| self.store.save(id, session, running))? {
            self.wake(parent);
        }
        Ok(())
    }

    pub fn request(self: &Arc<Self>, id: i64, action: Action) -> Result<()> {
        let slot = self.slot(id)?;
        let agent = slot.agent.lock().unwrap();
        let Some(session) = agent.clone() else {
            return match action {
                Action::Configure(setting, value) => {
                    let mut list = self.summaries.lock().unwrap();
                    let info = list.row(id)?;
                    let mut pending = Pending::new(info.pending.clone());
                    pending.choose(&info.settings, setting, value)?;
                    self.store.configure(id, pending.values())?;
                    list.update(id, |info| pending.summarize(info));
                    Ok(())
                }
                Action::Cancel => self.store.recall(id),
                Action::Read(unread) => {
                    let mut list = self.summaries.lock().unwrap();
                    if list.row(id)?.unread.as_ref() == Some(&unread) {
                        self.store.set_unread(id, None)?;
                        list.update(id, |info| info.unread = None);
                    }
                    Ok(())
                }
                Action::Edit(prompt, message) => {
                    self.store.edit(id, prompt, &message)?;
                    self.publish_waiting(id)
                }
                Action::Remove(prompt) => {
                    self.store.remove(id, prompt)?;
                    self.publish_waiting(id)
                }
                Action::Rename(new, by) => {
                    // Under the lock, so changes are published in the order they are saved.
                    let mut list = self.summaries.lock().unwrap();
                    let mut title = self.store.title(id)?;
                    title.change(new, by)?;
                    self.store.set_title(id, &title)?;
                    list.update(id, |info| info.title = title.text);
                    Ok(())
                }
                Action::Interrupt(_) | Action::Answer(..) => bail!(NOT_RUNNING),
            };
        };
        drop(agent);
        let (reply, result) = mpsc::channel();
        session
            .send(Input::Request(action, reply))
            .map_err(|_closed| anyhow!("the agent stopped"))?;
        result.recv().context("the agent stopped")?
    }

    /// Tell those watching session `id`, whose locked slot is empty, what waits for its agent.
    fn publish_waiting(&self, id: i64) -> Result<()> {
        let prompts = self.store.waiting(id)?;
        if let Some(watchers) = self.stopped.lock().unwrap().get_mut(&id) {
            Watch::publish(watchers, &Arc::from([ResponseBody::Waiting { prompts }]));
        }
        Ok(())
    }

    /// How to run `harness` for session `id`, resuming `conversation` if it has
    /// one, with the skills for `directory`, and the token its tool server shows to act for the
    /// session.
    fn agent(
        &self,
        harness: Harness,
        id: i64,
        conversation: Option<&str>,
        directory: &str,
    ) -> Result<(Agent, Launch, String)> {
        let home = self.home(harness)?;
        let token = uuid::Uuid::new_v4().to_string();
        let socket = self.socket.to_str().context("socket path is not UTF-8")?;
        let session = id.to_string();
        let tools = ToolServer {
            program: self.oxd.clone(),
            instructions: mcp::instructions(&session),
            args: vec!["mcp".into(), socket.into(), session, token.clone()],
        };
        let skills = self.skills(directory).prompt()?;
        let (agent, launch) =
            Agent::start(harness, id, conversation, &home, &tools, skills.as_deref());
        Ok((agent, launch, token))
    }

    /// Start an agent for session `id`, whose locked and empty slot is `slot`.
    fn start_agent(self: &Arc<Self>, slot: &mut Option<SyncSender<Input>>, id: i64) -> Result<()> {
        let Stopped {
            setup,
            conversation,
            title,
            context,
            items,
            outputs,
            waiting,
        } = self.store.load(id)?;
        let Setup {
            parent,
            origin,
            directory,
            harness,
            settings,
            pending,
            unread,
            ..
        } = setup;
        let harness = self::harness(&harness)?;
        let (agent, launch, token) =
            self.agent(harness, id, conversation.as_deref(), &directory)?;
        let (tx, rx) = mpsc::sync_channel(4);
        let holder = Holder {
            session: id,
            token,
            input: tx.clone(),
        };
        let mut child = self.spawn(&launch, Path::new(&origin), Some(holder))?;
        let mut conversation = Conversation {
            session: Session::new(
                parent,
                settings,
                Pending::new(pending),
                unread,
                items,
                waiting,
            ),
            agent,
        };
        *slot = Some(tx.clone());
        conversation.session.title = title;
        conversation.session.context = context;
        conversation.session.outputs = outputs;
        conversation.session.watchers =
            self.stopped.lock().unwrap().remove(&id).unwrap_or_default();
        conversation.session.publish();
        self.publish(id, |info| conversation.session.summarize(info));
        // So the next oxd starts the agent for the messages waiting if this one stops first.
        let saved = self.save(id, &mut conversation.session);
        let pipes = saved.and_then(|()| Pipes::open(&mut child, launch.first, tx, rx));
        self.serve(id, harness.name(), conversation, child, pipes);
        Ok(())
    }

    /// Run session `id`'s `conversation` with its agent, the harness named `name`, on a thread
    /// that ends with the agent.
    fn serve(
        self: &Arc<Self>,
        id: i64,
        name: &str,
        mut conversation: Conversation,
        mut child: Child,
        pipes: Result<Pipes>,
    ) {
        let sessions = Arc::clone(self);
        let name = name.to_owned();
        thread::spawn(move || {
            let result =
                pipes.and_then(|pipes| conversation.run(&sessions, id, &name, &mut child, pipes));
            if let Err(error) = result {
                sessions.log.line(&format!("session {id}: {error:#}"));
                conversation.session.closed(Stop::Failed(error.to_string()));
                let _ = child.kill();
                let _ = sessions.reap(&mut child);
            }
            if let Err(error) = sessions.ended(id, &mut conversation.session) {
                sessions.log.line(&format!("session {id}: {error:#}"));
            }
        });
    }

    /// Record that `session`, which has [`closed`](Session::closed), has no agent, and start
    /// another if it has work to begin or, after a failure, tell those the messages waiting
    /// concern. That is saved with the failure, as the next oxd tells nobody.
    fn ended(self: &Arc<Self>, id: i64, session: &mut Session) -> Result<()> {
        let slot = self.slot(id)?;
        let mut agent = slot.agent.lock().unwrap();
        *agent = None;
        // Which waits for the lock, and so for what follows.
        slot.ended.notify_all();
        // The agent may have stopped before the session heard of the last messages.
        let failed = self.store.waiting(id).map(|waiting| session.left(waiting));
        let saved = self.save(id, session);
        session.publish();
        let watchers = mem::take(&mut session.watchers);
        self.stopped.lock().unwrap().insert(id, watchers);
        self.publish(id, |info| session.summarize(info));
        saved?;
        // Not after a failure, which could repeat without end.
        if !failed? && session.upcoming().is_some() {
            drop(agent);
            self.resume(id);
        }
        Ok(())
    }

    /// Tell those it concerns that `failure` kept session `id`, whose slot is locked, from
    /// starting an agent for the messages waiting: its parent by a report, and the user by
    /// marking it unread.
    fn undelivered(self: &Arc<Self>, id: i64, failure: &str) -> Result<()> {
        let waiting = self.store.waiting(id)?;
        let mut list = self.summaries.lock().unwrap();
        let parent = list.row(id)?.parent;
        let (user, report) = undelivered(parent, &waiting, failure);
        if user {
            let unread = uuid::Uuid::new_v4().to_string();
            self.store.set_unread(id, Some(&unread))?;
            list.update(id, |info| info.unread = Some(unread));
        }
        drop(list);
        if let (Some(parent), Some(report)) = (parent, report) {
            self.store.report(id, &report)?;
            self.wake(parent);
        }
        Ok(())
    }
}

/// Leave from the session `input` reaches for its agent to run a tool call, once the user
/// allows any `approval` it needs.
fn permit(input: &SyncSender<Input>, approval: Option<Approval>) -> Result<Permit> {
    let (reply, answer) = mpsc::channel();
    let _ = input.send(Input::Call(approval, reply));
    answer
        .recv()
        .context("your turn ended before this call could run")?
}

/// Have the session `input` reaches record that the call of `caller`, which ran with leave
/// `turn`, did `output`, and return that. Without its agent, whose call it was, none does.
fn record(input: &SyncSender<Input>, turn: &Permit, caller: &Caller, output: Output) -> Output {
    let _ = input.send(Input::Called(
        turn.work,
        caller.call.clone(),
        output.clone(),
    ));
    output
}

impl Pipes {
    /// Send `first` to `child` and what comes of it to `tx`, which `rx` receives from.
    fn open(
        child: &mut Child,
        first: Vec<u8>,
        tx: SyncSender<Input>,
        rx: Receiver<Input>,
    ) -> Result<Self> {
        let mut stdout = child.stdout.take().expect("spawned with piped stdout");
        let output = tx.clone();
        thread::Builder::new().spawn(move || {
            let mut read = || {
                let mut bytes = vec![0; 64 * 1024];
                loop {
                    let n = stdout.read(&mut bytes)?;
                    if n == 0 {
                        return Ok(());
                    }
                    output
                        .send(Input::Output(bytes[..n].to_vec()))
                        .map_err(|_closed| io::ErrorKind::BrokenPipe)?;
                }
            };
            let _ = output.send(Input::Eof(read()));
        })?;
        let mut errors = child.stderr.take().expect("spawned with piped stderr");
        let stderr = thread::Builder::new().spawn(move || {
            let mut tail = Vec::new();
            let mut bytes = [0; STDERR_TAIL];
            while let Ok(n @ 1..) = errors.read(&mut bytes) {
                tail.extend_from_slice(&bytes[..n]);
                tail.drain(..tail.len().saturating_sub(STDERR_TAIL));
            }
            String::from_utf8_lossy(&tail).into_owned()
        })?;
        let mut stdin = child.stdin.take().expect("spawned with piped stdin");
        let (write, commands) = mpsc::channel::<Vec<u8>>();
        thread::Builder::new().spawn(move || {
            for bytes in commands {
                if let Err(error) = stdin.write_all(&bytes) {
                    let _ = tx.send(Input::WriteFailed(error));
                    return;
                }
            }
        })?;
        let _ = write.send(first);
        Ok(Self { write, rx, stderr })
    }
}

fn exit(status: ExitStatus) -> ChildExit {
    match status.code() {
        Some(code) => ChildExit::Code(code),
        None => ChildExit::Signal(status.signal().expect("terminated by a signal")),
    }
}

impl Conversation {
    fn act(&mut self, sessions: &Sessions, id: i64, action: &Action) -> Result<Option<Command>> {
        match action {
            Action::Cancel => {
                sessions.store.recall(id)?;
                self.session.wait(sessions.store.waiting(id)?);
                if let State::Working(work) = self.session.state {
                    // After the turn, so none starts for it later.
                    let command = self.cancel();
                    sessions.abandon_processes(id, Some(work));
                    return Ok(command);
                }
                Ok(None)
            }
            Action::Answer(approval, decision) => {
                let answered = self.session.answer(approval, decision);
                ensure!(answered, "the call no longer waits for approval");
                Ok(None)
            }
            Action::Read(unread) => {
                self.session.read(unread);
                Ok(None)
            }
            Action::Configure(setting, value) => {
                self.session.choose(setting.clone(), value.clone())?;
                Ok(None)
            }
            Action::Edit(prompt, message) => {
                sessions.store.edit(id, *prompt, message)?;
                self.session.wait(sessions.store.waiting(id)?);
                Ok(None)
            }
            Action::Remove(prompt) => {
                sessions.store.remove(id, *prompt)?;
                self.session.wait(sessions.store.waiting(id)?);
                Ok(None)
            }
            Action::Rename(title, by) => {
                self.session.title.change(title.clone(), *by)?;
                Ok(None)
            }
            Action::Interrupt(work) => {
                let command = self.interrupt(*work);
                ensure!(command.is_some(), "the session isn’t doing this work");
                // After the turn, so none starts for it later.
                sessions.abandon_processes(id, Some(*work));
                Ok(command)
            }
        }
    }

    /// Bring the agent of a session that doesn't exist yet to run on the settings chosen for it.
    /// Returns whether it does: if not, it closed a pipe.
    fn begin(&mut self, pipes: &Pipes) -> Result<bool> {
        while self.session.state == State::Starting {
            let command = match pipes.rx.recv()? {
                Input::Output(bytes) => self.feed(&bytes),
                Input::Eof(result) => return Ok(result.map(|()| false)?),
                Input::WriteFailed(_) => return Ok(false),
                _ => unreachable!("nothing reaches an agent before its session exists"),
            };
            if let Some(Command::Write(bytes)) = command {
                let _ = pipes.write.send(bytes);
            }
        }
        if let State::Stopping {
            reason: Stop::Failed(error),
            ..
        } = &self.session.state
        {
            bail!("{error}");
        }
        Ok(true)
    }

    /// Run the session until its agent has exited, the record of which is left to
    /// [`ended`](Sessions::ended).
    fn run(
        &mut self,
        sessions: &Arc<Sessions>,
        id: i64,
        harness: &str,
        child: &mut Child,
        Pipes { write, rx, stderr }: Pipes,
    ) -> Result<()> {
        let mut stderr = Some(stderr);
        let read = |image: &str| sessions.store.image(image);
        loop {
            let before = self.session.shown();
            let state = self.session.state.clone();
            let mut reply = None;
            let command = if let Some(command) = self.deliver(read)? {
                Some(command)
            } else {
                let input = if self.session.state == State::Ready {
                    match rx.recv_timeout(sessions.park_after) {
                        Err(RecvTimeoutError::Timeout) => Input::Park,
                        input => input?,
                    }
                } else {
                    rx.recv()?
                };
                match input {
                    Input::Open(watch, span, reply) => {
                        self.session.watch(&watch, span);
                        let _ = reply.send(());
                        continue;
                    }
                    Input::Request(action, result) => match self.act(sessions, id, &action) {
                        Ok(command) => {
                            reply = Some(result);
                            command
                        }
                        Err(error) => {
                            let _ = result.send(Err(error));
                            continue;
                        }
                    },
                    Input::Call(approval, caller) => {
                        self.session.call(approval, caller);
                        None
                    }
                    Input::Called(work, call, output) => {
                        self.session.called(work, call, output);
                        None
                    }
                    Input::Notify(reply) => {
                        let _ = reply.send(self.session.notify());
                        continue;
                    }
                    Input::Prompted => {
                        self.session.wait(sessions.store.waiting(id)?);
                        self.deliver(read)?
                    }
                    Input::Output(bytes) => self.feed(&bytes),
                    Input::WriteFailed(error) => self
                        .session
                        .fail(format!("writing agent input: {error}"))
                        .then_some(Command::Stop),
                    Input::Eof(result) => {
                        result?;
                        let exit = exit(sessions.reap(child)?);
                        if self.session.state == State::Starting {
                            let stderr = stderr.take().expect("one end of output").join();
                            self.session.fail(format!(
                                "{harness} exited during startup: {exit:?} {}",
                                stderr.unwrap_or_default().trim()
                            ));
                        }
                        self.exited(exit);
                        return Ok(());
                    }
                    Input::Changed if self.session.state != State::Ready => None,
                    Input::Park | Input::Changed => self.park(),
                }
            };
            let summary = self.session.shown() != before;
            let unsaved = self.session.unsaved();
            if summary || !unsaved.items.is_empty() || !unsaved.outputs.is_empty() {
                sessions.save(id, &mut self.session)?;
            }
            self.session.publish();
            if summary {
                sessions.publish(id, |info| self.session.summarize(info));
            }
            sessions.follow_up(id, &state, &self.session)?;
            for usage in self.session.usage.drain(..) {
                match usage {
                    Ok(usage) => sessions.summaries.lock().unwrap().set_usage(usage),
                    Err(error) => (sessions.log).line(&format!("session {id}: usage: {error}")),
                }
            }
            match command {
                Some(Command::Write(bytes)) => {
                    let _ = write.send(bytes);
                }
                Some(Command::Stop) => kill_process(Pid::from_child(child), Signal::TERM)?,
                None => (),
            }
            if let Some(reply) = reply {
                let _ = reply.send(Ok(()));
            }
        }
    }
}

#[test]
fn search_uses_absolute_directories_in_order() {
    let path = search_path(
        OsStr::new(":.:bin:/agent/bin:/usr/bin"),
        Some(Path::new("/home/user")),
    )
    .unwrap();
    assert_eq!(
        path,
        "/agent/bin:/usr/bin:/home/user/.local/bin:/opt/homebrew/bin:/usr/local/bin:/home/user/.cargo/bin"
    );
    let empty = tempfile::tempdir().unwrap();
    find([empty.path().into()].into_iter(), "agent").unwrap_err();
}
