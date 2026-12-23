use std::fmt::Write;
use std::path::Path;

use anyhow::{Result, bail, ensure};
use grep_regex::RegexMatcher;
use grep_searcher::sinks::Lossy;
use grep_searcher::{BinaryDetection, SearcherBuilder};
use ignore::WalkBuilder;
use ignore::overrides::OverrideBuilder;

use crate::{BUDGET, clip};

/// Bytes shown of a matching line.
const LINE: usize = 500;

/// What a search found, up to what one call returns.
#[derive(Default)]
struct Found {
    text: String,
    full: bool,
    /// The first path that could not be searched, and why.
    error: Option<String>,
    /// The first ignore rule that could not be followed, and why.
    rule: Option<String>,
}

impl Found {
    /// Add a line, unless the result is full. Returns whether to go on.
    fn add(&mut self, line: &str) -> bool {
        self.full = self.text.len() + line.len() >= BUDGET;
        if !self.full {
            self.text.push_str(line);
            self.text.push('\n');
        }
        !self.full
    }

    fn finish(mut self) -> Result<String> {
        let nothing = self.text.is_empty();
        if let Some(error) = self.error {
            ensure!(!nothing, "nothing found, but {error}");
            writeln!(self.text, "[Not everything was searched: {error}]")?;
        }
        if self.full {
            self.text
                .push_str("[There is more. Narrow the search with a path or glob.]\n");
        }
        if nothing && !self.full {
            self.text.push_str(
                "Nothing matches. Hidden and ignored files are skipped unless path names them.\n",
            );
        }
        if let Some(rule) = self.rule {
            writeln!(self.text, "[An ignore rule was not followed: {rule}]")?;
        }
        Ok(self.text)
    }
}

/// Give `visit` each file under `root` that matches `glob` and no ignore rule, in order, with
/// its path as one that starts at `given`, until it returns false.
fn walk(
    root: &Path,
    given: &Path,
    glob: Option<&str>,
    cancelled: impl Fn() -> bool,
    mut visit: impl FnMut(&mut Found, &Path, &str) -> bool,
) -> Result<String> {
    let mut globs = OverrideBuilder::new(root);
    if let Some(glob) = glob {
        globs.add(glob)?;
    }
    let globs = globs.build()?;
    let mut found = Found::default();
    let walk = WalkBuilder::new(root)
        .add_custom_ignore_filename(".rgignore")
        .sort_by_file_path(Ord::cmp)
        .build();
    for entry in walk {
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
        if let Some(error) = entry.error() {
            found.rule.get_or_insert_with(|| error.to_string());
        }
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
    found.finish()
}

pub(crate) fn glob(
    root: &Path,
    given: &Path,
    pattern: &str,
    cancelled: impl Fn() -> bool,
) -> Result<String> {
    ensure!(root.is_dir(), "{} is not a directory", root.display());
    let list = |found: &mut Found, _: &Path, shown: &str| found.add(shown);
    walk(root, given, Some(pattern), cancelled, list)
}

pub(crate) fn grep(
    root: &Path,
    given: &Path,
    pattern: &str,
    glob: Option<&str>,
    cancelled: impl Fn() -> bool,
) -> Result<String> {
    let matcher = RegexMatcher::new_line_matcher(pattern)?;
    let mut searcher = SearcherBuilder::new()
        .binary_detection(BinaryDetection::quit(0))
        .build();
    walk(root, given, glob, &cancelled, |found, path, shown| {
        let sink = Lossy(|number, line| {
            let line = line.trim_end_matches(['\r', '\n']);
            let shortened = clip(line, LINE);
            let mark = if shortened.len() < line.len() {
                "…"
            } else {
                ""
            };
            Ok(found.add(&format!("{shown}:{number}:{shortened}{mark}")) && !cancelled())
        });
        if let Err(error) = searcher.search_path(&matcher, path, sink) {
            (found.error).get_or_insert_with(|| format!("{shown}: {error}"));
        }
        !found.full
    })
}
