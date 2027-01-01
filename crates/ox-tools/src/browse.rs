use std::path::{Path, PathBuf};
use std::{env, fs};

use anyhow::{Context, Result, ensure};
use ox_protocol::{FolderEntry, ImageData};

use crate::{files, resolve, search};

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

/// The absolute path of the file that each of `paths` names to an agent in `directory`.
///
/// One that leads nowhere names the one file under `directory` whose path ends with it, without
/// those that an ignore rule leaves out.
#[must_use]
pub fn find_files(directory: &Path, paths: &[String]) -> Vec<Option<String>> {
    let mut found: Vec<_> = paths.iter().map(|path| file_at(directory, path)).collect();
    let mut ends: Vec<_> = paths
        .iter()
        .zip(&mut found)
        .filter(|(path, file)| {
            file.is_none() && Path::new(path).is_relative() && !directory.join(path).exists()
        })
        .map(|(path, file)| (path.trim_start_matches("./"), file, 0))
        .collect();
    if !ends.is_empty() {
        for path in search::files(directory) {
            for (end, file, count) in &mut ends {
                if path.ends_with(end) {
                    *count += 1;
                    **file = (*count == 1).then(|| path.clone());
                }
            }
        }
    }
    let text = |path: PathBuf| path.to_string_lossy().into_owned();
    found.into_iter().map(|file| file.map(text)).collect()
}

/// The file `path` leads to from `directory`, if it is one.
fn file_at(directory: &Path, path: &str) -> Option<PathBuf> {
    let home = path.strip_prefix("~/").zip(env::home_dir());
    let (directory, path) = match &home {
        Some((rest, home)) => (&**home, *rest),
        None => (directory, path),
    };
    let file = resolve(directory, path).ok()?;
    file.is_file().then_some(file)
}
