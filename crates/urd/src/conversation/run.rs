use std::collections::{BTreeMap, HashMap};
use std::env;
use std::ffi::{OsStr, OsString};
use std::io::{self, Read, Write};
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver, Sender, SyncSender};
use std::sync::{Arc, Mutex, RwLock, Weak};
use std::thread;

use anyhow::{Context, Result, bail, ensure};
use ur_hold::{Holder, Starter, Status};
use ur_protocol::{HANDOFF, Item, Paths, ResponseBody, SessionInfo};

use super::session::{Session, bound_model, title};
use super::store::{Snapshot, Store};
use super::{ChildExit, Command, Conversation, End, State, pi};
use crate::log::Log;
use crate::server::Watch;

pub(crate) struct Sessions {
    pub commands: RwLock<()>,
    store: Store,
    holders: PathBuf,
    segment_size: Option<u64>,
    active: Mutex<HashMap<i64, SyncSender<Input>>>,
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
    End,
}

enum Input {
    Open(Arc<Watch>, Sender<()>),
    Request(Action, Sender<Result<()>>),
    Output(Vec<u8>, u64),
    Eof(io::Result<Status>),
    Written,
    WriteFailed(io::Error),
    Pause(Sender<Result<Snapshot>>, Receiver<()>),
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

fn find_pi(path: &OsStr) -> Result<PathBuf> {
    env::split_paths(path)
        .map(|dir| dir.join(pi::PROGRAM))
        .find(|file| {
            file.metadata()
                .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
        })
        .context("Pi not found on PATH")
}

impl Sessions {
    pub fn open(paths: &Paths, log: Log, segment_size: Option<u64>) -> Result<Arc<Self>> {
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
            segment_size,
            active: Mutex::new(HashMap::new()),
            log,
        });
        for mut saved in resume {
            listing.published.retain(|id| id != &saved.holder);
            match Holder::open(&sessions.holders, &saved.holder) {
                Ok(holder) => {
                    sessions.launch(saved.id, holder, saved.conversation, saved.offset, None);
                }
                Err(error) => {
                    sessions
                        .log
                        .line(&format!("holder {}: {error}", saved.holder));
                    saved.conversation.session.closed(End::Lost);
                    sessions
                        .store
                        .save(saved.id, &mut saved.conversation.session)?;
                    sessions.summarize(saved.id, &saved.conversation.session, None);
                }
            }
        }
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

    fn summarize(&self, id: i64, session: &Session, directory: Option<&str>) {
        let mut list = self.summaries.lock().unwrap();
        let info = list.rows.entry(id).or_insert_with(|| SessionInfo {
            id,
            directory: directory.unwrap().into(),
            title: String::new(),
            model: None,
            state: ur_protocol::SessionState::Starting,
        });
        info.state = session.state.summary(session.interruptible);
        if info.model.is_none() {
            info.model.clone_from(&session.model);
            bound_model(&mut info.model);
        }
        if info.title.is_empty()
            && let Some(Item::User(text)) = session.items.last()
        {
            info.title = title(text);
        }
        let row = ResponseBody::Session {
            session: info.clone(),
        };
        Watch::publish(&mut list.watchers, &Arc::from([row]));
    }

    pub fn open_conversation(&self, id: i64, watch: &Arc<Watch>) -> Result<()> {
        let live = self.active.lock().unwrap().get(&id).cloned();
        if let Some(live) = live {
            let (reply, attached) = mpsc::channel();
            if live.send(Input::Open(Arc::clone(watch), reply)).is_ok() && attached.recv().is_ok() {
                return Ok(());
            }
        }
        watch.snapshot(self.store.history(id)?);
        Ok(())
    }

    pub fn prepare(&self, format: u32) -> Result<Vec<Sender<()>>> {
        let active = self.active.lock().unwrap().clone();
        ensure!(
            active.is_empty() || format == HANDOFF,
            "incompatible handoff; end sessions {:?} before installing",
            active.keys()
        );
        let mut paused = Vec::new();
        let mut snapshots = Vec::new();
        for (id, session) in active {
            let (reply, snapshot) = mpsc::channel();
            let (resume, wait) = mpsc::channel();
            session
                .send(Input::Pause(reply, wait))
                .map_err(|_closed| anyhow::anyhow!("session {id} ended; try again"))?;
            let saved = snapshot.recv().context("session ended; try again")??;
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

    pub fn start(self: &Arc<Self>, directory: &str) -> Result<i64> {
        let directory = Path::new(directory);
        ensure!(directory.is_absolute(), "expected an absolute directory");
        let dir = directory.canonicalize()?;
        ensure!(dir.is_dir(), "not a directory");
        let directory = dir.to_str().context("directory is not UTF-8")?;
        let path = search_path(
            &env::var_os("PATH").unwrap_or_default(),
            env::home_dir().as_deref(),
        )?;
        let mut starter = Starter::new(
            env::current_exe()?.with_file_name("ur-hold"),
            &self.holders,
            find_pi(&path)?,
        )
        .args(pi::ARGS.iter().copied())
        .current_dir(&dir)
        .search_path(path);
        if let Some(size) = self.segment_size {
            starter = starter.segment_size(size);
        }
        let mut registered = None;
        let start = starter.start_registered(|holder| {
            registered = Some(
                self.store
                    .start(directory, holder.as_str())
                    .map_err(io::Error::other)?,
            );
            Ok(())
        });
        let (mut conversation, first) = Conversation::start();
        let holder = match start {
            Ok(holder) => holder,
            Err(error) => {
                if let Some(id) = registered {
                    conversation.session.closed(End::Failed(error.to_string()));
                    self.store.save(id, &mut conversation.session)?;
                    self.summarize(id, &conversation.session, Some(directory));
                }
                return Err(error.into());
            }
        };
        let id = registered.expect("registered before launch");
        self.launch(id, holder, conversation, 0, Some((first, directory)));
        Ok(id)
    }

    fn launch(
        self: &Arc<Self>,
        id: i64,
        holder: Holder,
        mut conversation: Conversation,
        offset: u64,
        start: Option<(Command, &str)>,
    ) {
        let (tx, rx) = mpsc::sync_channel(4);
        self.active.lock().unwrap().insert(id, tx.clone());
        self.summarize(id, &conversation.session, start.as_ref().map(|s| s.1));
        let first = start.map(|s| s.0);
        let sessions = Arc::clone(self);
        thread::spawn(move || {
            let result = conversation.run(&sessions, id, &holder, first, offset, (tx, &rx));
            if let Err(error) = result {
                sessions.log.line(&format!("session {id}: {error:#}"));
                let _ = holder.stop();
                conversation.session.closed(End::Failed(error.to_string()));
                if let Err(error) = sessions.store.save(id, &mut conversation.session) {
                    sessions.log.line(&format!("session {id}: {error:#}"));
                }
                conversation.session.publish();
                sessions.summarize(id, &conversation.session, None);
            } else if let Err(error) = holder.remove() {
                sessions
                    .log
                    .line(&format!("session {id}: removing holder: {error}"));
            }
            sessions.active.lock().unwrap().remove(&id);
        });
    }

    pub fn request(&self, id: i64, action: Action) -> Result<()> {
        let session = self
            .active
            .lock()
            .unwrap()
            .get(&id)
            .cloned()
            .context("session is not running")?;
        let (reply, result) = mpsc::channel();
        session
            .send(Input::Request(action, reply))
            .map_err(|_closed| anyhow::anyhow!("session ended"))?;
        result.recv().context("session ended")?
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
            Status::Lost => self.session.closed(End::Lost),
            Status::Exited(record) => {
                if record.input_failed {
                    self.session
                        .end(End::Failed("holder could not forward agent input".into()));
                } else if self.session.state == State::Starting {
                    let stderr = holder.stderr_tail()?;
                    self.session.end(End::Failed(format!(
                        "Pi exited during startup: {:?} {}",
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
        first: Option<Command>,
        mut offset: u64,
        (tx, rx): (SyncSender<Input>, &Receiver<Input>),
    ) -> Result<()> {
        let write = pipes(holder, tx, offset)?;
        let mut pending = 0;
        if let Some(Command::Write(start)) = first {
            pending += 1;
            let _ = write.send(start);
        }
        loop {
            let before = self.session.state.clone();
            let mut reply = None;
            let mut through = None;
            let command = match rx.recv()? {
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
                        Action::End => self.end(),
                    };
                    if before == self.session.state {
                        let _ = result.send(Err(anyhow::anyhow!(
                            "action not available for this session and work"
                        )));
                        continue;
                    }
                    reply = Some(result);
                    command
                }
                Input::Output(bytes, position) => {
                    let command = self.feed(&bytes);
                    if let Some(end) = pi::record_end(&bytes) {
                        through = Some(position - (bytes.len() - end) as u64);
                    }
                    command
                }
                Input::WriteFailed(error) => self
                    .session
                    .end(End::Failed(format!("writing agent input: {error}")))
                    .then_some(Command::Stop),
                Input::Eof(status) => {
                    self.eof(holder, status?)?;
                    None
                }
            };
            if self.session.state != before || !self.session.dirty.is_empty() {
                sessions.store.save(id, &mut self.session)?;
            }
            self.session.publish();
            if self.session.state != before {
                sessions.summarize(id, &self.session, None);
                if matches!(self.session.state, State::Ended(_)) {
                    return Ok(());
                }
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
    find_pi(empty.path().as_os_str()).unwrap_err();
}
