//! Reads the pull requests that involve the user from GitHub, by running the user's own `gh`,
//! which holds their accounts. Nothing here changes any.

mod news;
mod query;
mod turn;

use std::collections::HashMap;
use std::ffi::OsString;
use std::io::Write;
use std::process::{Command, Stdio};

use anyhow::{Context, Result, bail};
use ox_protocol::{PullRequestGroup, PullRequestUrl};
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};

pub use news::{Happened, Told};
use query::{Details, Overview};

/// Pull requests whose details one query reads. GitHub gives up on a query that takes long.
const BATCH: usize = 10;

/// The user's `gh`.
#[derive(Clone, Debug)]
pub struct GitHub {
    /// Where to find it, as `PATH` lists directories.
    path: OsString,
}

/// One of the user's GitHub accounts, and what was last read as it.
#[derive(Debug)]
pub struct Account {
    login: String,
    /// The details of each pull request by its ID, with the overview they were read for.
    known: HashMap<String, (Overview, Details)>,
}

/// A pull request as one of the user's accounts sees it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Seen {
    /// Its address, which names it.
    pub url: PullRequestUrl,
    /// Its title.
    pub title: String,
    /// The login of the account that opened it.
    pub author: String,
    /// Whose move it is and why, unless it is closed or none of the account's concern.
    pub turn: Option<Turn>,
    /// What happened to it that concerns the account, unless another of the user's opened it.
    pub happened: Option<Happened>,
}

/// What a pull request waits on.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Turn {
    /// The kind of work it is.
    pub group: PullRequestGroup,
    /// Its place among those of the group, the most pressing first.
    rank: u8,
    /// Why, in a few words, unless the group says it all.
    pub reason: Option<String>,
}

/// The addresses of the pull requests that a shell command which `printed` this opened: `gh`
/// prints each on a line of its own.
#[must_use]
pub fn opened(command: &str, printed: &str) -> Vec<PullRequestUrl> {
    if !command.contains("pr create") {
        return Vec::new();
    }
    let lines = printed.lines().map(|line| line.trim().to_owned());
    lines.filter_map(|line| line.try_into().ok()).collect()
}

/// Whether `remote`, as Git has it, is the address of the repository that the pull request at
/// `url` is in. Its host doesn't matter: with SSH it can be an alias for an account's key.
#[must_use]
pub fn is_remote_of(remote: &str, url: &str) -> bool {
    let remote = remote.trim_end_matches('/').trim_end_matches(".git");
    let mut remote = remote.rsplit(['/', ':']);
    let (name, owner) = (remote.next(), remote.next());
    let mut url = url.split('/').skip(3);
    let same = |one: Option<&str>, other: Option<&str>| {
        one.zip(other)
            .is_some_and(|(one, other)| one.eq_ignore_ascii_case(other))
    };
    same(url.next(), owner) && same(url.next(), name)
}

impl GitHub {
    /// The `gh` in the first of the directories that `path` lists, as `PATH` does, to have one.
    #[must_use]
    pub fn new(path: OsString) -> Self {
        Self { path }
    }

    /// Run `gh` with `args`, sending it `input`, as the account with `token` if it is given.
    /// Returns what it printed and, if it failed, why.
    fn run(
        &self,
        args: &[&str],
        input: &str,
        token: Option<&str>,
    ) -> Result<(String, Option<String>)> {
        let mut command = Command::new("gh");
        command
            .args(args)
            .env("PATH", &self.path)
            // Either would hide every account but its own.
            .env_remove("GH_TOKEN")
            .env_remove("GITHUB_TOKEN")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if let Some(token) = token {
            command.env("GH_TOKEN", token);
        }
        let mut child = command
            .spawn()
            .context("running gh, GitHub’s command line")?;
        // Fails if it exits without reading, and then its status tells why.
        let _ = child
            .stdin
            .take()
            .expect("it is piped")
            .write_all(input.as_bytes());
        let output = child.wait_with_output()?;
        let failure = (!output.status.success())
            .then(|| String::from_utf8_lossy(&output.stderr).trim().to_owned());
        Ok((
            String::from_utf8_lossy(&output.stdout).into_owned(),
            failure,
        ))
    }

    /// What `gh` with `args` prints.
    fn read(&self, args: &[&str]) -> Result<String> {
        match self.run(args, "", None)? {
            (printed, None) => Ok(printed),
            (_, Some(failure)) => bail!("{failure}"),
        }
    }

    /// The logins of the accounts signed in to github.com.
    ///
    /// # Errors
    /// If `gh` can't be run.
    pub fn logins(&self) -> Result<Vec<String>> {
        #[derive(Deserialize)]
        struct Status {
            hosts: HashMap<String, Vec<Host>>,
        }
        #[derive(Deserialize)]
        struct Host {
            login: String,
        }
        let printed = self.read(&["auth", "status", "--json", "hosts"])?;
        let mut status: Status = serde_json::from_str(&printed).context("reading gh’s accounts")?;
        let accounts = status.hosts.remove("github.com").unwrap_or_default();
        Ok(accounts.into_iter().map(|account| account.login).collect())
    }

    /// What GitHub answers `query` with `variables`. What the account can't see is null.
    fn query<T: DeserializeOwned>(&self, token: &str, query: &str, variables: &Value) -> Result<T> {
        #[derive(Deserialize)]
        struct Answer<T> {
            data: T,
        }
        let body = json!({"query": query, "variables": variables}).to_string();
        let (printed, failure) =
            self.run(&["api", "graphql", "--input", "-"], &body, Some(token))?;
        // One it can't see fails the command too, but leaves the others.
        match (serde_json::from_str::<Answer<T>>(&printed), failure) {
            (Ok(answer), _) => Ok(answer.data),
            (Err(_), Some(failure)) => bail!("{failure}"),
            (Err(error), None) => Err(error).context("reading GitHub’s answer"),
        }
    }
}

impl Account {
    /// The account with `login`, of which nothing was read.
    #[must_use]
    pub fn new(login: String) -> Self {
        Self {
            login,
            known: HashMap::new(),
        }
    }

    /// Its login.
    #[must_use]
    pub fn login(&self) -> &str {
        &self.login
    }

    /// The open pull requests that involve the account, the most pressing first, and those at the
    /// addresses `followed` that it can see, open or not. `own` has the logins of all the user's
    /// accounts, whose doings are no news.
    ///
    /// # Errors
    /// If the account is signed out or GitHub doesn't answer.
    pub fn read(
        &mut self,
        github: &GitHub,
        own: &[String],
        followed: &[String],
    ) -> Result<Vec<Seen>> {
        let args = [
            "auth",
            "token",
            "--hostname",
            "github.com",
            "--user",
            &self.login,
        ];
        let token = github.read(&args)?;
        let token = token.trim();
        let (query, variables) = query::overviews(followed);
        let found = query::found(github.query(token, &query, &variables)?)?;
        let changed: Vec<_> = (found.pulls.iter())
            .filter(|pull| {
                self.known
                    .get(&pull.id)
                    .is_none_or(|(known, _)| known != *pull)
            })
            .collect();
        for batch in changed.chunks(BATCH) {
            let (query, variables) = query::details(&self.login, batch);
            let mut read: HashMap<String, Option<Details>> =
                github.query(token, &query, &variables)?;
            for (index, &pull) in batch.iter().enumerate() {
                if let Some(details) = read.remove(&format!("p{index}")).flatten() {
                    self.known.insert(pull.id.clone(), (pull.clone(), details));
                }
            }
        }
        self.known
            .retain(|id, _| found.pulls.iter().any(|pull| pull.id == *id));
        let mut seen: Vec<_> = (found.pulls.iter())
            .filter_map(|pull| {
                let (_, details) = self.known.get(&pull.id)?;
                let asked = found.asked(pull.url.as_str());
                Some(turn::see(pull, details, &self.login, own, asked))
            })
            .collect();
        // Stable, so the latest to change comes first among equals.
        seen.sort_by_key(|seen| seen.turn.as_ref().map(|turn| (turn.group, turn.rank)));
        Ok(seen)
    }
}

#[cfg(test)]
mod tests;
