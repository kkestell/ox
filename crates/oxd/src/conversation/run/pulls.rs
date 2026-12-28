//! The user's pull requests on GitHub, and the news of those that agents opened.

use std::collections::{BTreeMap, HashMap};
use std::ffi::OsString;
use std::sync::mpsc::{self, Receiver, SyncSender, TrySendError};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use anyhow::{Context, Result, bail};
use ox_github::{Account, GitHub, Seen, opened};
use ox_protocol::PullRequest;

use super::{Author, Message, Sessions};

/// How long after one look at GitHub the next begins, unless it is asked for sooner.
const INTERVAL: Duration = Duration::from_mins(1);

pub(super) struct Pulls {
    github: GitHub,
    /// Asks for a look, unless one is asked for already.
    ask: SyncSender<()>,
    /// Hears what `ask` sends, until the thread that looks takes it.
    asked: Mutex<Option<Receiver<()>>>,
}

/// What each account last saw, by login.
type Views = BTreeMap<String, View>;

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
            let (mut accounts, mut views) = (HashMap::new(), Views::new());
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
            let saved = self.store.open_pull(id, &url);
            if let Err(error) = saved.and_then(|()| self.refresh_pulls()) {
                self.log.line(&format!("session {id}: {error:#}"));
            }
        }
    }

    /// Look at the pull requests of each account, show them and tell agents the news of theirs.
    /// No account waits for another.
    fn look(
        self: &Arc<Self>,
        accounts: &mut HashMap<String, Account>,
        views: &mut Views,
    ) -> Result<()> {
        let logins = self.pulls.github.logins()?;
        let opened = self.store.pulls()?;
        let followed: Vec<_> = opened.iter().map(|(url, ..)| url.clone()).collect();
        accounts.retain(|login, _| logins.contains(login));
        views.retain(|login, _| logins.contains(login));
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
                let (views, logins, followed) = (&views, &logins, &followed);
                scope.spawn(move || {
                    let read = account.read(&self.pulls.github, logins, followed);
                    let mut views = views.lock().unwrap();
                    let view = views.entry(account.login().into()).or_default();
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
        for (url, session, told) in &opened {
            let views = views.lock().unwrap();
            // Only the account that opened it says what happened.
            let happened = views.iter().find_map(|(login, view)| {
                let seen = view.seen.iter().find(|seen| seen.url == *url)?;
                Some((login.clone(), seen.happened.clone()?))
            });
            drop(views);
            let Some((account, happened)) = happened else {
                continue;
            };
            let Some((text, told)) = happened.since(told) else {
                if happened.ended {
                    self.store.drop_pull(url)?;
                }
                continue;
            };
            let message = Message {
                from: Author::PullRequest {
                    url: url.clone(),
                    account,
                },
                text,
                images: Vec::new(),
                skill: None,
            };
            let told = (!happened.ended).then_some(&told);
            if self.store.tell_pull(*session, url, &message, told)? {
                self.wake(*session);
            }
        }
        Ok(())
    }

    /// Tell the clients what `views` have, and any `problem` beside theirs.
    fn show_pulls(&self, views: &Views, problem: Option<String>) {
        let opened = self.store.pulls().unwrap_or_else(|error| {
            self.log.line(&format!("reading pull requests: {error:#}"));
            Vec::new()
        });
        let mut pulls = Vec::new();
        for (account, view) in views {
            pulls.extend(view.seen.iter().filter_map(|seen| {
                let turn = seen.turn.clone()?;
                let session = opened.iter().find(|(url, ..)| *url == seen.url);
                Some(PullRequest {
                    url: seen.url.clone(),
                    title: seen.title.clone(),
                    author: seen.author.clone(),
                    account: account.clone(),
                    group: turn.group,
                    reason: turn.reason,
                    session: session.map(|&(_, session, _)| session),
                })
            }));
        }
        // Stable, so each account's stay in its order.
        pulls.sort_by_key(|pull| pull.group);
        let problems = views.values().filter_map(|view| view.problem.clone());
        let problems = problem.into_iter().chain(problems).collect();
        self.summaries.lock().unwrap().set_pulls(pulls, problems);
    }
}
