//! Ask an agent program which models it offers, in a process that does nothing else.

use std::sync::mpsc::{self, SyncSender};

use anyhow::{Result, bail, ensure};
use ur_harness::Model;

use super::{Harness, Input, Pipes, Sessions, harness};

/// Bytes one line of the answer may have. Pi puts every model of every provider in one.
const MAX_LINE: usize = 16 << 20;

/// Someone waiting for a list of models. Dropping it ends the process asked for them.
pub(crate) struct Interest(SyncSender<Input>);

impl Drop for Interest {
    fn drop(&mut self) {
        // Fails once the process has ended.
        let _ = self.0.send(Input::Park);
    }
}

impl Sessions {
    /// The models the harness with ID `harness` offers now, in its order. The process asked
    /// ends with this call, which `interest` can hasten.
    pub fn list_models(
        &self,
        harness: &str,
        interest: impl FnOnce(Interest),
    ) -> Result<Vec<Model>> {
        let harness = self::harness(harness)?;
        let home = self.home(harness)?;
        let (tx, rx) = mpsc::sync_channel(4);
        interest(Interest(tx.clone()));
        let ask = |_, pipes: &Pipes| answer(harness, pipes);
        let (models, mut child, pipes) = self.attempt(
            harness.name(),
            harness.list_models(&home),
            &home,
            (tx, rx),
            ask,
        )?;
        // So an interest that ends now doesn't wait for this to read it.
        drop(pipes);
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
            _ => bail!("no one waits for the models"),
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
