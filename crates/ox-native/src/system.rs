//! What the model is told before the conversation.

use std::fmt::Write;
use std::fs;
use std::io::ErrorKind;
use std::path::Path;

use anyhow::{Context, Result};
use jiff::ZonedDateTime;

/// The file with a directory's instructions to agents, or its older name where that is missing.
const FILES: [&str; 2] = ["AGENTS.md", "CLAUDE.md"];

/// The instructions for a model that works in `directory` with tools and skills that need `tools`
/// and `skills` to be known.
pub fn instructions(directory: &Path, tools: &str, skills: Option<&str>) -> Result<String> {
    let mut text = include_str!("system.md").to_owned();
    write!(
        text,
        "\n# Environment\n\n- Working directory: {}\n- Platform: {}\n- Today's date: {}\n\n\
         # Ox\n\n{tools}\n",
        directory.display(),
        std::env::consts::OS,
        ZonedDateTime::now().date(),
    )?;
    if let Some(skills) = skills {
        write!(text, "\n{skills}\n")?;
    }
    // The nearest last, as it has the last word.
    let directories: Vec<_> = directory.ancestors().collect();
    for directory in directories.into_iter().rev() {
        if let Some((file, found)) = found(directory)? {
            write!(
                text,
                "\n# Instructions from {}\n\n{found}\n",
                directory.join(file).display()
            )?;
        }
    }
    Ok(text)
}

/// The file of `directory` with its instructions, and those.
fn found(directory: &Path) -> Result<Option<(&'static str, String)>> {
    for file in FILES {
        let path = directory.join(file);
        match fs::read_to_string(&path) {
            Ok(text) => return Ok(Some((file, text))),
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Err(error) => return Err(error).with_context(|| format!("reading {}", path.display())),
        }
    }
    Ok(None)
}
