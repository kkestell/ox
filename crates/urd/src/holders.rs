//! Route each published holder to one session or counter drain.

use std::io::Read;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;

use anyhow::{Context, Result, bail, ensure};
use ur_hold::{Holder, Starter, Status};
use ur_protocol::{ChildExit, HolderInfo, HolderStatus, Paths};

use crate::{conversation::Sessions, log::Log};

struct Entry {
    info: HolderInfo,
    version: u64,
    holder: Option<Holder>,
}

struct List {
    entries: Vec<Entry>,
    version: u64,
}

impl List {
    fn index(&self, id: &str) -> Option<usize> {
        self.entries.iter().position(|e| e.info.id == id)
    }
}

pub struct Holders {
    pub sessions: Arc<Sessions>,
    log: Log,
    starter: Starter,
    list: Mutex<List>,
    changed: Condvar,
}

impl Holders {
    pub fn open(paths: &Paths, log: Log, segment_size: Option<u64>) -> Result<Arc<Self>> {
        let exe = std::env::current_exe()?;
        let mut starter = Starter::new(
            exe.with_file_name("ur-hold"),
            paths.holders(),
            exe.with_file_name("ur-ticker"),
        );
        if let Some(size) = segment_size {
            starter = starter.segment_size(size);
        }
        let mut listing = if cfg!(ur_skip_adoption) {
            ur_hold::Listing::default()
        } else {
            ur_hold::list(&paths.holders())?
        };
        let holders = Arc::new(Self {
            sessions: Sessions::open(paths, log.clone(), segment_size, &mut listing)?,
            log,
            starter,
            list: Mutex::new(List {
                entries: Vec::new(),
                version: 0,
            }),
            changed: Condvar::new(),
        });
        holders.adopt(&paths.holders(), listing)?;
        Ok(holders)
    }

    fn adopt(self: &Arc<Self>, dir: &Path, listing: ur_hold::Listing) -> Result<()> {
        for id in &listing.published {
            let result = Holder::open(dir, id)
                .map_err(Into::into)
                .and_then(|holder| self.adopt_holder(holder));
            if let Err(error) = result {
                self.log.line(&format!("holder {id}: {error:#}"));
            }
        }
        for id in listing.starting {
            let holders = Arc::clone(self);
            let dir = dir.to_owned();
            thread::Builder::new().spawn(move || {
                if let Err(error) = holders.resolve_start(&dir, &id) {
                    holders.log.line(&format!("holder {id}: {error:#}"));
                }
            })?;
        }
        Ok(())
    }

    fn resolve_start(self: &Arc<Self>, dir: &Path, id: &ur_hold::Id) -> Result<()> {
        if let Some(holder) = ur_hold::wait_for_start(dir, id)? {
            self.adopt_holder(holder)?;
        }
        Ok(())
    }

    fn adopt_holder(self: &Arc<Self>, holder: Holder) -> Result<()> {
        if !self.sessions.owns(holder.id())? {
            self.track(holder)?;
            return Ok(());
        }
        // No handoff: the previous owner's in-flight input and parser state are unknown.
        let log = self.log.clone();
        thread::Builder::new().spawn(move || {
            let stop = || {
                if holder.is_running()? {
                    if let Err(error) = holder.stop()
                        && holder.is_running()?
                    {
                        return Err(error);
                    }
                    holder.wait_for_release()?;
                }
                holder.remove()
            };
            if let Err(error) = stop() {
                log.line(&format!("holder {}: {error}", holder.id()));
            }
        })?;
        Ok(())
    }

    fn track(self: &Arc<Self>, holder: Holder) -> Result<HolderInfo> {
        let info = HolderInfo {
            id: holder.id().as_str().to_owned(),
            pid: holder.pid(),
            child: holder.child(),
            build: holder.build().to_owned(),
            status: HolderStatus::Running,
        };
        let mut list = self.list.lock().unwrap();
        ensure!(
            list.index(&info.id).is_none(),
            "holder {} is already listed",
            info.id
        );
        list.version += 1;
        let version = list.version;
        list.entries.push(Entry {
            info: info.clone(),
            version,
            holder: Some(holder.clone()),
        });
        // Entries are never removed, so the drain can keep this index.
        let index = list.entries.len() - 1;
        self.changed.notify_all();
        drop(list);
        let holders = Arc::clone(self);
        thread::Builder::new().spawn(move || holders.drain(index, &holder))?;
        Ok(info)
    }

    /// Removes the directory only after a complete read. After a failed one,
    /// the holder stays running until it releases its lock, then is reported lost.
    fn drain(&self, index: usize, holder: &Holder) {
        let id = holder.id();
        match discard_output(holder) {
            Ok(status) => {
                // Cleanup cannot invalidate a verified exit. The next scan can
                // retry either a published holder or an interrupted deletion.
                if let Err(error) = holder.remove() {
                    self.log
                        .line(&format!("holder {id}: removing directory: {error}"));
                }
                self.ended(index, status);
            }
            Err(error) => {
                self.log.line(&format!("holder {id}: {error:#}"));
                match holder.wait_for_release() {
                    Ok(()) => self.ended(index, HolderStatus::Lost),
                    Err(error) => self.log.line(&format!("holder {id}: {error:#}")),
                }
            }
        }
    }

    fn ended(&self, index: usize, status: HolderStatus) {
        let mut list = self.list.lock().unwrap();
        list.version += 1;
        let version = list.version;
        let entry = &mut list.entries[index];
        entry.info.status = status;
        entry.holder = None;
        entry.version = version;
        self.changed.notify_all();
    }

    pub fn start(self: &Arc<Self>, args: &[String]) -> Result<HolderInfo> {
        // An ended holder stays listed after its directory is gone.
        let holder = self.starter.clone().args(args).start_registered(|id| {
            if self.list.lock().unwrap().index(id.as_str()).is_some()
                || self.sessions.owns(id).map_err(std::io::Error::other)?
            {
                return Err(std::io::ErrorKind::AlreadyExists.into());
            }
            Ok(())
        })?;
        self.track(holder)
    }

    pub fn stop(&self, id: &str) -> Result<()> {
        let list = self.list.lock().unwrap();
        let index = list.index(id).with_context(|| format!("no holder {id}"))?;
        let holder = list.entries[index]
            .holder
            .clone()
            .with_context(|| format!("holder {id} is not running"))?;
        drop(list);
        Ok(holder.stop()?)
    }

    pub fn snapshot(&self) -> (Vec<HolderInfo>, u64) {
        let list = self.list.lock().unwrap();
        (
            list.entries.iter().map(|e| e.info.clone()).collect(),
            list.version,
        )
    }

    pub fn changes(&self, seen: u64, closed: &AtomicBool) -> Option<(Vec<HolderInfo>, u64)> {
        let mut list = self.list.lock().unwrap();
        while !closed.load(Ordering::Relaxed) {
            if list.version > seen {
                let entries = list
                    .entries
                    .iter()
                    .filter(|e| e.version > seen)
                    .map(|e| e.info.clone())
                    .collect();
                return Some((entries, list.version));
            }
            list = self.changed.wait(list).unwrap();
        }
        None
    }

    pub fn wake(&self) {
        // Synchronize with the closed check before each wait.
        let _list = self.list.lock().unwrap();
        self.changed.notify_all();
    }
}

/// Reads through the recorded end from the oldest retained segment, removing
/// closed segments as it goes. Nobody stores or displays counter output.
fn discard_output(holder: &Holder) -> Result<HolderStatus> {
    let mut follower = holder.follow(holder.first_retained()?)?;
    let mut bytes = vec![0; 64 * 1024];
    while follower.read(&mut bytes)? > 0 {
        holder.remove_closed_segments(follower.position())?;
    }
    Ok(match holder.status()? {
        Status::Running => bail!("output ended while holder was running"),
        Status::Lost => HolderStatus::Lost,
        Status::Exited(record) => {
            ensure!(
                follower.position() == record.end,
                "drained to byte {}, but exit recorded byte {}",
                follower.position(),
                record.end,
            );
            HolderStatus::Exited {
                exit: match record.exit {
                    ur_hold::ChildExit::Code(n) => ChildExit::Code(n),
                    ur_hold::ChildExit::Signal(n) => ChildExit::Signal(n),
                },
            }
        }
    })
}
