use std::collections::{BTreeMap, HashMap};
use std::env;
use std::ffi::{OsStr, OsString};
use std::fs;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::process::ExitStatusExt;
use std::path::{Path, PathBuf};
use std::process::{self, Child, ExitStatus, Stdio};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender, SyncSender};
use std::sync::{Arc, Mutex, MutexGuard, Weak};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use anyhow::{Context, Result, anyhow, bail, ensure};
use rustix::process::{Pid, Signal, WaitId, WaitIdOptions, kill_process, waitid};
use ur_harness::{Launch, Models};
use ur_protocol::{Paths, ResponseBody, SessionInfo, SessionState};

use super::store::{Stopped, Store};
use super::{Agent, ChildExit, Command, Conversation, Harness, Settings, State, Stop};
use crate::log::Log;
use crate::server::Watch;

/// The prompt that continues work the previous `urd` stopped.
const CONTINUE: &str = "Ur restarted during your work. Continue where you left off.";

/// Bytes of an agent's standard error kept to explain a failed start.
const STDERR_TAIL: usize = 4096;

/// How long a harness has to list its models.
const DISCOVERY: Duration = Duration::from_secs(60);

/// Bytes of output a harness may write while listing its models.
const DISCOVERY_OUTPUT: u64 = 64 << 20;

pub(crate) struct Sessions {
    store: Store,
    /// The harnesses this urd runs, the default first.
    harnesses: Vec<Harness>,
    data: PathBuf,
    park_after: Duration,
    active: Mutex<HashMap<i64, SyncSender<Input>>>,
    /// Agents not yet reaped, by session.
    agents: Mutex<HashMap<i64, Pid>>,
    stopped: Mutex<HashMap<i64, Vec<Weak<Watch>>>>,
    summaries: Mutex<Summaries>,
    /// What each harness offered when first asked, by ID, for as long as urd runs.
    models: Mutex<HashMap<String, Models>>,
    log: Log,
}

struct Summaries {
    rows: BTreeMap<i64, SessionInfo>,
    watchers: Vec<Weak<Watch>>,
}

pub(crate) enum Action {
    Send(String),
    Configure(Settings),
    Interrupt(usize),
    Stop,
    Archive(bool),
}

enum Input {
    Open(Arc<Watch>, Sender<()>),
    Request(Action, Sender<Result<()>>),
    Output(Vec<u8>),
    Eof(io::Result<()>),
    WriteFailed(io::Error),
    Park,
}

fn search_path(path: &OsStr, home: Option<&Path>) -> Result<OsString> {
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

fn find(path: &OsStr, program: &str) -> Result<PathBuf> {
    if Path::new(program).is_absolute() {
        return Ok(program.into());
    }
    env::split_paths(path)
        .map(|dir| dir.join(program))
        .find(|file| {
            file.metadata()
                .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
        })
        .with_context(|| format!("{program} not found on PATH"))
}

/// The command that runs `launch` in `directory`, with piped standard streams.
fn command(launch: &Launch, directory: &Path) -> Result<process::Command> {
    let path = search_path(
        &env::var_os("PATH").unwrap_or_default(),
        env::home_dir().as_deref(),
    )?;
    let mut command = process::Command::new(find(&path, &launch.program)?);
    command
        .args(&launch.args)
        .current_dir(directory)
        .env("PATH", path)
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

impl Sessions {
    pub fn open(
        paths: &Paths,
        harnesses: Vec<Harness>,
        log: Log,
        park_after: Duration,
    ) -> Result<Arc<Self>> {
        let (store, working) = Store::open(&paths.database()).context("opening ur.db")?;
        let name = |id: &str| {
            let harness = harnesses.iter().find(|harness| harness.id() == id);
            harness.map_or(id, Harness::name).to_owned()
        };
        let sessions = Arc::new(Self {
            summaries: Mutex::new(Summaries {
                rows: store.summaries(name)?,
                watchers: Vec::new(),
            }),
            store,
            harnesses,
            data: paths.data().into(),
            park_after,
            active: Mutex::new(HashMap::new()),
            agents: Mutex::new(HashMap::new()),
            stopped: Mutex::new(HashMap::new()),
            models: Mutex::new(HashMap::new()),
            log,
        });
        for id in working {
            if let Err(error) = sessions.request(id, Action::Send(CONTINUE.into())) {
                sessions.log.line(&format!("session {id}: {error:#}"));
            }
        }
        Ok(sessions)
    }

    /// Stops every agent and waits for it to exit, so none still writes a conversation
    /// the next urd resumes. While the guard lives, no agent starts and no exit is
    /// recorded, so the next urd finds their sessions running and marks them interrupted.
    pub fn stop_agents(&self) -> MutexGuard<'_, HashMap<i64, Pid>> {
        let agents = self.agents.lock().unwrap();
        for &pid in agents.values() {
            let _ = kill_process(pid, Signal::TERM);
        }
        // Leave each exit for its thread to reap.
        for &pid in agents.values() {
            let _ = waitid(
                WaitId::Pid(pid),
                WaitIdOptions::EXITED | WaitIdOptions::NOWAIT,
            );
        }
        agents
    }

    fn reap(&self, id: i64, child: &mut Child) -> io::Result<ExitStatus> {
        self.agents.lock().unwrap().remove(&id);
        child.wait()
    }

    pub fn watch(&self, watch: &Arc<Watch>) {
        let mut list = self.summaries.lock().unwrap();
        watch.snapshot(
            list.rows
                .values()
                .map(|row| ResponseBody::Session {
                    session: row.clone(),
                })
                .collect(),
        );
        list.watchers.retain(|w| w.strong_count() > 0);
        list.watchers.push(Arc::downgrade(watch));
    }

    fn publish(&self, id: i64, update: impl FnOnce(&mut SessionInfo)) {
        let mut list = self.summaries.lock().unwrap();
        let info = list.rows.get_mut(&id).expect("every session has a row");
        update(info);
        let row = ResponseBody::Session {
            session: info.clone(),
        };
        Watch::publish(&mut list.watchers, &Arc::from([row]));
    }

    pub fn open_conversation(&self, id: i64, watch: &Arc<Watch>) -> Result<()> {
        loop {
            let active = self.active.lock().unwrap();
            let Some(live) = active.get(&id).cloned() else {
                watch.snapshot(self.store.history(id)?);
                let mut stopped = self.stopped.lock().unwrap();
                let watchers = stopped.entry(id).or_default();
                watchers.retain(|w| w.strong_count() > 0);
                watchers.push(Arc::downgrade(watch));
                return Ok(());
            };
            drop(active);
            let (reply, attached) = mpsc::channel();
            if live.send(Input::Open(Arc::clone(watch), reply)).is_ok() && attached.recv().is_ok() {
                return Ok(());
            }
        }
    }

    /// The harnesses this urd runs, the default first.
    pub fn harnesses(&self) -> &[Harness] {
        &self.harnesses
    }

    /// The harness with ID `id`, which the configuration may no longer list.
    pub fn harness(&self, id: &str) -> Result<&Harness> {
        let harness = self.harnesses.iter().find(|harness| harness.id() == id);
        harness.with_context(|| format!("no agent {id} is configured"))
    }

    pub fn start(&self, directory: &str, harness: &Harness) -> Result<i64> {
        let directory = Path::new(directory);
        ensure!(directory.is_absolute(), "expected an absolute directory");
        let dir = directory.canonicalize()?;
        ensure!(dir.is_dir(), "not a directory");
        let directory = dir.to_str().context("directory is not UTF-8")?;
        let mut list = self.summaries.lock().unwrap();
        let id = self.store.start(directory, harness.id())?;
        let info = SessionInfo {
            id,
            directory: directory.into(),
            harness: harness.name().into(),
            title: String::new(),
            settings: None,
            archived: false,
            state: SessionState::Stopped(Stop::Parked),
        };
        let row = ResponseBody::Session {
            session: info.clone(),
        };
        list.rows.insert(id, info);
        Watch::publish(&mut list.watchers, &Arc::from([row]));
        Ok(id)
    }

    /// Each harness keeps its files in a directory of its own.
    fn home(&self, harness: &Harness) -> Result<PathBuf> {
        let home = self.data.join(harness.id());
        fs::create_dir_all(&home)?;
        Ok(home)
    }

    /// The models `harness` offers, asking it the first time.
    pub fn models(&self, harness: &Harness) -> Result<Models> {
        let mut models = self.models.lock().unwrap();
        if let Some(offered) = models.get(harness.id()) {
            return Ok(offered.clone());
        }
        let offered = self.discover(harness).map_err(|error| {
            anyhow!("Couldn’t list the models of {}: {error:#}", harness.name())
        })?;
        models.insert(harness.id().into(), offered.clone());
        Ok(offered)
    }

    fn discover(&self, harness: &Harness) -> Result<Models> {
        let home = self.home(harness)?;
        let launch = harness.discover(&home);
        let mut child = command(&launch, &home)?.stderr(Stdio::null()).spawn()?;
        let pid = Pid::from_child(&child);
        let (finished, deadline) = mpsc::channel::<()>();
        let watchdog = thread::spawn(move || {
            if deadline.recv_timeout(DISCOVERY) == Err(RecvTimeoutError::Timeout) {
                let _ = kill_process(pid, Signal::KILL);
            }
        });
        let mut stdin = child.stdin.take().expect("spawned with piped stdin");
        let stdout = child.stdout.take().expect("spawned with piped stdout");
        let lines = BufReader::new(stdout.take(DISCOVERY_OUTPUT)).lines();
        let result = stdin
            .write_all(&launch.first)
            .map_err(Into::into)
            .and_then(|()| harness.models(&home, lines, &mut stdin));
        drop(finished);
        watchdog.join().expect("the watchdog does not panic");
        // Not yet reaped, so the PID is still the child's.
        let _ = kill_process(pid, Signal::KILL);
        child.wait()?;
        result
    }

    /// Change the settings of session `id` to ones its harness offers.
    pub fn configure(self: &Arc<Self>, id: i64, settings: Settings) -> Result<()> {
        let harness = self.harness(&self.store.harness(id)?)?;
        ensure!(
            self.models(harness)?.offers(&settings),
            "{} does not offer {} with effort \"{}\"",
            harness.name(),
            settings.model,
            settings.effort
        );
        self.request(id, Action::Configure(settings))
    }

    pub fn request(self: &Arc<Self>, id: i64, action: Action) -> Result<()> {
        let mut active = self.active.lock().unwrap();
        let Some(session) = active.get(&id).cloned() else {
            return match action {
                Action::Send(text) => self.start_agent(&mut active, id, text),
                Action::Configure(settings) => {
                    self.store.configure(id, &settings)?;
                    self.publish(id, |info| info.settings = Some(settings));
                    Ok(())
                }
                Action::Archive(archived) => {
                    self.store.archive(id, archived)?;
                    self.publish(id, |info| info.archived = archived);
                    Ok(())
                }
                Action::Interrupt(_) | Action::Stop => bail!("session is not running"),
            };
        };
        drop(active);
        let (reply, result) = mpsc::channel();
        session
            .send(Input::Request(action, reply))
            .map_err(|_closed| anyhow!("the agent stopped"))?;
        result.recv().context("the agent stopped")?
    }

    fn start_agent(
        self: &Arc<Self>,
        active: &mut HashMap<i64, SyncSender<Input>>,
        id: i64,
        text: String,
    ) -> Result<()> {
        let Stopped {
            directory,
            harness,
            settings,
            conversation,
            items,
        } = self.store.load(id)?;
        let harness = self.harness(&harness)?;
        let home = self.home(harness)?;
        let (agent, launch) = Agent::start(
            harness,
            id,
            conversation.as_deref(),
            Path::new(&directory),
            &home,
            settings.as_ref(),
        );
        let mut command = command(&launch, Path::new(&directory))?;
        let mut child = {
            let mut agents = self.agents.lock().unwrap();
            let child = command.spawn()?;
            agents.insert(id, Pid::from_child(&child));
            child
        };
        let mut conversation = Conversation::start(agent, settings, items);
        let (tx, rx) = mpsc::sync_channel(4);
        active.insert(id, tx.clone());
        conversation.session.watchers =
            self.stopped.lock().unwrap().remove(&id).unwrap_or_default();
        self.publish(id, |info| conversation.session.summarize(info));
        let sessions = Arc::clone(self);
        let name = harness.name().to_owned();
        thread::spawn(move || {
            let start = (&*name, launch.first, text);
            let result = conversation.run(&sessions, id, &mut child, start, (tx, &rx));
            if let Err(error) = result {
                sessions.log.line(&format!("session {id}: {error:#}"));
                conversation.session.closed(Stop::Failed(error.to_string()));
                if let Err(error) = sessions.store.save(id, &mut conversation.session) {
                    sessions.log.line(&format!("session {id}: {error:#}"));
                }
                let _ = child.kill();
                let _ = sessions.reap(id, &mut child);
            }
            conversation.session.publish();
            let mut active = sessions.active.lock().unwrap();
            active.remove(&id);
            let watchers = std::mem::take(&mut conversation.session.watchers);
            sessions.stopped.lock().unwrap().insert(id, watchers);
            drop(active);
            sessions.publish(id, |info| conversation.session.summarize(info));
        });
        Ok(())
    }
}

fn pipes(
    child: &mut Child,
    tx: SyncSender<Input>,
) -> Result<(Sender<Vec<u8>>, JoinHandle<String>)> {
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
    let mut stderr = child.stderr.take().expect("spawned with piped stderr");
    let tail = thread::Builder::new().spawn(move || {
        let mut tail = Vec::new();
        let mut bytes = [0; STDERR_TAIL];
        while let Ok(n @ 1..) = stderr.read(&mut bytes) {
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
    Ok((write, tail))
}

impl Conversation {
    fn run(
        &mut self,
        sessions: &Sessions,
        id: i64,
        child: &mut Child,
        (harness, first, text): (&str, Vec<u8>, String),
        (tx, rx): (SyncSender<Input>, &Receiver<Input>),
    ) -> Result<()> {
        let (write, stderr) = pipes(child, tx)?;
        let mut stderr = Some(stderr);
        let _ = write.send(first);
        let mut held = Some(text);
        // Answered once the agent applies or refuses the settings.
        let mut configuring = None;
        loop {
            let before = self.session.state.clone();
            let settings = self.session.settings.clone();
            let mut reply = None;
            let input = match held.take_if(|_| before == State::Ready) {
                Some(text) => Input::Request(Action::Send(text), mpsc::channel().0),
                None if before == State::Ready => match rx.recv_timeout(sessions.park_after) {
                    Err(RecvTimeoutError::Timeout) => Input::Park,
                    input => input?,
                },
                None => rx.recv()?,
            };
            let command = match input {
                Input::Open(watch, reply) => {
                    self.session.watch(&watch);
                    let _ = reply.send(());
                    continue;
                }
                Input::Request(action, result) => {
                    let configure = matches!(action, Action::Configure(_));
                    let command = match action {
                        Action::Send(text) => self.send(&text),
                        Action::Configure(settings) => self.configure(settings),
                        Action::Interrupt(work) => self.interrupt(work),
                        Action::Stop => self.stop(),
                        Action::Archive(true) => self.archive(),
                        Action::Archive(false) => None,
                    };
                    // A steer writes to the agent without changing the state.
                    if before == self.session.state && command.is_none() {
                        let _ = result.send(Err(anyhow!(
                            "action not available for this session and work"
                        )));
                        continue;
                    }
                    if configure {
                        configuring = Some(result);
                    } else {
                        reply = Some(result);
                    }
                    command
                }
                Input::Output(bytes) => self.feed(&bytes),
                Input::WriteFailed(error) => self
                    .session
                    .stop(Stop::Failed(format!("writing agent input: {error}")))
                    .then_some(Command::Stop),
                Input::Eof(result) => {
                    result?;
                    let status = sessions.reap(id, child)?;
                    let exit = match status.code() {
                        Some(code) => ChildExit::Code(code),
                        None => ChildExit::Signal(status.signal().expect("terminated by a signal")),
                    };
                    if self.session.state == State::Starting {
                        let stderr = stderr.take().expect("one end of output").join();
                        self.session.stop(Stop::Failed(format!(
                            "{harness} exited during startup: {exit:?} {}",
                            stderr.unwrap_or_default().trim()
                        )));
                    }
                    self.exited(exit);
                    None
                }
                Input::Park => self.park(),
            };
            let summary = self.session.state != before || self.session.settings != settings;
            if summary || !self.session.dirty.is_empty() {
                sessions.store.save(id, &mut self.session)?;
            }
            self.session.publish();
            if summary {
                if matches!(self.session.state, State::Stopped(_)) {
                    return Ok(());
                }
                sessions.publish(id, |info| self.session.summarize(info));
            }
            // After the summary, so the requester sees the settings it is told were applied.
            if let Some(outcome) = self.session.configured.take() {
                let reply: Sender<Result<()>> = configuring.take().expect("requested settings");
                let _ = reply.send(outcome.map_err(|error| anyhow!(error)));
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
    find(empty.path().as_os_str(), "agent").unwrap_err();
}
