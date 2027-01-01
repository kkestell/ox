use std::collections::{BTreeMap, BTreeSet};
use std::iter;
use std::ops::Range;
use std::sync::mpsc::Sender;
use std::sync::{Arc, Weak};

use anyhow::{Context, Result, anyhow, ensure};
pub(super) use ox_harness::{
    Author, Image, ImageData, Item, Message, Outcome, Setting, ToolStatus,
};
use ox_harness::{Change, MODEL, Usage};
use ox_protocol::{
    Approval, Decision, Output, ResponseBody, SessionInfo, SessionState, SessionTitle, Span,
};
pub(super) use ox_protocol::{Prompt, Stop};
use serde::{Deserialize, Serialize};

use super::pending::Pending;
use crate::server::Watch;

/// The title a session gets from the first of its user's prompts to give one. A blank `text`, as
/// with only images, gives none.
fn title(text: &str) -> String {
    text.trim_start()
        .lines()
        .next()
        .unwrap_or_default()
        .chars()
        .take(SessionTitle::LONGEST)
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

/// What tool calls did, by the work and ID of each.
pub(super) type Outputs = BTreeMap<(usize, String), Output>;

fn called(((work, call), output): (&(usize, String), &Output)) -> ResponseBody {
    ResponseBody::Called {
        work: *work,
        call: call.clone(),
        output: output.clone(),
    }
}

/// The work each of `items`, a conversation's from its first, belongs to.
fn works(items: &[Item]) -> impl Iterator<Item = usize> {
    items.iter().scan(1, |next, item| {
        let work = *next;
        *next += usize::from(matches!(item, Item::Outcome(_)));
        Some(work)
    })
}

/// The positions of `span` in a conversation of `length` items.
fn positions(span: Span, length: usize) -> Range<usize> {
    let (end, count) = match span {
        Span::Newest(count) => (length, count.unwrap_or(length)),
        Span::Earlier { before, count } => (before.min(length), count),
    };
    end.saturating_sub(count)..end
}

/// The rows that show `span` of a conversation's `items`, and what their calls did according to
/// `outputs`. A call without an item yet counts as one of them.
pub(super) fn rows(items: &[Item], outputs: &Outputs, span: Span) -> Vec<ResponseBody> {
    let positions = positions(span, items.len());
    let mut elsewhere = BTreeSet::new();
    let mut rows = Vec::new();
    for (position, (item, work)) in items.iter().zip(works(items)).enumerate() {
        if positions.contains(&position) {
            rows.push(ResponseBody::Item {
                position,
                work,
                prompt: None,
                item: item.clone(),
            });
        } else if let Item::Tool { id, .. } = item {
            elsewhere.insert((work, id.as_str()));
        }
    }
    let shown = |((work, call), _): &(&(usize, String), &Output)| {
        !elsewhere.contains(&(*work, call.as_str()))
    };
    rows.extend(outputs.iter().filter(shown).map(called));
    rows
}

/// What the user, the agent or another session says in `item`, and whether it is the user, if one
/// does.
pub(super) fn said(item: &Item) -> Option<(bool, &str)> {
    match item {
        Item::Message(Message { from, text, .. }) => match from {
            Author::User => Some((true, text)),
            Author::Session(_) => Some((false, text)),
            Author::Ox | Author::Command { .. } | Author::Job { .. } => None,
        },
        Item::Text {
            text,
            thinking: false,
            ..
        } => Some((false, text)),
        Item::Text { .. } | Item::Tool { .. } | Item::Outcome(_) => None,
    }
}

/// The row that shows the messages `waiting` in a snapshot, if there are any.
pub(super) fn untaken(waiting: &[Prompt]) -> Option<ResponseBody> {
    (!waiting.is_empty()).then(|| ResponseBody::Waiting {
        prompts: waiting.into(),
    })
}

/// Who takes part in a turn.
#[derive(Clone, Copy, Default)]
struct Part {
    user: bool,
    parent: bool,
}

/// Who takes part in each of `turns`, the session's from its first.
fn parts(turns: &[&[Item]]) -> Vec<Part> {
    let mut parts: Vec<Part> = Vec::new();
    for turn in turns {
        let mut part = Part::default();
        for item in *turn {
            let Item::Message(message) = item else {
                continue;
            };
            let joined = match message.from {
                Author::User => Part {
                    user: true,
                    parent: false,
                },
                Author::Session(_) => Part {
                    user: false,
                    parent: true,
                },
                // The agent asked for it, so it alone says what the user should hear.
                Author::Job { .. } => Part::default(),
                Author::Ox => parts.last().copied().unwrap_or_default(),
                // None yet for a command of this turn, whose part the rest of the turn decides.
                Author::Command { work, .. } => parts.get(work - 1).copied().unwrap_or_default(),
            };
            part.user |= joined.user;
            part.parent |= joined.parent;
        }
        parts.push(part);
    }
    parts
}

/// The turns of `items`, the last of which is under way or without its outcome.
fn turns(items: &[Item]) -> Vec<&[Item]> {
    items
        .split(|item| matches!(item, Item::Outcome(_)))
        .collect()
}

/// What a child tells its parent once the turn that ends `items` has: how it ended and the
/// child's answers since it last told. Once the user takes part in a turn its answers are the
/// user's, and the parent learns only that it ended. A turn only the user took part in is none
/// of the parent's. The end of a shell command is for whoever took part in the turn that started
/// it. A completed turn tells nothing while there is such an end for the parent to come, as it
/// begins another turn. `awaited` has the work that started each command whose end is to come.
pub(super) fn report(items: &[Item], awaited: &[usize]) -> Option<String> {
    let Item::Outcome(outcome) = items.last()? else {
        return None;
    };
    // Each with its outcome.
    let turns: Vec<_> = items
        .split_inclusive(|item| matches!(item, Item::Outcome(_)))
        .collect();
    let parts = parts(&turns);
    // The work that started each command and the turn that heard of its end.
    let mut commands: Vec<_> = awaited.iter().map(|&work| (work, usize::MAX)).collect();
    for (turn, items) in turns.iter().enumerate() {
        commands.extend(items.iter().filter_map(|item| match item {
            Item::Message(Message {
                from: Author::Command { work, .. },
                ..
            }) => Some((*work, turn)),
            _ => None,
        }));
    }
    commands.retain(|&(work, _)| !parts[work - 1].user);
    let held = |turn: usize| {
        let awaits = |&(work, heard): &(usize, usize)| work <= turn + 1 && turn < heard;
        turns[turn].last() == Some(&Item::Outcome(Outcome::Completed))
            && !parts[turn].user
            && commands.iter().any(awaits)
    };
    let users = |turn: usize| parts[turn].user && !parts[turn].parent;
    let last = turns.len() - 1;
    if users(last) || held(last) {
        return None;
    }
    // Work Ox had to continue after a restart is one turn with what came before.
    let continued = |turn: usize| matches!(turns[turn].first(), Some(Item::Message(message)) if message.from == Author::Ox);
    let untold = (0..last)
        .rev()
        .filter(|&turn| !users(turn))
        .take_while(|&turn| held(turn) || continued(turn + 1));
    let mut answers: Vec<_> = iter::once(last).chain(untold).collect();
    answers.retain(|&turn| !parts[turn].user);
    let mut report = if parts[last].user {
        "Turn ended. The user took part, so the answer went to them.".into()
    } else {
        outcome.to_string()
    };
    for item in answers.iter().rev().flat_map(|&turn| turns[turn]) {
        if let Item::Text {
            text,
            thinking: false,
            complete: true,
        } = item
        {
            report.push_str("\n\n");
            report.push_str(text);
        }
    }
    Some(report)
}

/// Who hears that `failure` kept the agent of a session with `parent` from the messages in
/// `waiting`: whether the user, who also hears for a session without a parent, and what to tell
/// the parent, whom any message but the user's concerns.
pub(super) fn undelivered(
    parent: Option<i64>,
    waiting: &[Prompt],
    failure: &str,
) -> (bool, Option<String>) {
    let mut authors = waiting.iter().map(|prompt| &prompt.message.from);
    let user = match parent {
        Some(_) => authors.clone().any(|from| *from == Author::User),
        None => !waiting.is_empty(),
    };
    let tells = parent.is_some() && authors.any(|from| *from != Author::User);
    (
        user,
        tells.then(|| format!("Stopped before its next turn: {failure}")),
    )
}

pub(super) fn close(item: &mut Item, stop: Option<&Stop>) -> bool {
    match item {
        Item::Tool { status, .. } if *status == ToolStatus::Pending => {
            *status = match stop {
                None | Some(Stop::Parked | Stop::Exited(_)) => ToolStatus::NotRun,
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

/// What the next save writes besides the state, settings and conversation.
#[derive(Default)]
pub(super) struct Unsaved {
    /// Positions of new and changed items.
    pub items: BTreeSet<usize>,
    /// Keys of new outputs.
    pub outputs: Vec<(usize, String)>,
    /// IDs of prompts the agent took, to delete.
    pub taken: Vec<i64>,
    /// Whether to delete the user's prompts waiting and record a pause.
    pub paused: bool,
    /// Positions of the outcomes of a child's ended turns, to report to its parent.
    pub ended: Vec<usize>,
    /// Why the messages waiting reached no agent, to tell the parent.
    pub undelivered: Option<String>,
}

/// Leave for a tool call to run, which its turn takes back by ending.
pub(super) struct Permit {
    /// The work the turn is.
    pub work: usize,
    turn: Weak<()>,
}

impl Permit {
    pub fn ended(&self) -> bool {
        self.turn.strong_count() == 0
    }
}

/// The work under way, which the agent's tool calls belong to.
struct Turn {
    work: usize,
    alive: Arc<()>,
    /// Calls waiting for the user's approval, oldest first. Ending the turn drops them, which
    /// tells their callers.
    asking: Vec<(Approval, Sender<Result<Permit>>)>,
    /// Whether the agent asked to notify the user of its end.
    notify: bool,
}

impl Turn {
    fn permit(&self) -> Permit {
        Permit {
            work: self.work,
            turn: Arc::downgrade(&self.alive),
        }
    }
}

/// What to send watchers for a changed transcript position.
#[derive(Clone, Copy)]
enum Update {
    Whole,
    /// First unsent byte of growing text.
    Append(usize),
    /// A new message, with the ID it had while waiting.
    Taken(i64),
}

pub(super) struct Session {
    /// The session to report to.
    pub parent: Option<i64>,
    pub state: State,
    /// Present while the state is `Working`.
    turn: Option<Turn>,
    /// Whether the calls waiting for approval changed since the last publish.
    asked: bool,
    /// Stored settings until startup ends, then those the agent reports.
    pub settings: Vec<Setting>,
    /// The settings the user chose since. While there are any, the agent begins no work on
    /// a message.
    pub pending: Pending,
    /// Settings the agent reported during startup.
    reported: Vec<Setting>,
    /// Stored values to apply once the agent starts.
    unapplied: Vec<(String, String)>,
    /// The stored value to ask the starting agent for next.
    pub next: Option<(String, String)>,
    /// Why the starting agent last refused a stored value.
    refused: Option<String>,
    /// The ID of what the user has yet to see, if anything.
    unread: Option<String>,
    /// The title the agent gave it, or else one from the user's first prompt with text. Empty
    /// before either.
    pub title: String,
    /// The percentage of its context window that the conversation takes up on the model in
    /// `settings`, if its agent has told.
    pub context: Option<u32>,
    pub items: Vec<Item>,
    pub outputs: Outputs,
    /// The outputs watchers have yet to hear of.
    fresh: Outputs,
    changed: BTreeMap<usize, Update>,
    pub watchers: Vec<Weak<Watch>>,
    /// Whether the user stopped the agent or its work and has not prompted it since.
    paused: bool,
    /// Whether the user stopped the latest work, even if they have prompted the agent since.
    stopped: bool,
    /// The conversation the agent reported it saved, to resume.
    pub conversation: Option<String>,
    /// The saved messages waiting for the agent to take them, oldest first.
    waiting: Vec<Prompt>,
    /// `waiting` as of the last publish.
    published: Vec<Prompt>,
    /// Steers the agent holds, including any cancelled since.
    offered: Vec<Prompt>,
    unsaved: Unsaved,
    next_work: usize,
    /// What the agent told of its subscription, or why it couldn't, that `oxd` has yet to take.
    pub usage: Vec<Result<Usage, String>>,
}

impl Session {
    pub fn new(
        parent: Option<i64>,
        settings: Vec<Setting>,
        pending: Pending,
        unread: Option<String>,
        items: Vec<Item>,
        waiting: Vec<Prompt>,
    ) -> Self {
        let next_work = 1 + items
            .iter()
            .filter(|item| matches!(item, Item::Outcome(_)))
            .count();
        Self {
            parent,
            state: State::Starting,
            turn: None,
            asked: false,
            unapplied: (settings.iter())
                .map(|s| (s.id.clone(), s.value.clone()))
                .collect(),
            settings,
            pending,
            reported: Vec::new(),
            next: None,
            refused: None,
            unread,
            title: String::new(),
            context: None,
            items,
            outputs: Outputs::new(),
            fresh: Outputs::new(),
            changed: BTreeMap::new(),
            watchers: Vec::new(),
            paused: false,
            stopped: false,
            conversation: None,
            waiting,
            published: Vec::new(),
            offered: Vec::new(),
            unsaved: Unsaved::default(),
            next_work,
            usage: Vec::new(),
        }
    }

    /// What the session's summary shows that can change.
    pub fn shown(&self) -> impl PartialEq + use<> {
        (
            self.title.clone(),
            self.state.clone(),
            self.settings.clone(),
            self.pending.clone(),
            self.paused,
            self.asking(),
            self.unread.clone(),
            self.context,
        )
    }

    pub fn unsaved(&self) -> &Unsaved {
        &self.unsaved
    }

    /// Have `write` save the session and return whether that gave its parent a report to take.
    /// Returns the parent if so.
    pub fn save(&mut self, write: impl FnOnce(&Self) -> Result<bool>) -> Result<Option<i64>> {
        let reported = write(self)?;
        self.unsaved = Unsaved::default();
        Ok(self.parent.filter(|_| reported))
    }

    pub fn summarize(&self, info: &mut SessionInfo) {
        info.state = self.state.summary();
        info.paused = self.paused;
        info.asking = self.asking();
        info.unread.clone_from(&self.unread);
        info.settings.clone_from(&self.settings);
        self.pending.summarize(info);
        info.title.clone_from(&self.title);
        info.context = self.context;
    }

    /// Send `watch` the items in `span`, and every change from then on if it has the newest.
    pub fn watch(&mut self, watch: &Arc<Watch>, span: Span) {
        let mut rows = rows(&self.items, &self.outputs, span);
        if let Span::Newest(_) = span {
            rows.extend(untaken(&self.waiting));
            rows.extend(self.asking().then(|| self.approvals()));
            self.watchers.retain(|w| w.strong_count() > 0);
            self.watchers.push(Arc::downgrade(watch));
        }
        watch.snapshot(rows);
    }

    /// What watchers have yet to hear.
    pub fn updates(&self) -> impl Iterator<Item = ResponseBody> {
        let changed = self.changed.iter().map(|(&position, &update)| {
            let item = &self.items[position];
            if let (Item::Text { text, complete, .. }, Update::Append(start)) = (item, update) {
                ResponseBody::Append {
                    position,
                    text: text[start..].into(),
                    complete: *complete,
                }
            } else {
                ResponseBody::Item {
                    position,
                    work: works(&self.items)
                        .nth(position)
                        .expect("an item's position"),
                    prompt: match update {
                        Update::Taken(id) => Some(id),
                        Update::Whole | Update::Append(_) => None,
                    },
                    item: item.clone(),
                }
            }
        });
        let requeued = self.published != self.waiting;
        changed
            .chain(self.fresh.iter().map(called))
            .chain(requeued.then(|| ResponseBody::Waiting {
                prompts: self.waiting.clone(),
            }))
            .chain(self.asked.then(|| self.approvals()))
    }

    pub fn publish(&mut self) {
        if !self.watchers.is_empty() {
            let rows: Arc<[_]> = self.updates().collect();
            if !rows.is_empty() {
                Watch::publish(&mut self.watchers, &rows);
            }
        }
        self.changed.clear();
        self.fresh.clear();
        self.published.clone_from(&self.waiting);
        self.asked = false;
    }

    fn asking(&self) -> bool {
        self.turn
            .as_ref()
            .is_some_and(|turn| !turn.asking.is_empty())
    }

    fn approvals(&self) -> ResponseBody {
        let asking = self.turn.iter().flat_map(|turn| &turn.asking);
        ResponseBody::Approvals {
            approvals: asking.map(|(approval, _)| approval.clone()).collect(),
        }
    }

    /// Give `caller` leave to run a tool call in the turn under way: at once, or if the user
    /// allows `approval`.
    pub fn call(&mut self, approval: Option<Approval>, caller: Sender<Result<Permit>>) {
        let Some(turn) = &mut self.turn else {
            let _ = caller.send(Err(anyhow!("tools only run during your turn")));
            return;
        };
        if let Some(approval) = approval {
            turn.asking.push((approval, caller));
            self.asked = true;
        } else {
            let _ = caller.send(Ok(turn.permit()));
        }
    }

    /// Record what the tool call `call` of `work`, which may have ended since, did.
    pub fn called(&mut self, work: usize, call: String, output: Output) {
        let key = (work, call);
        self.unsaved.outputs.push(key.clone());
        self.fresh.insert(key.clone(), output.clone());
        self.outputs.insert(key, output);
    }

    pub fn unread(&self) -> Option<&str> {
        self.unread.as_deref()
    }

    /// Mark `unread` read, unless something came since.
    pub fn read(&mut self, unread: &str) {
        self.unread.take_if(|current| current == unread);
    }

    /// Mark the session unread for something new.
    fn mark(&mut self) {
        self.unread = Some(uuid::Uuid::new_v4().to_string());
    }

    /// Have the end of the turn under way marked unread. Fails if there is none or its
    /// answers go to the parent.
    pub fn notify(&mut self) -> Result<()> {
        let answers_user = self.parent.is_none() || self.part().user;
        let turn = (self.turn.as_mut()).context("tools only run during your turn")?;
        ensure!(
            answers_user,
            "this turn answers the session that started you, not the user"
        );
        turn.notify = true;
        Ok(())
    }

    /// Change the title to one the agent gave. Fails for a child, which goes by its name.
    pub fn rename(&mut self, title: SessionTitle) -> Result<()> {
        ensure!(
            self.parent.is_none(),
            "a child session goes by its name, which can’t change"
        );
        self.title = title.into();
        Ok(())
    }

    /// Who takes part in the turn under way.
    fn part(&self) -> Part {
        parts(&turns(&self.items)).pop().unwrap_or_default()
    }

    /// Allow or deny the call waiting for `approval`, if it still does.
    pub fn answer(&mut self, approval: &str, decision: &Decision) -> bool {
        let Some(turn) = &mut self.turn else {
            return false;
        };
        let mut asking = turn.asking.iter();
        let Some(index) = asking.position(|(asked, _)| asked.id == approval) else {
            return false;
        };
        let (_, caller) = turn.asking.remove(index);
        let _ = caller.send(match decision {
            Decision::Allow => Ok(turn.permit()),
            Decision::Deny { reason } if reason.is_empty() => {
                Err(anyhow!("the user denied this call"))
            }
            Decision::Deny { reason } => Err(anyhow!("the user denied this call: {reason}")),
        });
        self.asked = true;
        true
    }

    /// Change the state, which ends any turn under way and, to work, starts one.
    fn enter(&mut self, state: State) {
        self.asked |= self.asking();
        self.turn = if let State::Working(work) = state {
            Some(Turn {
                work,
                alive: Arc::default(),
                asking: Vec::new(),
                notify: false,
            })
        } else {
            None
        };
        self.state = state;
    }

    /// Replace the messages waiting with those saved, none of which are held by a pause.
    pub fn wait(&mut self, waiting: Vec<Prompt>) {
        if !waiting.is_empty() {
            self.paused = false;
        }
        self.waiting = waiting;
    }

    pub fn waiting(&self) -> &[Prompt] {
        &self.waiting
    }

    /// Choose `value` for the setting `id`, for the agent to apply once it is ready.
    pub fn choose(&mut self, id: String, value: String) -> Result<()> {
        self.pending.choose(&self.settings, id, value)
    }

    /// The setting and value to ask the agent for, if it is ready and one is pending.
    pub fn ask(&mut self) -> Option<(String, String)> {
        if self.state != State::Ready {
            return None;
        }
        self.pending.ask(&self.settings)
    }

    /// The message to begin work on next: the oldest waiting, a queued one only if there is no
    /// other. Work that failed holds the queue until later work ends otherwise, as what failed it
    /// could fail every queued prompt in turn.
    pub fn upcoming(&self) -> Option<&Prompt> {
        let held = matches!(self.items.last(), Some(Item::Outcome(Outcome::Failed(_))));
        let oldest = self.waiting().iter().min_by_key(|prompt| prompt.queued)?;
        (!oldest.queued || !held).then_some(oldest)
    }

    /// Begin work on the [`upcoming`](Self::upcoming) prompt, if the agent is ready and on the
    /// settings chosen.
    pub fn prompt(&mut self) -> Option<Prompt> {
        if self.state != State::Ready || !self.pending.is_empty() {
            return None;
        }
        let prompt = self.upcoming()?.clone();
        self.begin();
        self.take(prompt.clone());
        Some(prompt)
    }

    /// Offer the working agent the oldest prompt waiting that is not queued and it does not hold.
    pub fn steer(&mut self) -> Option<Prompt> {
        if !matches!(self.state, State::Working(_)) {
            return None;
        }
        let held = |prompt: &&Prompt| !self.offered.iter().any(|steer| steer.id == prompt.id);
        let mut steers = self.waiting.iter().filter(|prompt| !prompt.queued);
        let steer = steers.find(held)?.clone();
        self.offered.push(steer.clone());
        Some(steer)
    }

    fn take(&mut self, prompt: Prompt) {
        self.waiting.retain(|waiting| waiting.id != prompt.id);
        self.unsaved.taken.push(prompt.id);
        if self.title.is_empty() && prompt.message.from == Author::User {
            self.title = title(&prompt.message.text);
        }
        self.add(Item::Message(prompt.message), Update::Taken(prompt.id));
    }

    /// Drop the user's prompts waiting and hold the other messages until the user's next
    /// prompt. The agent may still take those it has.
    fn pause(&mut self) {
        self.waiting.clear();
        self.paused = true;
        self.stopped = true;
        self.unsaved.paused = true;
    }

    fn begin(&mut self) {
        self.stopped = false;
        self.enter(State::Working(self.next_work));
        self.next_work += 1;
    }

    /// Interrupt `work` for the user.
    pub fn interrupt(&mut self, work: usize) -> bool {
        let interrupting = self.state == State::Working(work) && self.cancel();
        if interrupting {
            self.pause();
        }
        interrupting
    }

    /// Interrupt any work under way, which pauses nothing.
    pub fn cancel(&mut self) -> bool {
        let State::Working(work) = self.state else {
            return false;
        };
        self.enter(State::Interrupting(work));
        true
    }

    /// Apply `change`. Fails if the agent started without a setting chosen for it.
    pub fn apply(&mut self, change: Change) -> Result<()> {
        match change {
            Change::Ready(settings) => {
                self.reported = settings;
                self.apply_stored()?;
            }
            Change::Settings(settings) if self.state == State::Starting => {
                self.reported = settings;
            }
            Change::Settings(settings) => drop(self.adopt(settings)),
            // A stored value the agent refuses at startup is dropped, unless it was chosen.
            Change::Configured(result) if self.state == State::Starting => {
                self.refused = result.err().or(self.refused.take());
                self.apply_stored()?;
            }
            Change::Configured(result) => self.pending.answered(&self.settings, result),
            Change::Usage(usage) => self.usage.push(usage),
            Change::Context(context) => self.context = context,
            Change::Begin => {
                if self.state == State::Ready {
                    self.begin();
                }
            }
            Change::InterruptFailed => {
                if let State::Interrupting(work) = self.state {
                    self.enter(State::Working(work));
                }
            }
            Change::Taken(id) => {
                let held = self.offered.iter().position(|steer| steer.id == id);
                let steer = self.offered.remove(held.expect("offered to the agent"));
                self.take(steer);
            }
            Change::Add(item) => self.add(item, Update::Whole),
            Change::Append(index, delta) => {
                let Item::Text { text, .. } = &mut self.items[index] else {
                    unreachable!()
                };
                self.changed
                    .entry(index)
                    .or_insert(Update::Append(text.len()));
                text.push_str(&delta);
            }
            Change::ReplaceText(index, content) => {
                let Item::Text { text, .. } = &mut self.items[index] else {
                    unreachable!()
                };
                if content.starts_with(text.as_str()) {
                    self.changed
                        .entry(index)
                        .or_insert(Update::Append(text.len()));
                } else {
                    self.changed.insert(index, Update::Whole);
                }
                *text = content;
            }
            Change::CompleteText(index) => {
                if let Item::Text { text, complete, .. } = &mut self.items[index] {
                    self.changed
                        .entry(index)
                        .or_insert(Update::Append(text.len()));
                    *complete = true;
                    self.unsaved.items.insert(index);
                }
            }
            Change::ToolStarted(index) => {
                let Item::Tool { status, .. } = &mut self.items[index] else {
                    unreachable!()
                };
                *status = ToolStatus::Running;
                self.changed.insert(index, Update::Whole);
                self.unsaved.items.insert(index);
            }
            Change::ToolFinished(index, outcome, content) => {
                let Item::Tool {
                    id, status, result, ..
                } = &mut self.items[index]
                else {
                    unreachable!()
                };
                *status = outcome;
                // Ox records the output before answering the agent. Keep the agent's copy
                // only as a fallback or to explain a failure.
                *result = if outcome == ToolStatus::Succeeded
                    && let State::Working(work) | State::Interrupting(work) = self.state
                    && self.outputs.contains_key(&(work, id.clone()))
                {
                    Vec::new()
                } else {
                    content
                };
                self.changed.insert(index, Update::Whole);
                self.unsaved.items.insert(index);
            }
            Change::Finish(outcome) => self.finish(outcome),
            Change::Saved(conversation) => self.conversation = Some(conversation),
        }
        Ok(())
    }

    /// Replace the settings by those the agent runs on now. Returns the old ones.
    fn adopt(&mut self, settings: Vec<Setting>) -> Vec<Setting> {
        let old = std::mem::replace(&mut self.settings, settings);
        let model = |settings: &[Setting]| {
            let model = settings.iter().find(|setting| setting.id == MODEL);
            model.map(|model| model.value.clone())
        };
        // Another model has another window.
        if model(&old) != model(&self.settings) {
            self.context = None;
        }
        old
    }

    /// Ask the started agent for the next stored value it offers and lacks, or end startup.
    fn apply_stored(&mut self) -> Result<()> {
        // In the agent's order, as one setting's choices can depend on those before it.
        let next = |session: &Self| {
            let mut reported = session.reported.iter();
            reported.find_map(|s| session.unapplied.iter().position(|(id, _)| *id == s.id))
        };
        while let Some(index) = next(self) {
            let (id, value) = self.unapplied.remove(index);
            let offered = self.reported.iter().any(|s| {
                s.id == id && s.value != value && s.choices.iter().any(|c| c.value == value)
            });
            if offered {
                self.next = Some((id, value));
                return Ok(());
            }
        }
        let reported = std::mem::take(&mut self.reported);
        let stored = self.adopt(reported);
        for Setting { id, value, .. } in stored.iter().filter(|s| s.choices.is_empty()) {
            let actual = self.settings.iter().find(|s| s.id == *id);
            let actual = actual.with_context(|| format!("the agent has no setting {id}"))?;
            let offered: Vec<_> = actual.choices.iter().map(|c| c.value.as_str()).collect();
            let refused = self.refused.as_ref();
            ensure!(
                actual.value == *value,
                "the agent set {id} to {}, not {value}. It offers {}{}",
                actual.value,
                offered.join(", "),
                refused.map_or_else(String::new, |error| format!(". It refused: {error}"))
            );
        }
        self.state = State::Ready;
        self.pending.settle(&self.settings);
        Ok(())
    }

    fn add(&mut self, item: Item, update: Update) {
        let index = self.items.len();
        if !matches!(item, Item::Text { .. }) {
            self.unsaved.items.insert(index);
        }
        self.changed.insert(index, update);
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
                    self.changed.insert(index, Update::Whole);
                }
                self.unsaved.items.insert(index);
            }
        }
    }

    fn finish(&mut self, outcome: Outcome) {
        self.offered.clear();
        self.close_items();
        let notify = self.turn.as_ref().is_some_and(|turn| turn.notify);
        let failed = self.parent.is_none() && matches!(outcome, Outcome::Failed(_));
        // The user knows of a turn they stopped.
        if !self.stopped && (notify || failed || self.part().user) {
            self.mark();
        }
        if self.parent.is_some() {
            self.unsaved.ended.push(self.items.len());
        }
        self.add(Item::Outcome(outcome), Update::Whole);
        if let State::Stopping { working, .. } = &mut self.state {
            *working = false;
        } else {
            self.enter(State::Ready);
        }
    }

    /// Stop the idle agent until a message needs it.
    pub fn park(&mut self) -> bool {
        self.end(Stop::Parked)
    }

    /// Stop the agent because of `error`.
    pub fn fail(&mut self, error: String) -> bool {
        self.end(Stop::Failed(error))
    }

    fn end(&mut self, reason: Stop) -> bool {
        let working = match self.state {
            State::Stopping { .. } | State::Stopped(_) => return false,
            State::Working(_) | State::Interrupting(_) => true,
            State::Starting | State::Ready => false,
        };
        self.enter(State::Stopping { reason, working });
        true
    }

    pub fn closed(&mut self, stop: Stop) {
        self.end(stop);
        if let State::Stopping {
            reason,
            working: true,
        } = &self.state
        {
            self.finish(match reason {
                Stop::Parked | Stop::Interrupted => Outcome::Interrupted,
                Stop::Failed(error) => Outcome::Failed(error.clone()),
                Stop::Exited(_) => Outcome::Failed("Agent exited during work".into()),
            });
        }
        if let State::Stopping { reason, .. } = &self.state {
            self.state = State::Stopped(reason.clone());
        }
    }

    /// Take over `waiting`, the messages saved for the session, whose agent has ended. Returns
    /// whether it failed, of which those the messages concern then hear.
    pub fn left(&mut self, waiting: Vec<Prompt>) -> bool {
        self.wait(waiting);
        let failure = match &self.state {
            State::Stopped(Stop::Failed(error)) => error.clone(),
            State::Stopped(Stop::Exited(exit)) => format!("the agent exited: {exit:?}"),
            _ => return false,
        };
        let (user, report) = undelivered(self.parent, &self.waiting, &failure);
        if user {
            self.mark();
        }
        self.unsaved.undelivered = report;
        true
    }
}
