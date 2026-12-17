use serde::{Deserialize, Serialize};
use serde_json::Value;
use ur_protocol::ChildExit;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(super) enum State {
    Starting,
    Ready,
    Working(usize),
    Interrupting(usize),
    Ending { reason: End, working: bool },
    Ended(End),
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(super) enum End {
    User,
    Interrupted,
    Lost,
    Failed(String),
    Exited(ChildExit),
}

#[derive(Debug, PartialEq, Serialize, Deserialize)]
pub(super) enum Outcome {
    Completed,
    Interrupted,
    Truncated,
    Failed(String),
}

#[derive(Debug, PartialEq, Serialize, Deserialize)]
pub(super) enum ToolStatus {
    Pending,
    Running,
    Succeeded,
    Failed,
    NotRun,
    Unknown,
}

#[derive(Debug, PartialEq, Serialize, Deserialize)]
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

impl Item {
    pub fn close(&mut self) -> bool {
        match self {
            Self::Tool { status, .. } if *status == ToolStatus::Pending => {
                *status = ToolStatus::NotRun;
            }
            Self::Tool { status, .. } if *status == ToolStatus::Running => {
                *status = ToolStatus::Unknown;
            }
            Self::Text {
                complete: false, ..
            } => (),
            _ => return false,
        }
        true
    }
}

#[derive(Serialize, Deserialize)]
pub(super) struct Session {
    pub state: State,
    pub model: Option<(String, String, String)>,
    #[serde(skip)]
    pub items: Vec<Item>,
    #[serde(skip)]
    pub dirty: Vec<usize>,
    interruptible: bool,
    next_work: usize,
}

impl Session {
    pub fn new(interruptible: bool) -> Self {
        Self {
            state: State::Starting,
            model: None,
            items: Vec::new(),
            dirty: Vec::new(),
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
            self.add(Item::User(prompt.to_owned()));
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
        let index = self.items.len();
        if !matches!(item, Item::Text { .. }) {
            self.dirty.push(index);
        }
        self.items.push(item);
        index
    }

    pub fn complete_text(&mut self, index: usize) {
        if let Item::Text { complete, .. } = &mut self.items[index] {
            *complete = true;
            self.dirty.push(index);
        }
    }

    pub fn finish(&mut self, outcome: Outcome) {
        for (index, item) in self.items.iter_mut().enumerate().rev() {
            if matches!(item, Item::Outcome(_)) {
                break;
            }
            if item.close() {
                self.dirty.push(index);
            }
        }
        self.add(Item::Outcome(outcome));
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

    pub fn closed(&mut self, end: End) {
        if end == End::Lost
            && let State::Ending { reason, .. } = &mut self.state
        {
            *reason = End::Lost;
        } else {
            self.end(end);
        }
        if let State::Ending {
            reason,
            working: true,
        } = &self.state
        {
            self.finish(match reason {
                End::User | End::Interrupted => Outcome::Interrupted,
                End::Lost => Outcome::Failed("Lost contact with the holder".into()),
                End::Failed(error) => Outcome::Failed(error.clone()),
                End::Exited(_) => Outcome::Failed("Agent exited during work".into()),
            });
        }
        if let State::Ending { reason, .. } = &self.state {
            self.state = State::Ended(reason.clone());
        }
    }
}
