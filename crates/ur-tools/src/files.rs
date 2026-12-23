use std::fmt::Write as _;
use std::fs::{self, File, Permissions};
use std::io::{self, BufRead, BufReader, ErrorKind, Read, Write};
use std::os::unix::fs::PermissionsExt;
use std::path::Path;

use anyhow::{Context, Result, bail, ensure};
use tempfile::NamedTempFile;

use crate::{BUDGET, clip};

/// Lines a read returns unless it asks for fewer.
const LINES: usize = 2000;

/// Checks before opening, which would wait for the other end of a pipe.
fn require_file(path: &Path) -> Result<fs::Metadata> {
    let metadata = fs::metadata(path).with_context(|| path.display().to_string())?;
    ensure!(metadata.is_file(), "{} is not a file", path.display());
    Ok(metadata)
}

/// The next line without its newline and whether it is cut to what a result can hold, or `None`
/// at the end.
fn next_line(reader: &mut impl BufRead) -> io::Result<Option<(Vec<u8>, bool)>> {
    let mut line = Vec::new();
    let most = BUDGET as u64 + 1;
    if reader.by_ref().take(most).read_until(b'\n', &mut line)? == 0 {
        return Ok(None);
    }
    if line.last() == Some(&b'\n') {
        line.pop();
        return Ok(Some((line, false)));
    }
    let cut = line.len() > BUDGET;
    if cut {
        reader.skip_until(b'\n')?;
    }
    Ok(Some((line, cut)))
}

pub(crate) fn read(path: &Path, offset: Option<usize>, limit: Option<usize>) -> Result<String> {
    let (offset, limit) = (offset.unwrap_or(1), limit.unwrap_or(LINES));
    ensure!(offset > 0 && limit > 0, "offset and limit start at 1");
    require_file(path)?;
    let mut reader = BufReader::new(File::open(path)?);
    let mut text = String::new();
    let mut number = 0;
    while let Some((line, cut)) = next_line(&mut reader)? {
        number += 1;
        if number < offset {
            continue;
        }
        let line = match str::from_utf8(&line) {
            Ok(line) => line,
            // The cut can fall inside a character.
            Err(error) if cut && error.error_len().is_none() => {
                str::from_utf8(&line[..error.valid_up_to()])?
            }
            Err(_) => bail!("{} is not UTF-8 text", path.display()),
        };
        let row = format!("{number}\t{line}\n");
        if number - offset == limit || (!text.is_empty() && text.len() + row.len() > BUDGET) {
            write!(text, "[More lines. Continue with offset {number}.]")?;
            return Ok(text);
        }
        if row.len() > BUDGET {
            text.push_str(clip(&row, BUDGET));
            write!(text, "\n[Line {number} is too long to show whole.]\n")?;
        } else {
            text.push_str(&row);
        }
    }
    if text.is_empty() {
        ensure!(
            offset == 1,
            "there is no line {offset}: the file has {number}"
        );
        return Ok("[The file is empty.]".into());
    }
    Ok(text)
}

/// A file in `folder` to fill and put in place. Only the user can read one that `replaces`
/// another, whose permissions it has yet to get.
pub(crate) fn draft(folder: &Path, replaces: bool) -> io::Result<NamedTempFile> {
    let mode = if replaces { 0o600 } else { 0o666 };
    tempfile::Builder::new()
        .prefix(".ur-")
        .permissions(Permissions::from_mode(mode))
        .tempfile_in(folder)
}

/// Put `contents` at `path` in one step, so no reader finds part of them.
fn replace(path: &Path, contents: &str) -> Result<()> {
    let folder = path.parent().context("a directory is not a file")?;
    let existing = match fs::metadata(path) {
        Err(error) if error.kind() == ErrorKind::NotFound => {
            fs::create_dir_all(folder)?;
            None
        }
        _ => {
            let permissions = require_file(path)?.permissions();
            // The replacement needs no permission to write the file it replaces.
            File::options().write(true).open(path)?;
            Some(permissions)
        }
    };
    let mut file = draft(folder, existing.is_some())?;
    file.write_all(contents.as_bytes())?;
    if let Some(permissions) = existing {
        file.as_file().set_permissions(permissions)?;
    }
    file.persist(path)?;
    Ok(())
}

pub(crate) fn write(path: &Path, content: &str) -> Result<String> {
    replace(path, content).with_context(|| format!("writing {}", path.display()))?;
    Ok(format!("Wrote {}.", path.display()))
}

pub(crate) fn edit(path: &Path, old: &str, new: &str) -> Result<String> {
    let first = old.chars().next().context("old_string is empty")?;
    require_file(path)?;
    let text = fs::read_to_string(path).with_context(|| format!("reading {}", path.display()))?;
    let at = text.find(old).context("old_string is not in the file")?;
    // Matches can overlap.
    ensure!(
        !text[at + first.len_utf8()..].contains(old),
        "old_string is in the file more than once: include more of the text around it"
    );
    let text = [&text[..at], new, &text[at + old.len()..]].concat();
    replace(path, &text).with_context(|| format!("writing {}", path.display()))?;
    Ok(format!("Edited {}.", path.display()))
}
