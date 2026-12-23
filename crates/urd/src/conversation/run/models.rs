//! Ask an agent program which models it offers, in a process that does nothing else.

use std::sync::mpsc::{self, SyncSender};

use anyhow::{Result, bail, ensure};
use ur_agents::Listing;
use ur_harness::{Listed, Model};

use super::{Input, Pipes, Sessions};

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
        let harness = self.harness(harness)?;
        let home = self.home(harness)?;
        let (mut listing, launch) = Listing::start(harness, &home);
        let (tx, rx) = mpsc::sync_channel(4);
        interest(Interest(tx.clone()));
        let ask = |_, pipes: &Pipes| answer(&mut listing, pipes);
        let (models, mut child, pipes) =
            self.attempt(harness.name(), launch, &home, (tx, rx), ask)?;
        // So an interest that ends now doesn't wait for this to read it.
        drop(pipes);
        let _ = child.kill();
        self.reap(&mut child)?;
        Ok(models)
    }
}

/// The models `listing` reads from the agent, or none if the agent closes a pipe first.
fn answer(listing: &mut Listing, pipes: &Pipes) -> Result<Option<Vec<Model>>> {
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
            match listing.read(str::from_utf8(&line)?)? {
                Some(Listed::Models(models)) => return Ok(Some(models)),
                Some(Listed::Write(bytes)) => {
                    let _ = pipes.write.send(bytes);
                }
                None => (),
            }
            line.clear();
        }
    }
}
