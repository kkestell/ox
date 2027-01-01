//! Ask an agent program one thing, in a process that does nothing else.

use std::path::Path;
use std::sync::mpsc;

use anyhow::{Result, ensure};
use ox_harness::{Launch, Model};

use super::{Harness, Input, Pipes, Sessions, harness};

/// Bytes one line of the answer may have. It can have every model of every provider.
const MAX_LINE: usize = 16 << 20;

impl Sessions {
    /// The models the harness with ID `harness` offers now, in its order.
    pub fn list_models(&self, harness: &str) -> Result<Vec<Model>> {
        let harness = self::harness(harness)?;
        self.ask(
            harness,
            |home| harness.list_models(home),
            |line| harness.listed(line),
        )
    }

    /// What `read` finds in a line of the output of the process that `launch` starts `harness` in,
    /// given the harness's own directory. The process ends with this call.
    pub(super) fn ask<T>(
        &self,
        harness: Harness,
        launch: impl FnOnce(&Path) -> Launch,
        read: impl Fn(&str) -> Result<Option<T>>,
    ) -> Result<T> {
        let home = self.home(harness)?;
        let (answer, mut child, _) = self.attempt(
            harness.name(),
            launch(&home),
            &home,
            mpsc::sync_channel(4),
            |_, pipes| answer(pipes, read),
        )?;
        let _ = child.kill();
        self.reap(&mut child)?;
        Ok(answer)
    }
}

/// What `read` finds in a line the agent program writes, or none if that closes a pipe first.
fn answer<T>(pipes: &Pipes, read: impl Fn(&str) -> Result<Option<T>>) -> Result<Option<T>> {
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
            if let Some(answer) = read(str::from_utf8(&line)?)? {
                return Ok(Some(answer));
            }
            line.clear();
        }
    }
}
