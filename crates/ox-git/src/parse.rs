//! What Git prints.

use anyhow::{Context, Result, bail};
use ox_protocol::{Change, ChangedFile, Diff, Hunk, LineCounts};

/// Bytes of a file's diff that are shown.
pub(crate) const SHOWN: usize = 256 * 1024;

/// A checkout as `git worktree list` has it.
#[derive(Default)]
pub(crate) struct Worktree<'a> {
    pub path: &'a str,
    /// None before the first.
    pub commit: Option<&'a str>,
    pub branch: Option<&'a str>,
}

/// The checkouts that `git worktree list --porcelain -z` printed in `text`, the main one first.
pub(crate) fn worktrees(text: &str) -> impl Iterator<Item = Worktree<'_>> {
    text.split_terminator("\0\0").filter_map(|record| {
        let mut worktree = Worktree::default();
        for line in record.split('\0') {
            match line.split_once(' ') {
                Some(("worktree", path)) => worktree.path = path,
                Some(("HEAD", commit)) => {
                    worktree.commit = Some(commit).filter(|id| id.bytes().any(|byte| byte != b'0'));
                }
                Some(("branch", name)) => {
                    worktree.branch = Some(name.strip_prefix("refs/heads/").unwrap_or(name));
                }
                // It has no files.
                None if line == "bare" => return None,
                _ => (),
            }
        }
        Some(worktree)
    })
}

/// The files that `git diff --raw --numstat -z` printed in `text`: first what happened to each,
/// then how many lines of each changed, in the same order.
pub(crate) fn files(text: &str) -> Result<Vec<ChangedFile>> {
    let mut fields = text.split_terminator('\0').peekable();
    let mut files = Vec::new();
    while let Some(record) = fields.next_if(|field| field.starts_with(':')) {
        let mut path = || {
            fields
                .next()
                .map(String::from)
                .context("a change without a path")
        };
        let (_, status) = record
            .rsplit_once(' ')
            .context("a change without a status")?;
        let (from, change) = match status.as_bytes().first() {
            Some(b'A') => (None, Change::Added),
            Some(b'D') => (None, Change::Deleted),
            Some(b'R') => (Some(path()?), Change::Modified),
            _ => (None, Change::Modified),
        };
        files.push(ChangedFile {
            path: path()?,
            from,
            change,
            lines: None,
        });
    }
    for file in &mut files {
        let record = fields.next().context("a change without its lines")?;
        let mut counts = record.split('\t');
        let mut count = || counts.next().and_then(|count| count.parse().ok());
        // Git counts none in a binary file.
        if let (Some(added), Some(removed)) = (count(), count()) {
            file.lines = Some(LineCounts { added, removed });
        }
        // The paths of a moved file follow in fields of their own.
        if file.from.is_some() {
            fields.nth(1);
        }
    }
    Ok(files)
}

/// The first line of each side that the heading of a hunk, such as `@@ -1,2 +3 @@`, gives.
fn starts(heading: &str) -> Option<(usize, usize)> {
    let mut sides = heading.split(' ').skip(1);
    let mut start = |sign| {
        let side = sides.next()?.strip_prefix(sign)?;
        side.split(',').next()?.parse().ok()
    };
    Some((start('-')?, start('+')?))
}

/// The diff of one file that `git diff` printed in `text`.
pub(crate) fn diff(text: &str) -> Result<Diff> {
    let mut hunks: Vec<Hunk> = Vec::new();
    let mut inside = false;
    let mut size = 0;
    for line in text.split_terminator('\n') {
        match line.as_bytes().first() {
            Some(b'@') => {
                let Some((old, new)) = starts(line) else {
                    bail!("unexpected heading {line}");
                };
                inside = true;
                hunks.push(Hunk {
                    old,
                    new,
                    lines: Vec::new(),
                });
            }
            Some(b' ' | b'+' | b'-') if inside => {
                size += line.len();
                if size > SHOWN {
                    return Ok(Diff { hunks, cut: true });
                }
                let hunk = hunks.last_mut().expect("inside a hunk");
                hunk.lines.push(line.into());
            }
            // Tells of the line before it that no newline ends it.
            Some(b'\\') => (),
            // A file that became a link has a second heading.
            _ => inside = false,
        }
    }
    Ok(Diff { hunks, cut: false })
}
