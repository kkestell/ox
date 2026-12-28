//! Reads what changed in Git repositories, by running the user's own `git`. Nothing here changes
//! a repository: what Git has to write on the way goes to a temporary directory.

mod parse;

use std::ffi::{OsStr, OsString};
use std::fs::{self, File};
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};

use anyhow::{Context, Result, bail};
use ox_protocol::{ChangedFile, Checkout, Comparison, Diff, Repository};
use tempfile::TempDir;

use parse::Worktree;

/// How every diff is made, whatever the user's configuration says of the ones they read.
const DIFF: [&str; 6] = [
    "diff",
    "--no-color",
    "--no-ext-diff",
    "--no-textconv",
    "--submodule=short",
    "--find-renames",
];

/// The user's `git`.
#[derive(Clone, Debug)]
pub struct Git {
    /// Where to find it, as `PATH` lists directories.
    path: OsString,
}

/// The branch that work merges into.
struct Base {
    name: String,
    /// The refs that are it, here and at the remote. Work in any of them is merged.
    refs: Vec<String>,
}

/// A temporary place for the objects Git makes while it answers a question.
struct Scratch {
    directory: TempDir,
    /// Where the repository keeps its own.
    objects: PathBuf,
}

impl Scratch {
    fn new(repository: &Path) -> Result<Self> {
        Ok(Self {
            directory: tempfile::tempdir()?,
            objects: repository.join("objects"),
        })
    }

    fn index(&self) -> PathBuf {
        self.directory.path().join("index")
    }

    /// Have `command` write its objects here.
    fn hold<'a>(&self, command: &'a mut Command) -> &'a mut Command {
        command
            .env("GIT_OBJECT_DIRECTORY", self.directory.path())
            .env("GIT_ALTERNATE_OBJECT_DIRECTORIES", &self.objects)
    }
}

/// What `output` says, unless its command failed.
fn text(output: &Output) -> Result<String> {
    if !output.status.success() {
        bail!("{}", String::from_utf8_lossy(&output.stderr).trim());
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

/// The pathspec of the file at `path` from the top of its checkout, and no other.
fn only(path: &str) -> String {
    format!(":(top,literal){path}")
}

impl Git {
    /// The `git` in the first of the directories that `path` lists, as `PATH` does, to have one.
    #[must_use]
    pub fn new(path: OsString) -> Self {
        Self { path }
    }

    /// The command that runs Git with `args` in `directory`.
    fn command(
        &self,
        directory: &Path,
        args: impl IntoIterator<Item = impl AsRef<OsStr>>,
    ) -> Command {
        let mut command = Command::new("git");
        command
            // It would put part of a temporary index in the repository.
            .args(["-c", "core.splitIndex=false"])
            .args(args)
            .current_dir(directory)
            .env("PATH", &self.path)
            // Its messages in English, no refreshed index saved, and no missing object fetched.
            .env("LC_ALL", "C")
            .env("GIT_OPTIONAL_LOCKS", "0")
            .env("GIT_NO_LAZY_FETCH", "1")
            .stdin(Stdio::null());
        command
    }

    fn output(&self, directory: &Path, args: &[&str]) -> Result<Output> {
        let output = self.command(directory, args).output();
        output.context("running git")
    }

    fn read(&self, directory: &Path, args: &[&str]) -> Result<String> {
        let read = self
            .output(directory, args)
            .and_then(|output| text(&output));
        read.with_context(|| format!("git {} in {}", args[0], directory.display()))
    }

    /// What Git answers in one line, or nothing if it says so by exiting with 1.
    fn ask(&self, directory: &Path, args: &[&str]) -> Result<Option<String>> {
        let output = self.output(directory, args)?;
        if output.status.code() == Some(1) {
            return Ok(None);
        }
        Ok(Some(text(&output)?.trim_end().into()))
    }

    /// The Git directory of the repository that `directory` is in, which all its checkouts share,
    /// if it is in one.
    ///
    /// # Errors
    /// If Git can't be run or refuses to read the repository.
    pub fn find(&self, directory: &Path) -> Result<Option<PathBuf>> {
        if !directory.is_dir() {
            return Ok(None);
        }
        let args = ["rev-parse", "--path-format=absolute", "--git-common-dir"];
        let output = self.output(directory, &args)?;
        if String::from_utf8_lossy(&output.stderr).starts_with("fatal: not a git repository") {
            return Ok(None);
        }
        let found = text(&output)?;
        Ok(Some(Path::new(found.trim_end()).canonicalize()?))
    }

    /// The addresses of the remotes of the repository that `directory` is in, if it has any.
    ///
    /// # Errors
    /// If Git can't be run or refuses to read the repository.
    pub fn remotes(&self, directory: &Path) -> Result<Vec<String>> {
        if !directory.is_dir() {
            return Ok(Vec::new());
        }
        let listed = self.ask(directory, &["config", "--get-regexp", r"^remote\..*\.url$"])?;
        let listed = listed.unwrap_or_default();
        let addresses = listed.lines().filter_map(|line| line.split_once(".url "));
        Ok(addresses.map(|(_, address)| address.into()).collect())
    }

    /// The repository with the Git directory `id`, unless it is gone.
    ///
    /// # Errors
    /// If Git can't read it.
    pub fn repository(&self, id: &Path) -> Result<Option<Repository>> {
        if !id.is_dir() {
            return Ok(None);
        }
        let base = self.base(id)?;
        let listed = self.read(id, &["worktree", "list", "--porcelain", "-z"])?;
        let mut checkouts = Vec::new();
        for worktree in parse::worktrees(&listed) {
            // Git lists one until told that its directory is gone.
            let Ok(path) = Path::new(worktree.path).canonicalize() else {
                continue;
            };
            checkouts.push(self.checkout(id, &path, &worktree, base.as_ref())?);
        }
        Ok(Some(Repository {
            id: id.display().to_string(),
            base: base.map(|base| base.name),
            checkouts,
        }))
    }

    fn checkout(
        &self,
        repository: &Path,
        path: &Path,
        worktree: &Worktree,
        base: Option<&Base>,
    ) -> Result<Checkout> {
        let unmerged = match (worktree.commit, base) {
            (Some(commit), Some(base)) => self.unmerged(repository, commit, base)?,
            _ => 0,
        };
        let head = match (worktree.branch, worktree.commit) {
            (Some(branch), _) => branch.into(),
            (None, Some(commit)) => self
                .read(path, &["rev-parse", "--short", commit])?
                .trim_end()
                .into(),
            (None, None) => String::new(),
        };
        Ok(Checkout {
            path: path.display().to_string(),
            head,
            changed: !self.read(path, &["status", "--porcelain"])?.is_empty(),
            unmerged,
        })
    }

    /// The default branch of `repository`: the remote's, or else `main` or `master`.
    fn base(&self, repository: &Path) -> Result<Option<Base>> {
        const REMOTE: &str = "refs/remotes/origin/";
        let head = format!("{REMOTE}HEAD");
        let remote = self.ask(repository, &["symbolic-ref", "--quiet", &head])?;
        let names = match remote.as_deref().and_then(|name| name.strip_prefix(REMOTE)) {
            Some(name) => vec![name],
            None => vec!["main", "master"],
        };
        for name in names {
            let (local, remote) = (format!("refs/heads/{name}"), format!("{REMOTE}{name}"));
            let args = ["for-each-ref", "--format=%(refname)", &local, &remote];
            let found = self.read(repository, &args)?;
            if !found.is_empty() {
                return Ok(Some(Base {
                    name: name.into(),
                    refs: found.lines().map(String::from).collect(),
                }));
            }
        }
        Ok(None)
    }

    /// How many commits up to `commit` are not in `base`, or none if merging them would change
    /// nothing, as after their changes were squashed into it.
    fn unmerged(&self, repository: &Path, commit: &str, base: &Base) -> Result<usize> {
        let mut args = vec!["rev-list", "--count", commit, "--not"];
        args.extend(base.refs.iter().map(String::as_str));
        let count = self.read(repository, &args)?.trim_end().parse()?;
        if count == 0 {
            return Ok(0);
        }
        let scratch = Scratch::new(repository)?;
        for into in &base.refs {
            let args = [
                "merge-tree",
                "--write-tree",
                "--allow-unrelated-histories",
                into,
                commit,
            ];
            let merged = scratch.hold(&mut self.command(repository, args)).output()?;
            // It conflicts.
            if merged.status.code() == Some(1) {
                continue;
            }
            let tree = self.read(repository, &["rev-parse", &format!("{into}^{{tree}}")])?;
            if text(&merged).context("git merge-tree")?.lines().next() == Some(tree.trim_end()) {
                return Ok(0);
            }
        }
        Ok(count)
    }

    /// The files that differ in the checkout that `directory` is in, by path.
    ///
    /// # Errors
    /// If it is in none or Git can't compare it.
    pub fn changes(&self, directory: &Path, comparison: Comparison) -> Result<Vec<ChangedFile>> {
        let format = ["--raw", "--numstat", "-z"];
        parse::files(&self.diff(directory, comparison, &format, &[":/".into()])?)
    }

    /// How the file at `path`, which was at `from` if it moved, differs in the checkout that
    /// `directory` is in.
    ///
    /// # Errors
    /// If it is in none or Git can't compare the file.
    pub fn file(
        &self,
        directory: &Path,
        comparison: Comparison,
        path: &str,
        from: Option<&str>,
    ) -> Result<Diff> {
        let paths: Vec<_> = [Some(path), from].into_iter().flatten().map(only).collect();
        parse::diff(&self.diff(directory, comparison, &["--unified=3"], &paths)?)
    }

    /// The differences in `paths` as `format` has them.
    fn diff(
        &self,
        directory: &Path,
        comparison: Comparison,
        format: &[&str],
        paths: &[String],
    ) -> Result<String> {
        let repository = self.find(directory)?.context("not in a Git repository")?;
        let head = self.ask(directory, &["rev-parse", "--verify", "--quiet", "HEAD"])?;
        let scratch = Scratch::new(&repository)?;
        let mut command = self.command(directory, DIFF);
        match comparison {
            Comparison::Uncommitted => {
                self.stage(directory, &scratch)?;
                scratch
                    .hold(&mut command)
                    .env("GIT_INDEX_FILE", scratch.index());
                let before = match head {
                    Some(head) => head,
                    // Nothing is committed yet.
                    None => self.read(directory, &["hash-object", "-t", "tree", "/dev/null"])?,
                };
                command.args(["--cached", before.trim_end()]);
            }
            Comparison::Branch => {
                let (Some(head), Some(base)) = (head, self.base(&repository)?) else {
                    return Ok(String::new());
                };
                if self.unmerged(&repository, &head, &base)? == 0 {
                    return Ok(String::new());
                }
                let mut args = vec!["merge-base", &head];
                args.extend(base.refs.iter().map(String::as_str));
                let left = self.ask(directory, &args)?;
                let left =
                    left.with_context(|| format!("no history in common with {}", base.name))?;
                command.args([left, head]);
            }
        }
        let output = command.args(format).arg("--").args(paths).output()?;
        text(&output).context("git diff")
    }

    /// Stage every file as it is now in an index of `scratch`, so untracked files compare as any
    /// other does. Git refuses to stage by its path one whose deletion is staged already.
    fn stage(&self, directory: &Path, scratch: &Scratch) -> Result<()> {
        let args = ["rev-parse", "--path-format=absolute", "--git-path", "index"];
        let index = self.read(directory, &args)?;
        let index = Path::new(index.trim_end());
        // There is none before anything is staged.
        if index.exists() {
            let changed = fs::metadata(index)?.modified()?;
            fs::copy(index, scratch.index())?;
            // Git trusts what the index says of a file only if the index is the newer of the two.
            File::options()
                .write(true)
                .open(scratch.index())?
                .set_modified(changed)?;
        }
        let mut add = self.command(directory, ["add", "--all"]);
        let output = scratch
            .hold(&mut add)
            .env("GIT_INDEX_FILE", scratch.index())
            .output()?;
        text(&output).context("git add")?;
        Ok(())
    }
}

#[cfg(test)]
mod tests;
