//! Stands in for `oxd`: runs the agent in a thread and applies the changes its adapter reports.

use std::io::{self, BufRead, Read, Write};
use std::path::Path;
use std::sync::mpsc::{self, Receiver, Sender};
use std::thread;
use std::time::Duration;

use anyhow::Result;
use ox_harness::{Author, Change, ImageData, Item, Message, Outcome, Phase, ToolServer};

use super::provider::Fake;
use crate::adapter::Native;
use crate::agent;

/// A server of the tools `look` and `see`, of which it answers two at once, the last first,
/// `change` and `hang`, which it never answers. Each returns its call's ID, and `see` an image too,
/// whose contents are that ID. In the directory it is given, it makes `hanging` once it has a call
/// of `hang`, and `cancelled` once it hears that the call is cancelled.
const TOOLS: &str = r#"
reply() {
    id=${1#*\"id\":}; id=${id%%,*}
    printf '{"jsonrpc":"2.0","id":%s,"result":%s}\n' "$id" "$2"
}
answer() {
    call=${1#*\"ox/callId\":\"}; call=${call%%\"*}
    image=
    [ $# = 1 ] || image=',{"type":"image","data":"'$call'","mimeType":"image/png"}'
    reply "$1" '{"content":[{"type":"text","text":"'$call'"}'"$image"']}'
}
while read -r line; do
    case $line in
    *'"notifications/cancelled"'*) [ "${line#*\"requestId\":"$hanging"[,\}]}" = "$line" ] || : > "$0/cancelled" ;;
    *'"initialize"'*) reply "$line" '{"protocolVersion":"2025-11-25","capabilities":{"tools":{}},"serverInfo":{"name":"tools","version":"1"},"instructions":"Know this."}' ;;
    *'"tools/list"'*) reply "$line" "$(echo '{"tools":[
        {"name":"look","inputSchema":{},"annotations":{"readOnlyHint":true}},
        {"name":"change","inputSchema":{}},{"name":"see","inputSchema":{},"annotations":{"readOnlyHint":true}},
        {"name":"hang","inputSchema":{}}]}' | tr -d '\n')" ;;
    *'"look"'*) read -r other; answer "$other"; answer "$line" ;;
    *'"change"'*) answer "$line" ;;
    *'"hang"'*) hanging=${line#*\"id\":}; hanging=${hanging%%,*}; : > "$0/hanging" ;;
    *'"see"'*) read -r other; answer "$other" image; answer "$line" image ;;
    esac
done
"#;

/// The agent's input. It tells each time the agent wants more, having dealt with what it got.
struct Commands {
    lines: Receiver<Vec<u8>>,
    wanted: Sender<()>,
    line: Vec<u8>,
    read: usize,
}

impl Read for Commands {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let count = self.fill_buf()?.read(buf)?;
        self.consume(count);
        Ok(count)
    }
}

impl BufRead for Commands {
    fn fill_buf(&mut self) -> io::Result<&[u8]> {
        if self.read == self.line.len() {
            let _ = self.wanted.send(());
            self.line = self.lines.recv().unwrap_or_default();
            self.read = 0;
        }
        Ok(&self.line[self.read..])
    }

    fn consume(&mut self, amount: usize) {
        self.read += amount;
    }
}

/// The agent's output.
struct Events(Sender<Vec<u8>>);

impl Write for Events {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let sent = self.0.send(buf.into());
        sent.map_err(|_closed| io::ErrorKind::BrokenPipe)?;
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

pub struct Session {
    native: Native,
    commands: Sender<Vec<u8>>,
    wanted: Receiver<()>,
    events: Receiver<Vec<u8>>,
    phase: Phase,
    pub items: Vec<Item>,
    /// The IDs of the steers taken.
    pub taken: Vec<i64>,
    /// How full the agent last told the context is, in percent.
    pub context: Option<u32>,
}

impl Session {
    pub fn start(home: &Path, fake: &Fake, session: i64) -> Self {
        Self::try_start(home, fake, session).unwrap()
    }

    pub fn try_start(home: &Path, fake: &Fake, session: i64) -> Result<Self> {
        let tools = ToolServer {
            program: "/bin/sh".into(),
            args: vec![
                "-c".into(),
                TOOLS.into(),
                home.to_str().expect("a UTF-8 path").into(),
            ],
            instructions: String::new(),
        };
        let (native, launch) = Native::start(session, home, &tools, None);
        let (commands, lines) = mpsc::channel();
        let (wants, wanted) = mpsc::channel();
        let (output, events) = mpsc::channel();
        let input = Commands {
            lines,
            wanted: wants,
            line: Vec::new(),
            read: 0,
        };
        let addresses = fake.addresses();
        thread::spawn(move || {
            // Fails once the test has ended.
            let _ = agent::serve(input, Events(output), &addresses, &[Duration::ZERO]);
        });
        let mut session = Self {
            native,
            commands,
            wanted,
            events,
            phase: Phase::Starting,
            items: Vec::new(),
            taken: Vec::new(),
            context: None,
        };
        session.wanted.recv()?;
        session.commands.send(launch.first)?;
        session.read(|change| matches!(change, Change::Ready(_)))?;
        session.wanted.recv()?;
        session.phase = Phase::Ready;
        Ok(session)
    }

    /// Give the agent `command` and wait until it has it.
    fn send(&self, command: Vec<u8>) {
        self.commands.send(command).unwrap();
        self.wanted.recv().unwrap();
    }

    pub fn configure(&mut self, setting: &str, value: &str) {
        let command = self.native.configure(setting, value);
        self.send(command);
        self.until(|change| matches!(change, Change::Configured(Ok(()))));
    }

    pub fn prompt(&mut self, text: &str) {
        self.prompt_with(text, &[]);
    }

    pub fn prompt_with(&mut self, text: &str, images: &[ImageData]) {
        self.send(self.native.prompt(text, images));
        self.phase = Phase::Busy;
        self.items.push(Item::Message(Message {
            from: Author::User,
            text: text.into(),
            images: Vec::new(),
            skill: None,
        }));
    }

    /// Steer the turn.
    pub fn steer(&self, id: i64, text: &str) {
        self.send(self.native.steer(id, text, &[]));
    }

    pub fn interrupt(&self) {
        self.send(self.native.interrupt());
    }

    /// Apply the agent's changes until the turn ends.
    pub fn finish(&mut self) -> Outcome {
        let last = self.until(|change| matches!(change, Change::Finish(_)));
        self.phase = Phase::Ready;
        let Change::Finish(outcome) = last else {
            unreachable!()
        };
        outcome
    }

    /// Apply the agent's changes up to the `last`.
    pub fn until(&mut self, last: impl Fn(&Change) -> bool) -> Change {
        self.read(last).unwrap()
    }

    fn read(&mut self, last: impl Fn(&Change) -> bool) -> Result<Change> {
        loop {
            let event = self.events.recv()?;
            let mut changes = Vec::new();
            let mut bytes = &*event;
            self.native
                .feed(&mut bytes, self.phase, &self.items, &mut changes)?;
            let mut found = None;
            for change in changes {
                self.apply(&change);
                if last(&change) {
                    found = Some(change);
                }
            }
            if let Some(found) = found {
                return Ok(found);
            }
        }
    }

    fn apply(&mut self, change: &Change) {
        match change {
            Change::Add(item) => self.items.push(item.clone()),
            Change::Append(position, more) => match &mut self.items[*position] {
                Item::Text { text, .. } => text.push_str(more),
                item => panic!("{item:?}"),
            },
            Change::CompleteText(position) => match &mut self.items[*position] {
                Item::Text { complete, .. } => *complete = true,
                item => panic!("{item:?}"),
            },
            Change::ToolFinished(position, end, output) => match &mut self.items[*position] {
                Item::Tool { status, result, .. } => {
                    *status = *end;
                    result.clone_from(output);
                }
                item => panic!("{item:?}"),
            },
            Change::Taken(id) => self.taken.push(*id),
            Change::Context(context) => self.context = *context,
            Change::Usage(usage) => {
                assert_eq!(usage.as_ref().map(|usage| usage.limits.len()), Ok(1));
            }
            _ => {}
        }
    }
}
