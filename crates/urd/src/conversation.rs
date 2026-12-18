mod run;
mod session;
mod store;

pub(crate) use run::{Action, Sessions};

#[cfg(test)]
mod live;
#[cfg(test)]
mod tests;

use session::{Item, Session, Settings, State, Stop};
use ur_agents::Agent;
pub(crate) use ur_agents::Harness;
use ur_harness::Phase;
use ur_protocol::ChildExit;

#[derive(Debug, PartialEq)]
enum Command {
    Write(Vec<u8>),
    Stop,
}

struct Conversation {
    session: Session,
    agent: Agent,
}

impl Conversation {
    fn start(agent: Agent, settings: Option<Settings>, items: Vec<Item>) -> Self {
        Self {
            session: Session::new(settings, items),
            agent,
        }
    }

    fn send(&mut self, prompt: &str) -> Option<Command> {
        if self.session.begin(Some(prompt)) {
            Some(Command::Write(self.agent.prompt(prompt)))
        } else if self.session.steer(prompt) {
            Some(Command::Write(self.agent.steer(prompt)))
        } else {
            None
        }
    }

    fn interrupt(&mut self, work: usize) -> Option<Command> {
        if !self.session.interrupt(work) {
            return None;
        }
        Some(Command::Write(self.agent.interrupt()))
    }

    /// Ask a running agent that is not applying other settings to apply `settings`, which
    /// its harness offers. The session reports the outcome in `configured`.
    fn configure(&mut self, settings: Settings) -> Option<Command> {
        if !self.session.state.running() || self.session.configuring.is_some() {
            return None;
        }
        let command = Command::Write(self.agent.configure(&settings));
        self.session.configuring = Some(settings);
        Some(command)
    }

    fn stop(&mut self) -> Option<Command> {
        self.session.stop(Stop::User).then_some(Command::Stop)
    }

    fn park(&mut self) -> Option<Command> {
        self.session.stop(Stop::Parked).then_some(Command::Stop)
    }

    fn archive(&mut self) -> Option<Command> {
        if self.session.state != State::Ready {
            return None;
        }
        self.session.archived = true;
        self.stop()
    }

    fn feed(&mut self, mut bytes: &[u8]) -> Option<Command> {
        if matches!(
            self.session.state,
            State::Stopping { working: false, .. }
                | State::Stopping {
                    reason: Stop::Failed(_),
                    ..
                }
                | State::Stopped(_)
        ) {
            return None;
        }
        let mut changes = Vec::new();
        while !bytes.is_empty() {
            let phase = match self.session.state {
                State::Starting => Phase::Starting,
                State::Ready => Phase::Ready,
                _ => Phase::Busy,
            };
            let items = &self.session.items;
            let result = self.agent.feed(&mut bytes, phase, items, &mut changes);
            for change in changes.drain(..) {
                self.session.apply(change);
            }
            if let Err(error) = result {
                return self
                    .session
                    .stop(Stop::Failed(error.to_string()))
                    .then_some(Command::Stop);
            }
        }
        if matches!(
            self.session.state,
            State::Stopping { .. } | State::Stopped(_)
        ) {
            return None;
        }
        let deferred = self.agent.deferred();
        (!deferred.is_empty()).then_some(Command::Write(deferred))
    }

    fn exited(&mut self, exit: ChildExit) {
        self.session.closed(Stop::Exited(exit));
    }
}
