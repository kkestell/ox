//! What clients see of the Git repositories that sessions work in.

use std::collections::{BTreeSet, HashMap};
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, Weak};
use std::thread;

use ox_git::Git;
use ox_protocol::{Repository, ResponseBody};

use crate::log::Log;
use crate::server::Watch;

/// The latest state of each repository. Only a look at one waits for Git, and only for that
/// repository's.
pub(crate) struct Repositories {
    git: Git,
    log: Log,
    state: Mutex<State>,
}

#[derive(Default)]
struct State {
    /// By Git directory.
    known: HashMap<PathBuf, Known>,
    /// How many looks have ended.
    scans: u64,
    watchers: Vec<Weak<Watch>>,
}

#[derive(Default)]
struct Known {
    /// The row that tells of it, once something is known.
    row: Option<ResponseBody>,
    look: Look,
}

/// Whether a thread is looking at a repository.
#[derive(Default, PartialEq)]
enum Look {
    #[default]
    None,
    Underway,
    /// What it reads may have changed since, so another follows.
    Outdated,
}

impl Repositories {
    /// Those that the `git` on `path` reads.
    pub fn new(path: OsString, log: Log) -> Arc<Self> {
        Arc::new(Self {
            git: Git::new(path),
            log,
            state: Mutex::default(),
        })
    }

    pub fn git(&self) -> &Git {
        &self.git
    }

    /// Send `watch` what is known, and every change from then on.
    pub fn watch(&self, watch: &Arc<Watch>) {
        let mut state = self.state.lock().unwrap();
        let rows = state.known.values().filter_map(|known| known.row.clone());
        watch.snapshot(rows.collect());
        state.watchers.retain(|w| w.strong_count() > 0);
        state.watchers.push(Arc::downgrade(watch));
    }

    /// Look again at the repository `directory` is in, whose files an agent may have changed, on
    /// another thread. Without a client to tell, wait for one to ask.
    pub fn changed(self: &Arc<Self>, directory: &Path) {
        let state = self.state.lock().unwrap();
        if state.watchers.iter().all(|w| w.strong_count() == 0) {
            return;
        }
        drop(state);
        let (repositories, directory) = (Arc::clone(self), directory.to_owned());
        thread::spawn(move || repositories.refresh(&[directory]));
    }

    /// Look again at the repositories `directories` are in, and tell the watchers.
    pub fn refresh(&self, directories: &[impl AsRef<Path>]) {
        let mut found = BTreeSet::new();
        for directory in directories {
            match self.git.find(directory.as_ref()) {
                Ok(repository) => found.extend(repository),
                Err(error) => self.log.line(&format!("finding a repository: {error:#}")),
            }
        }
        thread::scope(|scope| {
            for repository in &found {
                scope.spawn(|| self.look(repository));
            }
        });
    }

    /// Look at `repository` until nothing changed it meanwhile, or leave that to the thread that
    /// is looking.
    fn look(&self, repository: &Path) {
        let mut state = self.state.lock().unwrap();
        let known = state.known.entry(repository.into()).or_default();
        if known.look != Look::None {
            known.look = Look::Outdated;
            return;
        }
        loop {
            state.known.entry(repository.into()).or_default().look = Look::Underway;
            drop(state);
            let seen = self.git.repository(repository);
            state = self.state.lock().unwrap();
            match seen {
                Ok(seen) => state.put(repository, seen),
                Err(error) => self.log.line(&format!("reading a repository: {error:#}")),
            }
            let known = state.known.entry(repository.into()).or_default();
            if known.look != Look::Outdated {
                known.look = Look::None;
                return;
            }
        }
    }
}

impl State {
    /// Replace what is known of the repository with the Git directory `id`, which is gone if
    /// nothing was `seen`, and tell the watchers.
    fn put(&mut self, id: &Path, seen: Option<Repository>) {
        self.scans += 1;
        let gone = seen.is_none();
        let row = ResponseBody::Repository {
            repository: seen.unwrap_or_else(|| Repository {
                id: id.display().to_string(),
                base: None,
                checkouts: Vec::new(),
            }),
            scan: self.scans,
        };
        let known = self.known.entry(id.into()).or_default();
        known.row = (!gone).then(|| row.clone());
        Watch::publish(&mut self.watchers, &Arc::from([row]));
    }
}
