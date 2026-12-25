//! What Git says of the directories sessions work in.

use serde::{Deserialize, Serialize};

/// A request about Git repositories. None changes one.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "request", rename_all = "snake_case")]
pub enum GitRequest {
    /// Send what is known of each repository and then every change. `urd` looks at one when a
    /// client asks and after an agent may have changed its files.
    Watch,
    /// Look again at the repositories these directories are in. `Accepted` once their state is
    /// sent to those watching.
    Refresh {
        /// The directories. One that is in no repository is passed over.
        directories: Vec<String>,
    },
    /// List the files that differ in a checkout.
    ListChanges {
        /// A directory in the checkout.
        directory: String,
        /// What to compare it with.
        comparison: Comparison,
    },
    /// Read how one of those files differs.
    ReadDiff {
        /// A directory in the checkout.
        directory: String,
        /// What to compare it with.
        comparison: Comparison,
        /// The file's path, from the top of the checkout.
        path: String,
        /// The path it had before, if it moved.
        from: Option<String>,
    },
}

/// A Git repository.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Repository {
    /// Its Git directory, which its checkouts share and which tells it from others.
    pub id: String,
    /// Its default branch, which work merges into, if it has one.
    pub base: Option<String>,
    /// The main one first, unless the repository is bare. None once the repository is gone.
    pub checkouts: Vec<Checkout>,
}

/// A directory that a repository's files are checked out in.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Checkout {
    /// The directory, with symlinks resolved.
    pub path: String,
    /// Its branch or, if it is on none, the short ID of its commit.
    pub head: String,
    /// Whether it has uncommitted changes, untracked files among them.
    pub changed: bool,
    /// How many of its commits are not in the default branch, here or at the remote. None if
    /// merging them would change nothing.
    pub unmerged: usize,
}

/// What a checkout is compared with.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Comparison {
    /// Its files as they are, with its last commit.
    Uncommitted,
    /// Its last commit, with where it left the default branch. The same if all of it is merged.
    Branch,
}

/// What happened to a file.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Change {
    /// It is new.
    Added,
    /// It is gone.
    Deleted,
    /// It has other contents or permissions, or moved.
    Modified,
}

/// A file that differs.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChangedFile {
    /// Its path from the top of the checkout.
    pub path: String,
    /// The path it had before, if it moved.
    pub from: Option<String>,
    /// What happened to it.
    pub change: Change,
    /// How many lines differ, unless it is binary.
    pub lines: Option<LineCounts>,
}

/// How many lines of a file differ.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct LineCounts {
    /// Lines it has that it did not.
    pub added: usize,
    /// Lines it had that it does not.
    pub removed: usize,
}

/// How a file differs.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Diff {
    /// Each part that differs, in order. None if no line does or the file is binary.
    pub hunks: Vec<Hunk>,
    /// Whether it is too long and its end is left out.
    pub cut: bool,
}

/// Lines in a row, some of which differ.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Hunk {
    /// The number of its first line in the file as it was, from 1.
    pub old: usize,
    /// The number of its first line in the file as it is, from 1.
    pub new: usize,
    /// Each line after ` ` if both have it, `-` if only the file as it was does, or `+` if only
    /// the file as it is does.
    pub lines: Vec<String>,
}
