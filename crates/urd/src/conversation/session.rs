use std::collections::{BTreeMap, VecDeque};
use std::sync::{Arc, Weak};

use serde::{Deserialize, Serialize};
use ur_harness::Change;
pub(super) use ur_harness::{Item, Outcome, Setting, ToolStatus};
pub(super) use ur_protocol::Stop;
use ur_protocol::{ResponseBody, SessionInfo, SessionState};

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

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(super) enum State {
    Starting,
    Ready,
    Working(usize),
    Interrupting(usize),
    Stopping { reason: Stop, working: bool },
    Stopped(Stop),
}

impl State {
    /// Whether the agent takes commands, neither starting nor stopping.
    pub fn running(&self) -> bool {
        matches!(self, Self::Ready | Self::Working(_) | Self::Interrupting(_))
    }

    pub fn summary(&self) -> SessionState {
        match self {
            Self::Starting => SessionState::Starting,
            Self::Ready => SessionState::Ready,
            Self::Working(work) => SessionState::Working { work: *work },
            Self::Interrupting(work) => SessionState::Interrupting(*work),
            Self::Stopping { .. } => SessionState::Stopping,
            Self::Stopped(stop) => SessionState::Stopped(stop.clone()),
        }
    }
}

pub(super) fn close(item: &mut Item, stop: Option<&Stop>) -> bool {
    match item {
        Item::Tool { status, .. } if *status == ToolStatus::Pending => {
            *status = match stop {
                None | Some(Stop::Parked | Stop::User | Stop::Exited(_)) => ToolStatus::NotRun,
                Some(Stop::Interrupted | Stop::Failed(_)) => ToolStatus::Unknown,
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

pub(super) struct Session {
    pub state: State,
    /// Stored settings until startup ends, then those the agent reports.
    pub settings: Vec<Setting>,
    /// Settings the agent reported during startup.
    reported: Vec<Setting>,
    /// Stored values to apply, in order, once the agent starts.
    unapplied: VecDeque<(String, String)>,
    /// The stored value to ask the starting agent for next.
    pub next: Option<(String, String)>,
    /// Whether the agent has yet to apply or refuse a setting.
    pub configuring: bool,
    /// The agent's answer to the requested setting, not yet given to the requester.
    pub configured: Option<Result<(), String>>,
    pub items: Vec<Item>,
    pub dirty: Vec<usize>,
    // First unsent byte for growing text; None replaces the whole item.
    pub changed: BTreeMap<usize, Option<usize>>,
    pub watchers: Vec<Weak<Watch>>,
    pub archived: bool,
    /// The conversation the agent reported it saved, to resume.
    pub conversation: Option<String>,
    /// Steers the agent has not taken, oldest first. Not saved.
    pub queued: Vec<String>,
    // Between publishes, Send only adds steers and agent output only removes them, so a
    // changed length is a changed queue.
    published: usize,
    next_work: usize,
}

impl Session {
    pub fn new(settings: Vec<Setting>, items: Vec<Item>) -> Self {
        let next_work = 1 + items
            .iter()
            .filter(|item| matches!(item, Item::Outcome(_)))
            .count();
        Self {
            state: State::Starting,
            unapplied: (settings.iter())
                .map(|s| (s.id.clone(), s.value.clone()))
                .collect(),
            settings,
            reported: Vec::new(),
            next: None,
            configuring: false,
            configured: None,
            items,
            dirty: Vec::new(),
            changed: BTreeMap::new(),
            watchers: Vec::new(),
            archived: false,
            conversation: None,
            queued: Vec::new(),
            published: 0,
            next_work,
        }
    }

    pub fn summarize(&self, info: &mut SessionInfo) {
        info.state = self.state.summary();
        info.archived = self.archived;
        info.settings.clone_from(&self.settings);
        if info.title.is_empty()
            && let Some(Item::User(text)) = self.items.last()
        {
            info.title = title(text);
        }
    }

    pub fn watch(&mut self, watch: &Arc<Watch>) {
        let queued = (!self.queued.is_empty()).then(|| ResponseBody::Queued {
            texts: self.queued.clone(),
        });
        watch.snapshot(
            self.items
                .iter()
                .cloned()
                .enumerate()
                .map(|(position, item)| ResponseBody::Item { position, item })
                .chain(queued)
                .collect(),
        );
        self.watchers.retain(|w| w.strong_count() > 0);
        self.watchers.push(Arc::downgrade(watch));
    }

    pub fn publish(&mut self) {
        let changed = std::mem::take(&mut self.changed);
        let requeued =
            std::mem::replace(&mut self.published, self.queued.len()) != self.queued.len();
        if changed.is_empty() && !requeued || self.watchers.is_empty() {
            return;
        }
        let queued = requeued.then(|| ResponseBody::Queued {
            texts: self.queued.clone(),
        });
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
            .chain(queued)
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

    pub fn steer(&mut self, steer: &str) -> bool {
        if !matches!(self.state, State::Working(_)) {
            return false;
        }
        self.queued.push(steer.to_owned());
        true
    }

    pub fn interrupt(&mut self, work: usize) -> bool {
        if self.state != State::Working(work) {
            return false;
        }
        self.state = State::Interrupting(work);
        true
    }

    pub fn apply(&mut self, change: Change) {
        match change {
            Change::Ready(settings) => {
                self.reported = settings;
                self.apply_stored();
            }
            Change::Settings(settings) if self.state == State::Starting => {
                self.reported = settings;
            }
            Change::Settings(settings) => self.settings = settings,
            // A stored value the agent refuses at startup is dropped.
            Change::Configured(result) => {
                self.configuring = false;
                if self.state == State::Starting {
                    self.apply_stored();
                } else {
                    self.configured = Some(result);
                }
            }
            Change::Begin => {
                self.begin(None);
            }
            Change::InterruptFailed => {
                if let State::Interrupting(work) = self.state {
                    self.state = State::Working(work);
                }
            }
            Change::Taken => {
                let steer = self.queued.remove(0);
                self.add(Item::User(steer));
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
            Change::Saved(conversation) => self.conversation = Some(conversation),
        }
    }

    /// Ask the started agent for the next stored value it offers and lacks, or end startup.
    fn apply_stored(&mut self) {
        while let Some((id, value)) = self.unapplied.pop_front() {
            let offered = self.reported.iter().any(|s| {
                s.id == id && s.value != value && s.choices.iter().any(|c| c.value == value)
            });
            if offered {
                self.next = Some((id, value));
                self.configuring = true;
                return;
            }
        }
        self.settings = std::mem::take(&mut self.reported);
        self.state = State::Ready;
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
        let stop = match &self.state {
            State::Stopping { reason, .. } => Some(reason),
            _ => None,
        };
        for (index, item) in self.items.iter_mut().enumerate().rev() {
            if matches!(item, Item::Outcome(_)) {
                break;
            }
            if close(item, stop) {
                if matches!(item, Item::Tool { .. }) {
                    self.changed.insert(index, None);
                }
                self.dirty.push(index);
            }
        }
    }

    fn finish(&mut self, outcome: Outcome) {
        self.queued.clear();
        self.close_items();
        self.add(Item::Outcome(outcome));
        if let State::Stopping { working, .. } = &mut self.state {
            *working = false;
        } else {
            self.state = State::Ready;
        }
    }

    pub fn stop(&mut self, reason: Stop) -> bool {
        let working = match self.state {
            State::Stopping { .. } | State::Stopped(_) => return false,
            State::Working(_) | State::Interrupting(_) => true,
            State::Starting | State::Ready => false,
        };
        self.state = State::Stopping { reason, working };
        true
    }

    pub fn closed(&mut self, stop: Stop) {
        self.stop(stop);
        if let State::Stopping {
            reason,
            working: true,
        } = &self.state
        {
            self.finish(match reason {
                Stop::Parked | Stop::User | Stop::Interrupted => Outcome::Interrupted,
                Stop::Failed(error) => Outcome::Failed(error.clone()),
                Stop::Exited(_) => Outcome::Failed("Agent exited during work".into()),
            });
        }
        if let State::Stopping { reason, .. } = &self.state {
            self.state = State::Stopped(reason.clone());
        }
    }
}
