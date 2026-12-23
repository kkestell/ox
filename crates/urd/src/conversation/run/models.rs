//! Ask an agent program which models it offers, in a process that does nothing else.

use std::sync::mpsc;

use anyhow::{Result, ensure};
use ur_harness::Model;

use super::{Harness, Input, Pipes, Sessions, harness};

/// Bytes one line of the answer may have. Pi puts every model of every provider in one.
const MAX_LINE: usize = 16 << 20;

impl Sessions {
    /// The models the harness with ID `harness` offers now, in its order. The process asked
    /// ends with this call.
    pub fn list_models(&self, harness: &str) -> Result<Vec<Model>> {
        let harness = self::harness(harness)?;
        let home = self.home(harness)?;
        let ask = |_, pipes: &Pipes| answer(harness, pipes);
        let (models, mut child, _) = self.attempt(
            harness.name(),
            harness.list_models(&home),
            &home,
            mpsc::sync_channel(4),
            ask,
        )?;
        let _ = child.kill();
        self.reap(&mut child)?;
        Ok(models)
    }
}

/// The models `harness` answers with, or none if it closes a pipe first.
fn answer(harness: Harness, pipes: &Pipes) -> Result<Option<Vec<Model>>> {
    let mut line = Vec::new();
    loop {
        let bytes = match pipes.rx.recv()? {
            Input::Output(bytes) => bytes,
            Input::Eof(result) => return Ok(result.map(|()| None)?),
            Input::WriteFailed(_) => return Ok(None),
            _ => unreachable!("only the pipes send"),
        };
        for part in bytes.split_inclusive(|&byte| byte == b'\n') {
            ensure!(part.len() <= MAX_LINE - line.len(), "agent line too long");
            line.extend_from_slice(part);
            if !part.ends_with(b"\n") {
                continue;
            }
            if let Some(models) = harness.listed(str::from_utf8(&line)?)? {
                return Ok(Some(models));
            }
            line.clear();
        }
    }
}
