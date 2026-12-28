//! The user's pull requests on GitHub, and the news of those that belong to sessions.

use std::collections::{BTreeMap, HashMap};
use std::ffi::OsString;
use std::path::Path;
use std::sync::mpsc::{self, Receiver, SyncSender, TrySendError};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use anyhow::{Context, Result, bail};
use ox_github::{Account, GitHub, Seen, Told, is_remote_of, opened};
use ox_protocol::PullRequest;

use super::{Author, Message, Sessions, Summaries};

/// How long after one look at GitHub the next begins, unless it is asked for sooner.
const INTERVAL: Duration = Duration::from_mins(1);

pub(super) struct Pulls {
    github: GitHub,
    /// Asks for a look, unless one is asked for already.
    ask: SyncSender<()>,
    /// Hears what `ask` sends, until the thread that looks takes it.
    asked: Mutex<Option<Receiver<()>>>,
}

/// What the latest looks found.
#[derive(Default)]
struct Views {
    /// What each account saw, by login.
    accounts: BTreeMap<String, View>,
    /// The path of each workspace, with the remotes of the repository it is in.
    clones: Vec<(String, Vec<String>)>,
}

#[derive(Default)]
struct View {
    seen: Vec<Seen>,
    /// Why the latest look failed, if it did, which leaves what the one before saw.
    problem: Option<String>,
}

impl Pulls {
    /// Those that the `gh` on `path` reads.
    pub fn new(path: OsString) -> Self {
        let (ask, asked) = mpsc::sync_channel(1);
        Self {
            github: GitHub::new(path),
            ask,
            asked: Mutex::new(Some(asked)),
        }
    }
}

impl Sessions {
    /// Look at GitHub now and then from now on, on a thread of its own. Call this once.
    pub fn follow_pulls(self: &Arc<Self>) -> Result<()> {
        let asked = self.pulls.asked.lock().unwrap().take();
        let asked = asked.context("already following the pull requests")?;
        let sessions = Arc::clone(self);
        thread::Builder::new().spawn(move || {
            let (mut accounts, mut views) = (HashMap::new(), Views::default());
            let mut problem = None;
            loop {
                let failed = sessions.look(&mut accounts, &mut views).err();
                let failed = failed.map(|error| format!("{error:#}"));
                if let Some(failed) = &failed {
                    if problem.as_ref() != Some(failed) {
                        sessions.log.line(&format!("looking at GitHub: {failed}"));
                    }
                    sessions.show_pulls(&views, Some(failed.clone()));
                }
                problem = failed;
                let _ = asked.recv_timeout(INTERVAL);
            }
        })?;
        Ok(())
    }

    /// Look at GitHub soon.
    pub fn refresh_pulls(&self) -> Result<()> {
        match self.pulls.ask.try_send(()) {
            // Full when a look is asked for already.
            Ok(()) | Err(TrySendError::Full(())) => Ok(()),
            Err(TrySendError::Disconnected(())) => bail!("oxd no longer looks at GitHub"),
        }
    }

    /// Give session `id` the pull requests that its `command`, which `printed` this, opened.
    pub(super) fn opened_pulls(&self, id: i64, command: &str, printed: &str) {
        for url in opened(command, printed) {
            match self.store.open_pull(id, &url) {
                Ok(()) => self.linked_pull(id),
                Err(error) => self.log.line(&format!("session {id}: {error:#}")),
            }
        }
    }

    /// Show that a pull request was saved as session `id`'s, and look at it soon.
    pub(super) fn linked_pull(&self, id: i64) {
        let mut list = self.summaries.lock().unwrap();
        let listed = list.pulls.clone();
        let shown = listed.map_or(Ok(()), |(pulls, problems)| {
            self.list_pulls(&mut list, pulls, problems)
        });
        drop(list);
        if let Err(error) = shown.and_then(|()| self.refresh_pulls()) {
            self.log.line(&format!("session {id}: {error:#}"));
        }
    }

    /// Show the clients `pulls`, each with the session it belongs to now, and `problems`.
    fn list_pulls(
        &self,
        list: &mut Summaries,
        mut pulls: Vec<PullRequest>,
        problems: Vec<String>,
    ) -> Result<()> {
        // Read under the lock on the list, so what is shown last has every link.
        let links = self.store.pulls()?;
        for pull in &mut pulls {
            let link = links.iter().find(|(url, ..)| url == pull.url.as_str());
            pull.session = link.map(|&(_, session, _)| session);
        }
        list.set_pulls(pulls, problems);
        Ok(())
    }

    /// The path of each workspace, with the remotes of the repository it is in.
    fn clones(&self) -> Vec<(String, Vec<String>)> {
        let workspaces = self.summaries.lock().unwrap().workspaces.clone();
        let git = self.repositories.git();
        let read = |path: String| {
            let remotes = git.remotes(Path::new(&path)).unwrap_or_else(|error| {
                self.log.line(&format!("reading remotes: {error:#}"));
                Vec::new()
            });
            (path, remotes)
        };
        let paths = workspaces.into_iter().map(|workspace| workspace.path);
        paths.map(read).collect()
    }

    /// Look at the pull requests of each account, show them and tell agents the news of theirs.
    /// No account waits for another.
    fn look(
        self: &Arc<Self>,
        accounts: &mut HashMap<String, Account>,
        views: &mut Views,
    ) -> Result<()> {
        let logins = self.pulls.github.logins()?;
        let followed = self.store.pulls()?;
        let addresses: Vec<_> = followed.iter().map(|(url, ..)| url.clone()).collect();
        accounts.retain(|login, _| logins.contains(login));
        views.accounts.retain(|login, _| logins.contains(login));
        views.clones = self.clones();
        for login in &logins {
            let account = || Account::new(login.clone());
            accounts.entry(login.clone()).or_insert_with(account);
        }
        if logins.is_empty() {
            self.show_pulls(views, None);
        }
        let views = Mutex::new(views);
        thread::scope(|scope| {
            for account in accounts.values_mut() {
                let (views, logins, addresses) = (&views, &logins, &addresses);
                scope.spawn(move || {
                    let read = account.read(&self.pulls.github, logins, addresses);
                    let mut views = views.lock().unwrap();
                    let view = views.accounts.entry(account.login().into()).or_default();
                    match read {
                        Ok(seen) => {
                            *view = View {
                                seen,
                                problem: None,
                            }
                        }
                        Err(error) => {
                            let problem = format!("{}: {error:#}", account.login());
                            if view.problem.as_ref() != Some(&problem) {
                                self.log.line(&format!("looking at GitHub as {problem}"));
                            }
                            view.problem = Some(problem);
                        }
                    }
                    self.show_pulls(&views, None);
                });
            }
        });
        let views = views.into_inner().unwrap();
        for (url, session, told) in &followed {
            // How each account that sees it says it stands.
            let happened = views.accounts.iter().filter_map(|(login, view)| {
                let seen = view.seen.iter().find(|seen| seen.url.as_str() == url)?;
                Some((login, seen.happened.as_ref()?))
            });
            let happened: Vec<_> = happened.collect();
            let Some(told) = told else {
                // The user started its session on it as it is, so none of that is news.
                let known = happened
                    .iter()
                    .fold(Told::default(), |told, (_, happened)| {
                        happened.since(&told).map_or(told, |(_, told)| told)
                    });
                if !happened.is_empty() {
                    self.store.set_told(url, &known)?;
                }
                continue;
            };
            let ended = happened.iter().any(|(_, happened)| happened.ended);
            let mut news = happened.iter();
            let news = news.find_map(|&(login, happened)| Some((login, happened.since(told)?)));
            let Some((account, (text, told))) = news else {
                if ended {
                    self.store.drop_pull(url)?;
                }
                continue;
            };
            let message = Message {
                from: Author::PullRequest {
                    url: url.clone(),
                    account: account.clone(),
                },
                text,
                images: Vec::new(),
                skill: None,
            };
            let told = (!ended).then_some(&told);
            if self.store.tell_pull(*session, url, &message, told)? {
                self.wake(*session);
            }
        }
        Ok(())
    }

    /// Tell the clients what `views` have, and any `problem` beside theirs.
    fn show_pulls(&self, views: &Views, problem: Option<String>) {
        let mut pulls = Vec::new();
        for (account, view) in &views.accounts {
            pulls.extend(view.seen.iter().filter_map(|seen| {
                let turn = seen.turn.clone()?;
                let mut clones = views.clones.iter();
                let workspace = clones.find(|(_, remotes)| {
                    let mut remotes = remotes.iter();
                    remotes.any(|remote| is_remote_of(remote, seen.url.as_str()))
                });
                Some(PullRequest {
                    url: seen.url.clone(),
                    title: seen.title.clone(),
                    author: seen.author.clone(),
                    account: account.clone(),
                    group: turn.group,
                    reason: turn.reason,
                    session: None,
                    workspace: workspace.map(|(path, _)| path.clone()),
                })
            }));
        }
        // Stable, so each account's stay in its order.
        pulls.sort_by_key(|pull| pull.group);
        let problems = views
            .accounts
            .values()
            .filter_map(|view| view.problem.clone());
        let problems = problem.into_iter().chain(problems).collect();
        let mut list = self.summaries.lock().unwrap();
        if let Err(error) = self.list_pulls(&mut list, pulls, problems) {
            self.log
                .line(&format!("listing the pull requests: {error:#}"));
        }
    }
}
