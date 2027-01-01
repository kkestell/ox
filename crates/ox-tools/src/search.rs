use std::path::{Path, PathBuf};

use anyhow::{Result, bail, ensure};
use grep_regex::RegexMatcher;
use grep_searcher::sinks::Lossy;
use grep_searcher::{BinaryDetection, SearcherBuilder};
use ignore::WalkBuilder;
use ignore::overrides::OverrideBuilder;
use ox_protocol::{Match, Output};

use crate::{BUDGET, clip};

/// Bytes shown of a matching line.
const LINE: usize = 500;

/// What a search found, up to what one call returns.
struct Found<T> {
    rows: Vec<T>,
    /// Bytes of the rows as the agent gets them.
    size: usize,
    full: bool,
    /// The first path that could not be searched, and why.
    error: Option<String>,
}

impl<T> Found<T> {
    /// Add `row`, which takes `size` bytes, unless the result is full. Returns whether to go on.
    fn add(&mut self, row: T, size: usize) -> bool {
        self.full = self.size + size > BUDGET;
        if !self.full {
            self.rows.push(row);
            self.size += size;
        }
        !self.full
    }
}

/// What is under `root` but for what an ignore rule leaves out.
fn entries(root: &Path) -> WalkBuilder {
    let mut entries = WalkBuilder::new(root);
    entries.add_custom_ignore_filename(".rgignore");
    entries
}

/// Each file under `root` that no ignore rule leaves out, hidden or not, in no order. Passes over
/// what can't be read.
pub(crate) fn files(root: &Path) -> impl Iterator<Item = PathBuf> {
    entries(root)
        .hidden(false)
        .filter_entry(|entry| entry.file_name() != ".git")
        .build()
        .flatten()
        .filter(|entry| entry.file_type().is_some_and(|kind| kind.is_file()))
        .map(ignore::DirEntry::into_path)
}

/// Give `visit` each file under `root` that matches `glob` and no ignore rule, in order, with
/// its path as one that starts at `given`, until it returns false.
fn walk<T>(
    root: &Path,
    given: &Path,
    glob: Option<&str>,
    cancelled: impl Fn() -> bool,
    mut visit: impl FnMut(&mut Found<T>, &Path, &str) -> bool,
) -> Result<Found<T>> {
    let mut globs = OverrideBuilder::new(root);
    if let Some(glob) = glob {
        globs.add(glob)?;
    }
    let globs = globs.build()?;
    let mut found = Found {
        rows: Vec::new(),
        size: 0,
        full: false,
        error: None,
    };
    for entry in entries(root).sort_by_file_path(Ord::cmp).build() {
        if cancelled() {
            bail!("the search was cancelled");
        }
        let entry = match entry {
            Ok(entry) => entry,
            Err(error) => {
                found.error.get_or_insert_with(|| error.to_string());
                continue;
            }
        };
        let path = entry.path();
        // Here rather than in the walk, where a glob would bring back ignored files.
        if !entry.file_type().is_some_and(|kind| kind.is_file())
            || globs.matched(path, false).is_ignore()
        {
            continue;
        }
        let shown = if path == root {
            given.to_owned()
        } else {
            given.join(path.strip_prefix(root)?)
        };
        if !visit(&mut found, path, &shown.to_string_lossy()) {
            break;
        }
    }
    if let Some(error) = &found.error {
        ensure!(!found.rows.is_empty(), "nothing found, but {error}");
    }
    Ok(found)
}

pub(crate) fn glob(
    root: &Path,
    given: &Path,
    pattern: &str,
    cancelled: impl Fn() -> bool,
) -> Result<Output> {
    ensure!(root.is_dir(), "{} is not a directory", root.display());
    let found = walk(root, given, Some(pattern), cancelled, |found, _, shown| {
        found.add(shown.to_owned(), shown.len() + 1)
    })?;
    Ok(Output::Files {
        paths: found.rows,
        more: found.full,
        skipped: found.error,
    })
}

pub(crate) fn grep(
    root: &Path,
    given: &Path,
    pattern: &str,
    glob: Option<&str>,
    cancelled: impl Fn() -> bool,
) -> Result<Output> {
    let matcher = RegexMatcher::new_line_matcher(pattern)?;
    let mut searcher = SearcherBuilder::new()
        .binary_detection(BinaryDetection::quit(0))
        .build();
    let found = walk(root, given, glob, &cancelled, |found, path, shown| {
        let sink = Lossy(|number, line| {
            let line = line.trim_end_matches(['\r', '\n']);
            let shortened = clip(line, LINE);
            let mark = if shortened.len() < line.len() {
                "…"
            } else {
                ""
            };
            let row = Match {
                path: shown.into(),
                line: number,
                text: format!("{shortened}{mark}"),
            };
            // With two colons and a newline.
            let size = shown.len() + number.to_string().len() + row.text.len() + 3;
            Ok(found.add(row, size) && !cancelled())
        });
        if let Err(error) = searcher.search_path(&matcher, path, sink) {
            (found.error).get_or_insert_with(|| format!("{shown}: {error}"));
        }
        !found.full
    })?;
    Ok(Output::Matches {
        matches: found.rows,
        more: found.full,
        skipped: found.error,
    })
}
