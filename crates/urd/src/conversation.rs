mod pi;
mod session;

#[cfg(test)]
mod live;
#[cfg(test)]
mod tests;

use session::{End, Session, State};
use ur_hold::ChildExit;

#[derive(Debug, PartialEq)]
enum Command {
    Write(Vec<u8>),
    Stop,
}

struct Conversation {
    session: Session,
    pi: pi::Pi,
}

impl Conversation {
    fn start() -> (Self, Command) {
        let (pi, command) = pi::Pi::start();
        (
            Self {
                session: Session::new(true),
                pi,
            },
            command,
        )
    }

    fn send(&mut self, prompt: &str) -> Option<Command> {
        self.session
            .begin(Some(prompt))
            .then(|| self.pi.prompt(prompt))
    }

    fn interrupt(&mut self, work: usize) -> Option<Command> {
        if !self.session.interrupt(work) {
            return None;
        }
        self.pi.interrupt()
    }

    fn end(&mut self) -> Option<Command> {
        self.session.end(End::User).then_some(Command::Stop)
    }

    fn feed(&mut self, bytes: &[u8]) -> Option<Command> {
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
        match self.pi.feed(bytes, &mut self.session) {
            Ok(command) => command,
            Err(error) => self
                .session
                .end(End::Failed(error.to_string()))
                .then_some(Command::Stop),
        }
    }

    fn exited(&mut self, exit: ChildExit) {
        self.session.exited(exit);
    }
}
