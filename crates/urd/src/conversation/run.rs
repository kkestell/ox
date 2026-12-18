use std::collections::{BTreeMap, HashMap};
use std::env;
use std::ffi::{OsStr, OsString};
use std::fs;
use std::io::{self, Read, Write};
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender, SyncSender};
use std::sync::{Arc, Mutex, RwLock, Weak};
use std::thread;
use std::time::Duration;

use anyhow::{Context, Result, anyhow, bail, ensure};
use ur_hold::{Holder, Starter, Status};
use ur_protocol::{HANDOFF, Paths, ResponseBody, SessionInfo, SessionState};

use super::store::{Snapshot, Stopped, Store};
use super::{Agent, ChildExit, Command, Conversation, Harness, State, Stop};
use crate::log::Log;
use crate::server::Watch;

pub(crate) struct Sessions {
    pub commands: RwLock<()>,
    store: Store,
    holders: PathBuf,
    data: PathBuf,
    segment_size: Option<u64>,
    park_after: Duration,
    active: Mutex<HashMap<i64, SyncSender<Input>>>,
    stopped: Mutex<HashMap<i64, Vec<Weak<Watch>>>>,
    summaries: Mutex<Summaries>,
    log: Log,
}

struct Summaries {
    rows: BTreeMap<i64, SessionInfo>,
    watchers: Vec<Weak<Watch>>,
}

pub(crate) enum Action {
    Send(String),
    Interrupt(usize),
    Stop,
    Archive(bool),
}

enum Input {
    Open(Arc<Watch>, Sender<()>),
    Request(Action, Sender<Result<()>>),
    Output(Vec<u8>, u64),
    Eof(io::Result<Status>),
    Written,
    WriteFailed(io::Error),
    Pause(Sender<Result<Snapshot>>, Receiver<()>),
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
    env::split_paths(path)
        .map(|dir| dir.join(program))
        .find(|file| {
            file.metadata()
                .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
        })
        .with_context(|| format!("{program} not found on PATH"))
}

impl Sessions {
    pub fn open(
        paths: &Paths,
        log: Log,
        segment_size: Option<u64>,
        park_after: Duration,
    ) -> Result<Arc<Self>> {
        let mut listing = ur_hold::list(&paths.holders())?;
        let (store, resume) = Store::open(&paths.database()).context("opening ur.db")?;
        let sessions = Arc::new(Self {
            commands: RwLock::new(()),
            summaries: Mutex::new(Summaries {
                rows: store.summaries()?,
                watchers: Vec::new(),
            }),
            store,
            holders: paths.holders(),
            data: paths.data().into(),
            segment_size,
            park_after,
            active: Mutex::new(HashMap::new()),
            stopped: Mutex::new(HashMap::new()),
            log,
        });
        let mut active = sessions.active.lock().unwrap();
        for mut saved in resume {
            listing.published.retain(|id| id != &saved.holder);
            match Holder::open(&sessions.holders, &saved.holder) {
                Ok(holder) => {
                    let (id, conversation) = (saved.id, saved.conversation);
                    sessions.launch(&mut active, id, holder, conversation, saved.offset, None);
                }
                Err(error) => {
                    sessions
                        .log
                        .line(&format!("holder {}: {error}", saved.holder));
                    let session = &mut saved.conversation.session;
                    session.closed(Stop::Lost);
                    sessions.store.save(saved.id, session)?;
                    sessions.publish(saved.id, |info| session.summarize(info));
                }
            }
        }
        drop(active);
        // No handoff: the previous owner's in-flight input and parser state are unknown.
        for id in listing.published.into_iter().chain(listing.starting) {
            let (dir, log) = (sessions.holders.clone(), sessions.log.clone());
            thread::Builder::new().spawn(move || {
                let stop = |holder: Holder| {
                    if holder.is_running()? {
                        if let Err(error) = holder.stop()
                            && holder.is_running()?
                        {
                            return Err(error);
                        }
                        holder.wait_for_release()?;
                    }
                    // Following the output checks the exit record against it.
                    holder.follow(holder.first_retained()?)?;
                    holder.remove()
                };
                let result = ur_hold::wait_for_start(&dir, &id);
                if let Err(error) = result.and_then(|holder| holder.map_or(Ok(()), stop)) {
                    log.line(&format!("holder {id}: {error}"));
                }
            })?;
        }
        Ok(sessions)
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

    pub fn prepare(&self, format: u32) -> Result<Vec<Sender<()>>> {
        let active = self.active.lock().unwrap().clone();
        ensure!(
            active.is_empty() || format == HANDOFF,
            "incompatible handoff; stop sessions {:?} before installing",
            active.keys()
        );
        let mut paused = Vec::new();
        let mut snapshots = Vec::new();
        for (id, session) in active {
            let (reply, snapshot) = mpsc::channel();
            let (resume, wait) = mpsc::channel();
            session
                .send(Input::Pause(reply, wait))
                .map_err(|_closed| anyhow!("session {id} stopped; try again"))?;
            let saved = snapshot.recv().context("session stopped; try again")??;
            snapshots.push((id, saved));
            paused.push(resume);
        }
        self.store.prepare(snapshots)?;
        Ok(paused)
    }

    pub fn resume(&self, paused: Vec<Sender<()>>) {
        if let Err(error) = self.store.discard() {
            self.log.line(&format!("cannot discard handoff: {error:#}"));
            std::process::exit(1);
        }
        drop(paused);
    }

    pub fn start(&self, directory: &str, harness: Harness) -> Result<i64> {
        let directory = Path::new(directory);
        ensure!(directory.is_absolute(), "expected an absolute directory");
        let dir = directory.canonicalize()?;
        ensure!(dir.is_dir(), "not a directory");
        let directory = dir.to_str().context("directory is not UTF-8")?;
        let mut list = self.summaries.lock().unwrap();
        let id = self.store.start(directory, harness)?;
        let info = SessionInfo {
            id,
            directory: directory.into(),
            harness: harness.name().into(),
            title: String::new(),
            model: None,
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

    fn launch(
        self: &Arc<Self>,
        active: &mut HashMap<i64, SyncSender<Input>>,
        id: i64,
        holder: Holder,
        mut conversation: Conversation,
        offset: u64,
        start: Option<(Command, String)>,
    ) {
        let (tx, rx) = mpsc::sync_channel(4);
        active.insert(id, tx.clone());
        conversation.session.watchers =
            self.stopped.lock().unwrap().remove(&id).unwrap_or_default();
        self.publish(id, |info| conversation.session.summarize(info));
        let sessions = Arc::clone(self);
        thread::spawn(move || {
            let result = conversation.run(&sessions, id, &holder, start, offset, (tx, &rx));
            let stopped = match result {
                Ok(()) => Ok(()),
                Err(error) => {
                    sessions.log.line(&format!("session {id}: {error:#}"));
                    conversation.session.closed(Stop::Failed(error.to_string()));
                    if let Err(error) = sessions.store.save(id, &mut conversation.session) {
                        sessions.log.line(&format!("session {id}: {error:#}"));
                    }
                    holder.stop().or_else(|error| {
                        if holder.is_running()? {
                            Err(error)
                        } else {
                            Ok(())
                        }
                    })
                }
            };
            let removed = stopped.and_then(|()| {
                if conversation.session.state == State::Stopped(Stop::Lost) {
                    return Ok(());
                }
                holder.wait_for_release()?;
                holder.remove()
            });
            if let Err(error) = removed {
                sessions
                    .log
                    .line(&format!("session {id}: removing holder: {error}"));
            }
            conversation.session.publish();
            let mut active = sessions.active.lock().unwrap();
            active.remove(&id);
            let watchers = std::mem::take(&mut conversation.session.watchers);
            sessions.stopped.lock().unwrap().insert(id, watchers);
            drop(active);
            sessions.publish(id, |info| conversation.session.summarize(info));
        });
    }

    pub fn request(self: &Arc<Self>, id: i64, action: Action) -> Result<()> {
        let mut active = self.active.lock().unwrap();
        let Some(session) = active.get(&id).cloned() else {
            return match action {
                Action::Send(text) => self.start_agent(&mut active, id, text),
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
            holder,
            model,
            saved,
            items,
        } = self.store.load(id)?;
        ensure!(
            holder.is_none_or(|holder| !self.holders.join(holder).exists()),
            "the previous agent of session {id} has not exited; try again"
        );
        let path = search_path(
            &env::var_os("PATH").unwrap_or_default(),
            env::home_dir().as_deref(),
        )?;
        let ur_hold = env::current_exe()?.with_file_name("ur-hold");
        // Each harness keeps its files in a directory of its own.
        let home = self.data.join(harness.id());
        fs::create_dir_all(&home)?;
        let (agent, launch) = Agent::start(harness, id, saved, &home);
        let starter = Starter::new(ur_hold, &self.holders, find(&path, launch.program)?)
            .args(launch.args)
            .current_dir(directory)
            .env("PATH", path);
        let mut starter =
            launch
                .env
                .into_iter()
                .fold(starter, |starter, (key, value)| match value {
                    Some(value) => starter.env(key, value),
                    None => starter.env_remove(key),
                });
        if let Some(size) = self.segment_size {
            starter = starter.segment_size(size);
        }
        let mut registered = false;
        let start = starter.start_registered(|holder| {
            self.store
                .set_holder(id, holder.as_str())
                .map_err(io::Error::other)?;
            registered = true;
            Ok(())
        });
        let mut conversation = Conversation::start(agent, model, items);
        let holder = match start {
            Ok(holder) => holder,
            Err(error) => {
                if registered {
                    conversation.session.closed(Stop::Failed(error.to_string()));
                    self.store.save(id, &mut conversation.session)?;
                    self.publish(id, |info| conversation.session.summarize(info));
                }
                return Err(error.into());
            }
        };
        self.launch(
            active,
            id,
            holder,
            conversation,
            0,
            Some((Command::Write(launch.first), text)),
        );
        Ok(())
    }
}

fn pipes(holder: &Holder, tx: SyncSender<Input>, offset: u64) -> Result<Sender<Vec<u8>>> {
    let source = holder.clone();
    let output = tx.clone();
    thread::Builder::new().spawn(move || {
        let read = || {
            let mut reader = source.follow(offset)?;
            let mut bytes = vec![0; 64 * 1024];
            loop {
                let n = reader.read(&mut bytes)?;
                if n == 0 {
                    return source.status();
                }
                output
                    .send(Input::Output(bytes[..n].to_vec(), reader.position()))
                    .map_err(|_closed| io::ErrorKind::BrokenPipe)?;
            }
        };
        let _ = output.send(Input::Eof(read()));
    })?;
    let (write, commands) = mpsc::channel::<Vec<u8>>();
    let target = holder.clone();
    thread::Builder::new().spawn(move || {
        let send = || {
            let Ok(first) = commands.recv() else {
                return Ok(());
            };
            let mut stream = target.input()?;
            for bytes in std::iter::once(first).chain(commands) {
                stream.write_all(&bytes)?;
                if tx.send(Input::Written).is_err() {
                    break;
                }
            }
            Ok(())
        };
        if let Err(error) = send() {
            let _ = tx.send(Input::WriteFailed(error));
        }
    })?;
    Ok(write)
}

impl Conversation {
    fn eof(&mut self, holder: &Holder, status: Status) -> Result<()> {
        match status {
            Status::Running => bail!("holder still running at EOF"),
            Status::Lost => self.session.closed(Stop::Lost),
            Status::Exited(record) => {
                if record.input_failed {
                    self.session
                        .stop(Stop::Failed("holder could not forward agent input".into()));
                } else if self.session.state == State::Starting {
                    let stderr = holder.stderr_tail()?;
                    self.session.stop(Stop::Failed(format!(
                        "{} exited during startup: {:?} {}",
                        self.agent.harness().name(),
                        record.exit,
                        stderr.trim()
                    )));
                }
                self.exited(match record.exit {
                    ur_hold::ChildExit::Code(n) => ChildExit::Code(n),
                    ur_hold::ChildExit::Signal(n) => ChildExit::Signal(n),
                });
            }
        }
        Ok(())
    }

    fn run(
        &mut self,
        sessions: &Sessions,
        id: i64,
        holder: &Holder,
        start: Option<(Command, String)>,
        mut offset: u64,
        (tx, rx): (SyncSender<Input>, &Receiver<Input>),
    ) -> Result<()> {
        let write = pipes(holder, tx, offset)?;
        let mut pending = 0;
        let mut held = None;
        if let Some((Command::Write(first), text)) = start {
            pending += 1;
            let _ = write.send(first);
            held = Some(text);
        }
        loop {
            let before = self.session.state.clone();
            let (mut reply, mut through) = (None, None);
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
                Input::Written => {
                    pending -= 1;
                    continue;
                }
                Input::Pause(reply, wait) => {
                    let _ = reply.send(self.snapshot(id, offset, pending));
                    let _ = wait.recv();
                    continue;
                }
                Input::Request(action, result) => {
                    let command = match action {
                        Action::Send(text) => self.send(&text),
                        Action::Interrupt(work) => self.interrupt(work),
                        Action::Stop => self.stop(),
                        Action::Archive(true) => self.archive(),
                        Action::Archive(false) => None,
                    };
                    if before == self.session.state {
                        let _ = result.send(Err(anyhow!(
                            "action not available for this session and work"
                        )));
                        continue;
                    }
                    reply = Some(result);
                    command
                }
                Input::Output(bytes, position) => {
                    let command = self.feed(&bytes);
                    // Offset just past the last complete record in this read.
                    if let Some(end) = bytes.iter().rposition(|&b| b == b'\n').map(|i| i + 1) {
                        through = Some(position - (bytes.len() - end) as u64);
                    }
                    command
                }
                Input::WriteFailed(error) => self
                    .session
                    .stop(Stop::Failed(format!("writing agent input: {error}")))
                    .then_some(Command::Stop),
                Input::Eof(status) => {
                    self.eof(holder, status?)?;
                    None
                }
                Input::Park => self.park(),
            };
            if self.session.state != before || !self.session.dirty.is_empty() {
                sessions.store.save(id, &mut self.session)?;
            }
            self.session.publish();
            if self.session.state != before {
                if matches!(self.session.state, State::Stopped(_)) {
                    return Ok(());
                }
                sessions.publish(id, |info| self.session.summarize(info));
            }
            match command {
                Some(Command::Write(bytes)) => {
                    pending += 1;
                    let _ = write.send(bytes);
                }
                Some(Command::Stop) => {
                    if let Err(error) = holder.stop()
                        && holder.is_running()?
                    {
                        return Err(error.into());
                    }
                }
                None => (),
            }
            if let Some(reply) = reply {
                let _ = reply.send(Ok(()));
            }
            if let Some(through) = through {
                offset = through;
                holder.remove_closed_segments(through)?;
            }
        }
    }
}

#[test]
fn pi_search_uses_absolute_directories_in_order() {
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
    find(empty.path().as_os_str(), "pi").unwrap_err();
}
