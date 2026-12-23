//! Ur's file and search tools: what a call would touch, and carrying it out.

mod files;
mod search;

use std::fs;
use std::io::ErrorKind;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::SystemTime;

use anyhow::{Context, Result, ensure};
use ur_protocol::ToolCall;

/// Bytes of a file or of search results that one call returns.
const BUDGET: usize = 16 * 1024;

/// The start of `text` that fits in `length` bytes.
fn clip(text: &str, length: usize) -> &str {
    &text[..text.floor_char_boundary(length)]
}

/// Where `path` leads from `directory` with every symlink resolved. What doesn't exist yet
/// belongs to the nearest directory that does.
///
/// # Errors
/// If `path` can't be followed, as through a symlink to nothing.
pub fn resolve(directory: &Path, path: &str) -> Result<PathBuf> {
    fn follow(path: &Path) -> std::io::Result<PathBuf> {
        match (path.canonicalize(), path.parent(), path.file_name()) {
            (Err(error), Some(parent), Some(name))
                if error.kind() == ErrorKind::NotFound && path.symlink_metadata().is_err() =>
            {
                Ok(follow(parent)?.join(name))
            }
            (result, ..) => result,
        }
    }
    follow(&directory.join(path)).with_context(|| format!("resolving {path}"))
}

/// A directory as it was found, which another put at its path is not.
#[derive(Debug)]
pub struct Folder {
    path: PathBuf,
    identity: Identity,
}

/// The device, the inode and, as a file system can give a deleted one's inode to the next, the
/// time of creation where it is known.
type Identity = (u64, u64, Option<SystemTime>);

fn identity(path: &Path) -> Option<Identity> {
    let metadata = fs::metadata(path).ok().filter(fs::Metadata::is_dir)?;
    Some((metadata.dev(), metadata.ino(), metadata.created().ok()))
}

impl Folder {
    /// The directory at `path`, or else the nearest above it.
    ///
    /// # Errors
    /// If there is none.
    pub fn nearest(path: &Path) -> Result<Self> {
        let mut found = path.ancestors().filter_map(|path| {
            identity(path).map(|identity| Self {
                path: path.into(),
                identity,
            })
        });
        found
            .next()
            .with_context(|| format!("no directory holds {}", path.display()))
    }

    /// Check that the directory is still the one at its path.
    ///
    /// # Errors
    /// If it is not.
    pub fn check(&self) -> Result<()> {
        ensure!(
            identity(&self.path) == Some(self.identity),
            "{} was replaced while this call waited",
            self.path.display()
        );
        Ok(())
    }
}

/// A call and what it would touch, which the user may have to approve before it runs.
#[derive(Debug)]
pub struct Plan {
    call: ToolCall,
    directory: PathBuf,
    target: PathBuf,
    /// The directory searched or that holds the file. The file itself may change meanwhile.
    folder: Folder,
}

impl Plan {
    /// Plan `call` for a session in `directory`, a canonical path.
    ///
    /// # Errors
    /// If the call's path can't be followed.
    pub fn new(call: ToolCall, directory: &Path) -> Result<Self> {
        let target = resolve(directory, path(&call))?;
        Ok(Self {
            folder: Folder::nearest(&target)?,
            target,
            directory: directory.into(),
            call,
        })
    }

    /// The call.
    #[must_use]
    pub fn call(&self) -> &ToolCall {
        &self.call
    }

    /// The file or directory it uses, with symlinks resolved.
    #[must_use]
    pub fn target(&self) -> &Path {
        &self.target
    }

    /// Whether it changes a file or leaves the session's directory.
    #[must_use]
    pub fn needs_approval(&self) -> bool {
        matches!(self.call, ToolCall::Write { .. } | ToolCall::Edit { .. })
            || !self.target.starts_with(&self.directory)
    }
}

/// The path `call` names, which for a search can be the session's directory.
fn path(call: &ToolCall) -> &str {
    match call {
        ToolCall::Read { path, .. }
        | ToolCall::Write { path, .. }
        | ToolCall::Edit { path, .. } => path,
        ToolCall::Glob { path, .. } | ToolCall::Grep { path, .. } => {
            path.as_deref().unwrap_or_default()
        }
    }
}

/// Runs calls. All sessions share one, so no two change files at once.
#[derive(Debug, Default)]
pub struct Tools {
    changing: Mutex<()>,
}

impl Tools {
    /// Carry out `plan` and describe the result. Nothing begins once `cancelled`, and a search
    /// ends early.
    ///
    /// # Errors
    /// If the call fails or was cancelled, or its path now leads elsewhere than planned.
    ///
    /// # Panics
    /// If an earlier change panicked.
    pub fn run(&self, plan: &Plan, cancelled: impl Fn() -> bool) -> Result<String> {
        let Plan {
            call,
            directory,
            target,
            folder,
        } = plan;
        let given = path(call);
        let changes = matches!(call, ToolCall::Write { .. } | ToolCall::Edit { .. });
        let _changing = changes.then(|| self.changing.lock().unwrap());
        // Only now, as the wait for another change can outlast the turn and the path.
        ensure!(!cancelled(), "your turn ended before this call could run");
        ensure!(
            resolve(directory, given)? == *target,
            "{given} came to lead elsewhere while this call waited"
        );
        folder.check()?;
        match call {
            ToolCall::Read { offset, limit, .. } => files::read(target, *offset, *limit),
            ToolCall::Write { content, .. } => files::write(target, content),
            ToolCall::Edit {
                old_string,
                new_string,
                ..
            } => files::edit(target, old_string, new_string),
            ToolCall::Glob { pattern, .. } => {
                search::glob(target, Path::new(given), pattern, cancelled)
            }
            ToolCall::Grep { pattern, glob, .. } => search::grep(
                target,
                Path::new(given),
                pattern,
                glob.as_deref(),
                cancelled,
            ),
        }
    }
}

#[cfg(test)]
mod tests;
