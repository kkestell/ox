mod run;
mod session;
mod store;

pub(crate) use run::{Action, Sessions};
pub(crate) use store::check_database;

#[cfg(test)]
mod live;
#[cfg(test)]
mod tests;

use session::{End, Session, State};
use ur_pi as pi;
use ur_protocol::ChildExit;

#[derive(Debug, PartialEq)]
enum Command {
    Write(Vec<u8>),
    Stop,
}

#[derive(serde::Serialize, serde::Deserialize)]
struct Conversation {
    session: Session,
    pi: pi::Pi,
}

impl Conversation {
    fn start() -> (Self, Command) {
        let (pi, command) = pi::Pi::start();
        (
            Self {
                session: Session::new(pi::INTERRUPTIBLE),
                pi,
            },
            Command::Write(command),
        )
    }

    fn send(&mut self, prompt: &str) -> Option<Command> {
        self.session
            .begin(Some(prompt))
            .then(|| Command::Write(self.pi.prompt(prompt)))
    }

    fn interrupt(&mut self, work: usize) -> Option<Command> {
        if !self.session.interrupt(work) {
            return None;
        }
        self.pi.interrupt().map(Command::Write)
    }

    fn end(&mut self) -> Option<Command> {
        self.session.end(End::User).then_some(Command::Stop)
    }

    fn feed(&mut self, mut bytes: &[u8]) -> Option<Command> {
        if matches!(
            self.session.state,
            State::Ending { working: false, .. }
                | State::Ending {
                    reason: End::Failed(_),
                    ..
                }
                | State::Ended(_)
        ) {
            return None;
        }
        let mut changes = Vec::new();
        while !bytes.is_empty() {
            let phase = match self.session.state {
                State::Starting => pi::Phase::Starting,
                State::Ready => pi::Phase::Ready,
                _ => pi::Phase::Busy,
            };
            let result = self
                .pi
                .feed(&mut bytes, phase, &self.session.items, &mut changes);
            for change in changes.drain(..) {
                self.session.apply(change);
            }
            if let Err(error) = result {
                return self
                    .session
                    .end(End::Failed(error.to_string()))
                    .then_some(Command::Stop);
            }
        }
        if matches!(self.session.state, State::Interrupting(_)) {
            return self.pi.deferred_interrupt().map(Command::Write);
        }
        None
    }

    fn exited(&mut self, exit: ChildExit) {
        self.session.closed(End::Exited(exit));
    }
}
