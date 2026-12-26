use std::fs::{self, File, Permissions};
use std::io::{self, BufRead, BufReader, ErrorKind, Read, Write};
use std::os::unix::fs::PermissionsExt;
use std::path::Path;

use anyhow::{Context, Result, bail, ensure};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use ox_protocol::{Attachments, ImageData, Output, media_type};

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

pub(crate) fn read(path: &Path, offset: Option<usize>, limit: Option<usize>) -> Result<Output> {
    let (offset, limit) = (offset.unwrap_or(1), limit.unwrap_or(LINES));
    ensure!(offset > 0 && limit > 0, "offset and limit start at 1");
    require_file(path)?;
    let mut reader = BufReader::new(File::open(path)?);
    let mut lines = Vec::new();
    let mut size = 0;
    let mut cut = false;
    let mut next = None;
    let mut number = 0;
    while let Some((line, partial)) = next_line(&mut reader)? {
        number += 1;
        if number < offset {
            continue;
        }
        let line = match str::from_utf8(&line) {
            Ok(line) => line,
            // The cut can fall inside a character.
            Err(error) if partial && error.error_len().is_none() => {
                str::from_utf8(&line[..error.valid_up_to()])?
            }
            Err(_) => bail!("{} is not UTF-8 text", path.display()),
        };
        // The agent gets each line after its number and a tab.
        let around = number.to_string().len() + 2;
        let row = around + line.len();
        if number - offset == limit || (!lines.is_empty() && size + row > BUDGET) {
            next = Some(number);
            break;
        }
        cut = row > BUDGET;
        size += row;
        lines.push(clip(line, BUDGET - around).to_owned());
    }
    ensure!(
        offset == 1 || !lines.is_empty(),
        "there is no line {offset}: the file has {number}"
    );
    Ok(Output::Read {
        first: offset,
        lines,
        cut,
        next,
    })
}

/// Whether the file at `path` starts as an image does.
pub(crate) fn is_image(path: &Path) -> Result<bool> {
    require_file(path)?;
    let mut start = Vec::new();
    // As much as tells every format.
    File::open(path)?.take(12).read_to_end(&mut start)?;
    Ok(media_type(&start).is_some())
}

/// The image in the file at `path`.
pub(crate) fn image(path: &Path) -> Result<ImageData> {
    let size = require_file(path)?.len();
    let most = Attachments::LIMIT;
    ensure!(
        size <= most as u64,
        "{} is too large: an image can have {} MiB",
        path.display(),
        most >> 20
    );
    let bytes = fs::read(path).with_context(|| format!("reading {}", path.display()))?;
    let media_type = media_type(&bytes)
        .with_context(|| format!("{} is not a PNG, JPEG, GIF or WebP image", path.display()))?;
    Ok(ImageData {
        media_type,
        base64: STANDARD.encode(bytes),
    })
}

/// Put `contents` at `path` in one step, so no reader finds part of them. Returns whether there
/// was no file before.
fn replace(path: &Path, contents: &str) -> Result<bool> {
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
    let mut file = tempfile::Builder::new()
        .prefix(".ox-")
        .permissions(Permissions::from_mode(0o666))
        .tempfile_in(folder)?;
    file.write_all(contents.as_bytes())?;
    let created = existing.is_none();
    if let Some(permissions) = existing {
        file.as_file().set_permissions(permissions)?;
    }
    file.persist(path)?;
    Ok(created)
}

pub(crate) fn write(path: &Path, content: &str) -> Result<Output> {
    let created = replace(path, content).with_context(|| format!("writing {}", path.display()))?;
    Ok(Output::Written {
        path: path.display().to_string(),
        created,
    })
}

pub(crate) fn edit(path: &Path, old: &str, new: &str) -> Result<Output> {
    let first = old.chars().next().context("old_string is empty")?;
    require_file(path)?;
    let text = fs::read_to_string(path).with_context(|| format!("reading {}", path.display()))?;
    let at = text.find(old).context("old_string is not in the file")?;
    // Matches can overlap.
    ensure!(
        !text[at + first.len_utf8()..].contains(old),
        "old_string is in the file more than once: include more of the text around it"
    );
    let (head, tail) = (&text[..at], &text[at + old.len()..]);
    replace(path, &[head, new, tail].concat())
        .with_context(|| format!("writing {}", path.display()))?;
    let start = &head[head.rfind('\n').map_or(0, |newline| newline + 1)..];
    let end = tail.split('\n').next().unwrap_or_default();
    Ok(Output::Edited {
        path: path.display().to_string(),
        line: 1 + head.matches('\n').count(),
        before: [start, old, end].concat(),
        after: [start, new, end].concat(),
    })
}
