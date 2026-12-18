use std::collections::BTreeMap;
use std::sync::{Arc, Weak};

use serde::{Deserialize, Serialize};
use ur_harness::Change;
pub(super) use ur_harness::{Item, Outcome, ToolStatus};
pub(super) use ur_protocol::End;
use ur_protocol::{ResponseBody, SessionState};

use crate::server::Watch;

pub(super) fn title(text: &str) -> String {
    text.trim_start()
        .lines()
        .next()
        .unwrap_or_default()
        .chars()
        .take(80)
        .collect()
}

pub(super) fn bound_model(model: &mut Option<(String, String, String)>) {
    if let Some((provider, id, thinking)) = model {
        for field in [provider, id, thinking] {
            field.truncate(field.floor_char_boundary(512));
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(super) enum State {
    Starting,
    Ready,
    Working(usize),
    Interrupting(usize),
    Ending { reason: End, working: bool },
    Ended(End),
}

impl State {
    pub fn summary(&self, interruptible: bool) -> SessionState {
        match self {
            Self::Starting => SessionState::Starting,
            Self::Ready => SessionState::Ready,
            Self::Working(work) => SessionState::Working {
                work: *work,
                interruptible,
            },
            Self::Interrupting(work) => SessionState::Interrupting(*work),
            Self::Ending { .. } => SessionState::Ending,
            Self::Ended(End::Failed(error)) => {
                SessionState::Ended(End::Failed(error.chars().take(512).collect()))
            }
            Self::Ended(end) => SessionState::Ended(end.clone()),
        }
    }
}

pub(super) fn close(item: &mut Item, end: Option<&End>) -> bool {
    match item {
        Item::Tool { status, .. } if *status == ToolStatus::Pending => {
            *status = match end {
                None | Some(End::User | End::Exited(_)) => ToolStatus::NotRun,
                Some(End::Interrupted | End::Lost | End::Failed(_)) => ToolStatus::Unknown,
            };
        }
        Item::Tool { status, .. } if *status == ToolStatus::Running => {
            *status = ToolStatus::Unknown;
        }
        Item::Text {
            complete: false, ..
        } => (),
        _ => return false,
    }
    true
}

#[derive(Serialize, Deserialize)]
pub(super) struct Session {
    pub state: State,
    pub model: Option<(String, String, String)>,
    #[serde(skip)]
    pub items: Vec<Item>,
    #[serde(skip)]
    pub dirty: Vec<usize>,
    // First unsent byte for growing text; None replaces the whole item.
    #[serde(skip)]
    pub changed: BTreeMap<usize, Option<usize>>,
    #[serde(skip)]
    watchers: Vec<Weak<Watch>>,
    pub interruptible: bool,
    next_work: usize,
}

impl Session {
    pub fn new(interruptible: bool) -> Self {
        Self {
            state: State::Starting,
            model: None,
            items: Vec::new(),
            dirty: Vec::new(),
            changed: BTreeMap::new(),
            watchers: Vec::new(),
            interruptible,
            next_work: 1,
        }
    }

    pub fn watch(&mut self, watch: &Arc<Watch>) {
        watch.snapshot(
            self.items
                .iter()
                .cloned()
                .enumerate()
                .map(|(position, item)| ResponseBody::Item { position, item })
                .collect(),
        );
        self.watchers.retain(|w| w.strong_count() > 0);
        self.watchers.push(Arc::downgrade(watch));
    }

    pub fn publish(&mut self) {
        let changed = std::mem::take(&mut self.changed);
        if changed.is_empty() || self.watchers.is_empty() {
            return;
        }
        let rows: Arc<[_]> = changed
            .into_iter()
            .map(|(position, offset)| {
                let item = &self.items[position];
                if let (Item::Text { text, complete, .. }, Some(start)) = (item, offset) {
                    ResponseBody::Append {
                        position,
                        text: text[start..].into(),
                        complete: *complete,
                    }
                } else {
                    ResponseBody::Item {
                        position,
                        item: item.clone(),
                    }
                }
            })
            .collect();
        Watch::publish(&mut self.watchers, &rows);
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

    pub fn apply(&mut self, change: Change) {
        match change {
            Change::Ready(model) => {
                self.model = Some(model);
                self.state = State::Ready;
            }
            Change::Begin => {
                self.begin(None);
            }
            Change::InterruptFailed => {
                if let State::Interrupting(work) = self.state {
                    self.state = State::Working(work);
                }
            }
            Change::Add(item) => self.add(item),
            Change::Append(index, delta) => {
                let Item::Text { text, .. } = &mut self.items[index] else {
                    unreachable!()
                };
                self.changed.entry(index).or_insert(Some(text.len()));
                text.push_str(&delta);
            }
            Change::ReplaceText(index, content) => {
                let Item::Text { text, .. } = &mut self.items[index] else {
                    unreachable!()
                };
                if content.starts_with(text.as_str()) {
                    self.changed.entry(index).or_insert(Some(text.len()));
                } else {
                    self.changed.insert(index, None);
                }
                *text = content;
            }
            Change::CompleteText(index) => {
                if let Item::Text { text, complete, .. } = &mut self.items[index] {
                    self.changed.entry(index).or_insert(Some(text.len()));
                    *complete = true;
                    self.dirty.push(index);
                }
            }
            Change::ToolStarted(index) => {
                let Item::Tool { status, .. } = &mut self.items[index] else {
                    unreachable!()
                };
                *status = ToolStatus::Running;
                self.changed.insert(index, None);
                self.dirty.push(index);
            }
            Change::ToolProgress(index, content) => {
                let Item::Tool { result, .. } = &mut self.items[index] else {
                    unreachable!()
                };
                *result = content;
                self.changed.insert(index, None);
            }
            Change::ToolFinished(index, outcome, content) => {
                let Item::Tool { status, result, .. } = &mut self.items[index] else {
                    unreachable!()
                };
                *status = outcome;
                *result = content;
                self.changed.insert(index, None);
                self.dirty.push(index);
            }
            Change::CloseItems => self.close_items(),
            Change::Finish(outcome) => self.finish(outcome),
        }
    }

    fn add(&mut self, item: Item) {
        let index = self.items.len();
        if !matches!(item, Item::Text { .. }) {
            self.dirty.push(index);
        }
        self.changed.insert(index, None);
        self.items.push(item);
    }

    fn close_items(&mut self) {
        let end = match &self.state {
            State::Ending { reason, .. } => Some(reason),
            _ => None,
        };
        for (index, item) in self.items.iter_mut().enumerate().rev() {
            if matches!(item, Item::Outcome(_)) {
                break;
            }
            if close(item, end) {
                if matches!(item, Item::Tool { .. }) {
                    self.changed.insert(index, None);
                }
                self.dirty.push(index);
            }
        }
    }

    fn finish(&mut self, outcome: Outcome) {
        self.close_items();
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
