use std::collections::HashMap;
use std::env;
use std::ffi::{OsStr, OsString};
use std::io::{self, Read, Write};
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver, Sender, SyncSender};
use std::sync::{Arc, Mutex};
use std::thread;

use anyhow::{Context, Result, bail, ensure};
use ur_hold::{Holder, Starter, Status};
use ur_protocol::Paths;

use super::store::Store;
use super::{ChildExit, Command, Conversation, End, State, pi};
use crate::log::Log;

pub(crate) struct Sessions {
    store: Store,
    holders: PathBuf,
    segment_size: Option<u64>,
    active: Mutex<HashMap<i64, SyncSender<Input>>>,
    log: Log,
}

pub(crate) enum Action {
    Send(String),
    Interrupt(usize),
    End,
}

enum Input {
    Request(Action, Sender<Result<()>>),
    Output(Vec<u8>, u64),
    Eof(io::Result<Status>),
    WriteFailed(io::Error),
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
        .map(|dir| dir.join("pi"))
        .find(|file| {
            file.metadata()
                .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
        })
        .context("Pi not found on PATH")
}

impl Sessions {
    pub fn open(paths: &Paths, log: Log, segment_size: Option<u64>) -> Result<Arc<Self>> {
        Ok(Arc::new(Self {
            store: Store::open(&paths.database()).context("opening ur.db")?,
            holders: paths.holders(),
            segment_size,
            active: Mutex::new(HashMap::new()),
            log,
        }))
    }

    pub fn owns(&self, id: &ur_hold::Id) -> Result<bool> {
        self.store.owns(id.as_str())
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
                }
                return Err(error.into());
            }
        };
        let id = registered.expect("registered before launch");
        let (tx, rx) = mpsc::sync_channel(4);
        self.active.lock().unwrap().insert(id, tx.clone());
        let sessions = Arc::clone(self);
        thread::spawn(move || {
            let result = conversation.run(&sessions.store, id, &holder, first, tx, &rx);
            sessions.active.lock().unwrap().remove(&id);
            if let Err(error) = result {
                sessions.log.line(&format!("session {id}: {error:#}"));
                let _ = holder.stop();
                conversation.session.closed(End::Failed(error.to_string()));
                if let Err(error) = sessions.store.save(id, &mut conversation.session) {
                    sessions.log.line(&format!("session {id}: {error:#}"));
                }
            } else if let Err(error) = holder.remove() {
                sessions
                    .log
                    .line(&format!("session {id}: removing holder: {error}"));
            }
        });
        Ok(id)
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

fn pipes(holder: &Holder, tx: SyncSender<Input>) -> Result<Sender<Vec<u8>>> {
    let source = holder.clone();
    let output = tx.clone();
    thread::Builder::new().spawn(move || {
        let read = || {
            let mut reader = source.follow(0)?;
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
            let mut stream = target.input()?;
            for bytes in commands {
                stream.write_all(&bytes)?;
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
    fn run(
        &mut self,
        store: &Store,
        id: i64,
        holder: &Holder,
        first: Command,
        tx: SyncSender<Input>,
        rx: &Receiver<Input>,
    ) -> Result<()> {
        let write = pipes(holder, tx)?;
        let Command::Write(start) = first else {
            unreachable!()
        };
        let _ = write.send(start);
        loop {
            let before = self.session.state.clone();
            let mut reply = None;
            let mut through = None;
            let command = match rx.recv()? {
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
                    if let Some(lf) = bytes.iter().rposition(|&b| b == b'\n') {
                        through = Some(position - (bytes.len() - lf - 1) as u64);
                    }
                    command
                }
                Input::WriteFailed(error) => self
                    .session
                    .end(End::Failed(format!("writing agent input: {error}")))
                    .then_some(Command::Stop),
                Input::Eof(status) => {
                    match status? {
                        Status::Running => bail!("holder still running at EOF"),
                        Status::Lost => self.session.closed(End::Lost),
                        Status::Exited(record) => {
                            if record.input_failed {
                                self.session.end(End::Failed(
                                    "holder could not forward agent input".into(),
                                ));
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
                    return store.save(id, &mut self.session);
                }
            };
            if self.session.state != before || !self.session.dirty.is_empty() {
                store.save(id, &mut self.session)?;
            }
            match command {
                Some(Command::Write(bytes)) => {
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
