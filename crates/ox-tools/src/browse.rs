use std::fs;
use std::path::Path;

use anyhow::{Context, Result, ensure};
use ox_protocol::{FolderEntry, ImageData};

use crate::files;

/// The most bytes of text a viewer shows.
const MOST: u64 = 1 << 20;

/// What a folder has that no one browses to.
const HIDDEN: [&str; 2] = [".git", ".DS_Store"];

/// What a file holds for the user to view.
#[derive(Debug, PartialEq, Eq)]
pub enum Contents {
    /// Text.
    Text(String),
    /// An image.
    Image(ImageData),
}

/// What is in the folder at `path`, in no order.
///
/// # Errors
/// If it can't be read.
pub fn list_folder(path: &Path) -> Result<Vec<FolderEntry>> {
    let mut entries = Vec::new();
    for entry in fs::read_dir(path).with_context(|| path.display().to_string())? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if !HIDDEN.contains(&&*name) {
            // Follows a symlink. One to nothing is shown as a file.
            let folder = entry.path().is_dir();
            entries.push(FolderEntry { name, folder });
        }
    }
    Ok(entries)
}

/// What the file at `path` holds.
///
/// # Errors
/// If it can't be read, is too large, or is neither text nor an image.
pub fn read_file(path: &Path) -> Result<Contents> {
    if files::is_image(path)? {
        return Ok(Contents::Image(files::image(path)?));
    }
    ensure!(
        fs::metadata(path)?.len() <= MOST,
        "{} is too large: text can have {} MiB",
        path.display(),
        MOST >> 20
    );
    let bytes = fs::read(path).with_context(|| path.display().to_string())?;
    let text = String::from_utf8(bytes).ok();
    let text = text.filter(|text| !text.contains('\0'));
    let text = text.with_context(|| format!("{} is not text", path.display()))?;
    Ok(Contents::Text(text))
}
