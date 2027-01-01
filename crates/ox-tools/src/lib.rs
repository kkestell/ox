//! Ox's file and search tools: what a call would touch, and carrying it out. Also the folders
//! and files that the user browses.

mod browse;
mod files;
mod search;

pub use browse::{Contents, find_files, list_folder, read_file};

use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use anyhow::{Context, Result, ensure};
use ox_protocol::{Image, ImageData, Output, ToolCall};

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

/// A call and what it would touch, which the user may have to approve before it runs.
#[derive(Debug)]
pub struct Plan {
    call: ToolCall,
    directory: PathBuf,
    target: PathBuf,
}

impl Plan {
    /// Plan `call` for a session in `directory`, a canonical path.
    ///
    /// # Errors
    /// If the call's path can't be followed.
    pub fn new(call: ToolCall, directory: &Path) -> Result<Self> {
        Ok(Self {
            target: resolve(directory, path(&call))?,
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

    /// Whether it changes a file.
    #[must_use]
    pub fn changes(&self) -> bool {
        matches!(self.call, ToolCall::Write { .. } | ToolCall::Edit { .. })
    }

    /// Whether it changes a file or leaves the session's directory.
    #[must_use]
    pub fn needs_approval(&self) -> bool {
        self.changes() || !self.target.starts_with(&self.directory)
    }
}

/// The path `call` names, which for a search can be the session's directory.
fn path(call: &ToolCall) -> &str {
    match call {
        ToolCall::Read { path, .. }
        | ToolCall::Write { path, .. }
        | ToolCall::Edit { path, .. }
        | ToolCall::ShowImage { path, .. } => path,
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
    /// Carry out `plan`. Nothing begins once `cancelled`, and a search
    /// ends early. `keep` saves the contents of an image that the call reads or shows.
    ///
    /// # Errors
    /// If the call fails or was cancelled.
    ///
    /// # Panics
    /// If an earlier change panicked.
    pub fn run(
        &self,
        plan: &Plan,
        cancelled: impl Fn() -> bool,
        keep: impl Fn(&ImageData) -> Result<Image>,
    ) -> Result<Output> {
        let Plan { call, target, .. } = plan;
        let given = path(call);
        let _changing = plan.changes().then(|| self.changing.lock().unwrap());
        // Only now, as the wait for another change can outlast the turn.
        ensure!(!cancelled(), "your turn ended before this call could run");
        match call {
            ToolCall::Read { .. } if files::is_image(target)? => Ok(Output::Viewed {
                path: target.display().to_string(),
                image: keep(&files::image(target)?)?,
            }),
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
            ToolCall::ShowImage { caption, .. } => Ok(Output::Shown {
                image: keep(&files::image(target)?)?,
                caption: caption.clone(),
            }),
        }
    }
}

#[cfg(test)]
mod tests;
