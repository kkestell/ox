//! Adopt published directories before serving. Each live holder has one drain;
//! both historical and live subscribers read only committed output.

use std::io::Read;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;

use anyhow::{Context, Result, bail, ensure};
use ur_hold::{Holder, Starter, Status};
use ur_protocol::{ChildExit, ExitRecord, HolderInfo, HolderStatus, Paths};

use crate::{log::Log, store::Store};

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
    fn index(&self, id: &str) -> Result<usize> {
        self.entries
            .iter()
            .position(|e| e.info.id == id)
            .with_context(|| format!("no holder {id}"))
    }
}

pub struct Holders {
    store: Store,
    log: Log,
    starter: Starter,
    // Serialize publication so concurrent starts appear in database order,
    // without holding the list lock across a write.
    publication: Mutex<()>,
    list: Mutex<List>,
    changed: Condvar,
}

impl Holders {
    pub fn open(
        paths: &Paths,
        store: Store,
        log: Log,
        segment_size: Option<u64>,
    ) -> Result<Arc<Self>> {
        let exe = std::env::current_exe()?;
        let mut starter = Starter::new(
            exe.with_file_name("ur-hold"),
            paths.holders(),
            exe.with_file_name("ur-ticker"),
        );
        if let Some(size) = segment_size {
            starter = starter.segment_size(size);
        }
        let entries = store
            .holders()?
            .into_iter()
            .map(|info| Entry {
                info,
                version: 0,
                holder: None,
            })
            .collect();
        let holders = Arc::new(Self {
            store,
            log,
            starter,
            publication: Mutex::new(()),
            list: Mutex::new(List {
                entries,
                version: 0,
            }),
            changed: Condvar::new(),
        });
        holders.adopt(&paths.holders())?;
        Ok(holders)
    }

    fn adopt(self: &Arc<Self>, dir: &Path) -> Result<()> {
        if cfg!(ur_skip_adoption) {
            return Ok(());
        }
        let listing = ur_hold::list(dir)?;
        for id in &listing.published {
            let result = Holder::open(dir, id)
                .map_err(Into::into)
                .and_then(|holder| self.track(holder));
            if let Err(error) = result {
                self.log.line(&format!("holder {id}: {error:#}"));
            }
        }
        for (index, info) in self.snapshot().0.into_iter().enumerate() {
            if info.status == HolderStatus::Running
                && !listing.published.iter().any(|id| id.as_str() == info.id)
            {
                self.store.finish(&info.id, HolderStatus::Lost)?;
                self.ended(index, HolderStatus::Lost);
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
            self.track(holder)?;
        }
        Ok(())
    }

    fn track(self: &Arc<Self>, holder: Holder) -> Result<HolderInfo> {
        let _publication = self.publication.lock().unwrap();
        let id = holder.id().as_str();
        let mut list = self.list.lock().unwrap();
        let index = if let Ok(index) = list.index(id) {
            let entry = &mut list.entries[index];
            if entry.info.status != HolderStatus::Running {
                let info = entry.info.clone();
                drop(list);
                holder.remove()?;
                return Ok(info);
            }
            entry.holder = Some(holder.clone());
            index
        } else {
            drop(list);
            let info = HolderInfo {
                id: id.to_owned(),
                pid: holder.pid(),
                child: holder.child(),
                build: holder.build().to_owned(),
                stored: 0,
                status: HolderStatus::Running,
            };
            self.store.insert(&info)?;
            list = self.list.lock().unwrap();
            list.version += 1;
            let version = list.version;
            list.entries.push(Entry {
                info,
                version,
                holder: Some(holder.clone()),
            });
            self.changed.notify_all();
            list.entries.len() - 1
        };
        // Entries are never removed, so the drain can keep this index.
        let info = list.entries[index].info.clone();
        drop(list);
        let holders = Arc::clone(self);
        let offset = info.stored;
        thread::Builder::new().spawn(move || {
            if let Err(error) = holders.drain(index, &holder, offset) {
                holders
                    .log
                    .line(&format!("holder {}: {error:#}", holder.id()));
            }
        })?;
        Ok(info)
    }

    fn drain(&self, index: usize, holder: &Holder, offset: u64) -> Result<()> {
        let id = holder.id().as_str();
        holder.remove_closed_segments(offset)?;
        let mut follower = holder.follow(offset)?;
        let mut bytes = vec![0; 64 * 1024];
        loop {
            let start = follower.position();
            let n = follower.read(&mut bytes)?;
            if n == 0 {
                break;
            }
            self.store.append(id, start, &bytes[..n])?;
            self.list.lock().unwrap().entries[index].info.stored = follower.position();
            self.changed.notify_all();
            holder.remove_closed_segments(follower.position())?;
        }
        let status = match holder.status()? {
            Status::Running => bail!("output ended while holder was running"),
            Status::Lost => HolderStatus::Lost,
            Status::Exited(record) => {
                let exit = match record.exit {
                    ur_hold::ChildExit::Code(n) => ChildExit::Code(n),
                    ur_hold::ChildExit::Signal(n) => ChildExit::Signal(n),
                };
                HolderStatus::Exited {
                    exit: ExitRecord {
                        exit,
                        end: record.end,
                    },
                }
            }
        };
        self.store.finish(id, status)?;
        let removed = holder.remove();
        self.ended(index, status);
        Ok(removed?)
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
        // An ended holder keeps its ID in SQLite after its directory is gone.
        let holder = self.starter.clone().args(args).start_excluding(|id| {
            self.list
                .lock()
                .unwrap()
                .entries
                .iter()
                .any(|entry| entry.info.id == id.as_str())
        })?;
        self.track(holder)
    }

    pub fn stop(&self, id: &str) -> Result<()> {
        let list = self.list.lock().unwrap();
        let holder = list.entries[list.index(id)?]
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

    pub fn subscribe(&self, id: &str, offset: u64) -> Result<()> {
        let list = self.list.lock().unwrap();
        let stored = list.entries[list.index(id)?].info.stored;
        ensure!(
            offset <= stored,
            "offset {offset} past stored offset {stored}"
        );
        Ok(())
    }

    pub fn next_output(
        &self,
        id: &str,
        position: u64,
        closed: &AtomicBool,
    ) -> Result<Option<Vec<u8>>> {
        let mut list = self.list.lock().unwrap();
        let index = list.index(id)?;
        while !closed.load(Ordering::Relaxed) {
            let info = &list.entries[index].info;
            if info.stored > position {
                drop(list);
                let bytes = self
                    .store
                    .read(id, position)?
                    .context("missing stored output")?;
                return Ok(Some(bytes));
            }
            if info.status != HolderStatus::Running {
                break;
            }
            list = self.changed.wait(list).unwrap();
        }
        Ok(None)
    }

    pub fn wake(&self) {
        // Synchronize with the closed check before each wait.
        let _list = self.list.lock().unwrap();
        self.changed.notify_all();
    }

    pub fn close(&self) -> Result<()> {
        self.store.close()
    }
}
