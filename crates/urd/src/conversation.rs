mod run;
mod session;
mod store;

pub(crate) use run::{Action, Sessions};

#[cfg(test)]
mod live;
#[cfg(test)]
mod tests;

use session::{Item, Prompt, Session, Setting, State, Stop};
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
    fn start(agent: Agent, settings: Vec<Setting>, items: Vec<Item>, waiting: Vec<Prompt>) -> Self {
        Self {
            session: Session::new(settings, items, waiting),
            agent,
        }
    }

    /// Give the agent the oldest prompt waiting that it lacks: to begin work if it is ready,
    /// or as a steer if it is working.
    fn deliver(&mut self) -> Option<Command> {
        let bytes = if let Some(Prompt { text, .. }) = self.session.prompt() {
            self.agent.prompt(&text)
        } else {
            let Prompt { id, text } = self.session.steer()?;
            self.agent.steer(id, &text)
        };
        Some(Command::Write(bytes))
    }

    fn interrupt(&mut self, work: usize) -> Option<Command> {
        if !self.session.interrupt(work) {
            return None;
        }
        Some(Command::Write(self.agent.interrupt()))
    }

    /// Ask a running agent that is not applying another setting to change `setting` to
    /// `value`, which it offers. The session reports the outcome in `configured`.
    fn configure(&mut self, setting: &str, value: &str) -> Option<Command> {
        if !self.session.state.running() || self.session.configuring {
            return None;
        }
        self.session.configuring = true;
        Some(Command::Write(self.agent.configure(setting, value)))
    }

    fn stop(&mut self) -> Option<Command> {
        if !self.session.stop(Stop::User) {
            return None;
        }
        self.session.cancel();
        Some(Command::Stop)
    }

    fn park(&mut self) -> Option<Command> {
        self.session.stop(Stop::Parked).then_some(Command::Stop)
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
        let mut deferred = self.agent.deferred();
        if let Some((setting, value)) = self.session.next.take() {
            deferred.extend(self.agent.configure(&setting, &value));
        }
        (!deferred.is_empty()).then_some(Command::Write(deferred))
    }

    fn exited(&mut self, exit: ChildExit) {
        self.session.closed(Stop::Exited(exit));
    }
}
