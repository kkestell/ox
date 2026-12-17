use serde_json::Value;
use ur_hold::ChildExit;

#[derive(Debug, PartialEq)]
pub(super) enum State {
    Starting,
    Ready,
    Working(usize),
    Interrupting(usize),
    Ending { reason: End, working: bool },
    Ended(End),
}

#[derive(Clone, Debug, PartialEq)]
pub(super) enum End {
    User,
    Failed(String),
    Exited(ChildExit),
}

#[derive(Debug, PartialEq)]
pub(super) enum Outcome {
    Completed,
    Interrupted,
    Truncated,
    Failed(String),
}

#[derive(Debug, PartialEq)]
pub(super) enum ToolStatus {
    Pending,
    Running,
    Succeeded,
    Failed,
    NotRun,
    Unknown,
}

#[derive(Debug, PartialEq)]
pub(super) enum Item {
    User(String),
    Text {
        text: String,
        thinking: bool,
        complete: bool,
    },
    Tool {
        name: String,
        arguments: Value,
        status: ToolStatus,
        result: Vec<Value>,
    },
    Outcome(Outcome),
}

pub(super) struct Session {
    pub state: State,
    pub model: Option<(String, String, String)>,
    pub items: Vec<Item>,
    interruptible: bool,
    next_work: usize,
}

impl Session {
    pub fn new(interruptible: bool) -> Self {
        Self {
            state: State::Starting,
            model: None,
            items: Vec::new(),
            interruptible,
            next_work: 1,
        }
    }

    pub fn begin(&mut self, prompt: Option<&str>) -> bool {
        if self.state != State::Ready {
            return false;
        }
        self.state = State::Working(self.next_work);
        self.next_work += 1;
        if let Some(prompt) = prompt {
            self.items.push(Item::User(prompt.to_owned()));
        }
        true
    }

    pub fn interrupt(&mut self, work: usize) -> bool {
        if !self.interruptible || self.state != State::Working(work) {
            return false;
        }
        self.state = State::Interrupting(work);
        true
    }

    pub fn add(&mut self, item: Item) -> usize {
        self.items.push(item);
        self.items.len() - 1
    }

    pub fn complete_text(&mut self, index: usize) {
        if let Item::Text { complete, .. } = &mut self.items[index] {
            *complete = true;
        }
    }

    pub fn finish(&mut self, outcome: Outcome) {
        for item in self.items.iter_mut().rev() {
            match item {
                Item::Outcome(_) => break,
                Item::Tool { status, .. } if *status == ToolStatus::Pending => {
                    *status = ToolStatus::NotRun;
                }
                Item::Tool { status, .. } if *status == ToolStatus::Running => {
                    *status = ToolStatus::Unknown;
                }
                _ => {}
            }
        }
        self.items.push(Item::Outcome(outcome));
        if let State::Ending { working, .. } = &mut self.state {
            *working = false;
        } else {
            self.state = State::Ready;
        }
    }

    pub fn end(&mut self, reason: End) -> bool {
        let working = match self.state {
            State::Ending { .. } | State::Ended(_) => return false,
            State::Working(_) | State::Interrupting(_) => true,
            State::Starting | State::Ready => false,
        };
        self.state = State::Ending { reason, working };
        true
    }

    pub fn exited(&mut self, exit: ChildExit) {
        self.end(End::Exited(exit));
        if let State::Ending {
            reason,
            working: true,
        } = &self.state
        {
            self.finish(match reason {
                End::User => Outcome::Interrupted,
                End::Failed(error) => Outcome::Failed(error.clone()),
                End::Exited(_) => Outcome::Failed("Agent exited during work".into()),
            });
        }
        if let State::Ending { reason, .. } = &self.state {
            self.state = State::Ended(reason.clone());
        }
    }
}
