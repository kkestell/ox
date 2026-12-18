use std::collections::{BTreeMap, HashMap};
use std::io;

use gpui_kit::{Context, Focusable, ScrollStrategy, Window};
use ur_protocol::{
    HarnessInfo, Models, Request, RequestBody, Response, ResponseBody, SessionInfo, SessionState,
    Settings,
};

use super::{Client, Daemon, Link, Transcript};

pub(super) const LIST: u64 = 1;
pub(super) const HARNESSES: u64 = 2;

pub(super) enum Pending {
    Start {
        select: bool,
    },
    Action {
        session: i64,
        open: u64,
        send: bool,
        /// Settings shown until urd applies or refuses them.
        settings: Option<Settings>,
    },
    Models {
        harness: String,
    },
}

pub(super) struct Watch {
    next: u64,
    pub harnesses: Vec<HarnessInfo>,
    /// What each harness offers, or why it couldn't say, by harness name.
    pub models: HashMap<String, Result<Models, String>>,
    snapshot: Option<BTreeMap<i64, SessionInfo>>,
    open: Option<u64>,
    loading: Option<Transcript>,
    started: Option<i64>,
    pub pending: HashMap<u64, Pending>,
}

impl Default for Watch {
    fn default() -> Self {
        Self {
            next: HARNESSES + 1,
            harnesses: Vec::new(),
            models: HashMap::new(),
            snapshot: Some(BTreeMap::new()),
            open: None,
            loading: None,
            started: None,
            pending: HashMap::new(),
        }
    }
}

impl Watch {
    /// Send `body` as a new request, whose reply `pending` describes.
    fn send(&mut self, link: &Link, body: RequestBody, pending: Pending) -> io::Result<()> {
        let id = self.next;
        self.next += 1;
        link.send(Request { id, body })?;
        self.pending.insert(id, pending);
        Ok(())
    }
}

/// Whether Send starts work, or steers the work in progress.
pub(super) fn accepts_send(state: &SessionState) -> bool {
    matches!(
        state,
        SessionState::Ready | SessionState::Stopped(_) | SessionState::Working { .. }
    )
}

impl Client {
    pub(super) fn online(&self) -> bool {
        matches!(&self.daemon, Daemon::Online {watch, ..} if watch.snapshot.is_none())
    }

    pub(super) fn can_start(&self) -> bool {
        let Daemon::Online { watch, .. } = &self.daemon else {
            return false;
        };
        watch.snapshot.is_none()
            && !watch.harnesses.is_empty()
            && watch.started.is_none()
            && !watch
                .pending
                .values()
                .any(|p| matches!(p, Pending::Start { .. }))
    }

    pub(super) fn action_target(&self) -> Option<&SessionInfo> {
        let Daemon::Online { watch, .. } = &self.daemon else {
            return None;
        };
        let id = self.selected?;
        if watch.open.is_none()
            || watch.loading.is_some()
            || watch
                .pending
                .values()
                .any(|p| matches!(p, Pending::Action {session, ..} if *session == id))
        {
            return None;
        }
        self.sessions.get(&id)
    }

    /// The settings to show for `info`: those requested, those in use, or the harness's default.
    pub(super) fn settings(&self, info: &SessionInfo) -> Option<Settings> {
        let Daemon::Online { watch, .. } = &self.daemon else {
            return info.settings.clone();
        };
        let requested = watch.pending.values().find_map(|p| match p {
            Pending::Action {
                session,
                settings: Some(settings),
                ..
            } if *session == info.id => Some(settings),
            _ => None,
        });
        let default = self.models(info).and_then(|m| m.as_ref().ok());
        let default = default.map(|m| &m.default);
        requested.or(info.settings.as_ref()).or(default).cloned()
    }

    /// What the harness of `info` offers, or why it couldn't say.
    pub(super) fn models(&self, info: &SessionInfo) -> Option<&Result<Models, String>> {
        match &self.daemon {
            Daemon::Online { watch, .. } => watch.models.get(&info.harness),
            _ => None,
        }
    }

    pub(super) fn can_send(&self, cx: &Context<Self>) -> bool {
        self.action_target()
            .is_some_and(|s| !s.archived && accepts_send(&s.state))
            && !self.composer.read(cx).value().trim().is_empty()
    }

    pub(super) fn submit(&mut self, cx: &mut Context<Self>) {
        if self.can_send(cx) {
            self.command(
                RequestBody::Send {
                    session: self.selected.unwrap(),
                    text: self.composer.read(cx).value().to_string(),
                },
                cx,
            );
        }
    }

    pub(super) fn interrupt(&mut self, displayed: Option<(i64, usize)>, cx: &mut Context<Self>) {
        if let Some(info) = self.action_target()
            && let SessionState::Working {
                work,
                interruptible: true,
            } = info.state
            && displayed.is_none_or(|target| target == (info.id, work))
        {
            self.command(
                RequestBody::Interrupt {
                    session: info.id,
                    work,
                },
                cx,
            );
        }
    }

    pub(super) fn command(&mut self, body: RequestBody, cx: &mut Context<Self>) {
        let Daemon::Online { link, watch, .. } = &mut self.daemon else {
            return;
        };
        let pending = match &body {
            RequestBody::StartSession { .. } => Pending::Start { select: true },
            RequestBody::Send { session, .. }
            | RequestBody::Interrupt { session, .. }
            | RequestBody::StopSession { session }
            | RequestBody::ArchiveSession { session, .. }
            | RequestBody::Configure { session, .. } => Pending::Action {
                session: *session,
                open: watch.open.unwrap(),
                send: matches!(body, RequestBody::Send { .. }),
                settings: match &body {
                    RequestBody::Configure { settings, .. } => Some(settings.clone()),
                    _ => None,
                },
            },
            _ => unreachable!(),
        };
        if let Err(error) = watch.send(link, body, pending) {
            self.disconnected(error.to_string(), cx);
        } else {
            self.command_notice = None;
        }
        cx.notify();
    }

    pub(super) fn select(
        &mut self,
        session: i64,
        focus: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self.online() {
            return;
        }
        let Daemon::Online { link, watch, .. } = &mut self.daemon else {
            return;
        };
        watch.started = None;
        for pending in watch.pending.values_mut() {
            if let Pending::Start { select } = pending {
                *select = false;
            }
        }
        if self.selected != Some(session) {
            self.selected = Some(session);
            self.transcript = Transcript::default();
            self.composer
                .update(cx, |state, cx| state.set_value("", window, cx));
        } else if watch.open.is_some() {
            return;
        }
        let id = watch.next;
        watch.next += 1;
        watch.open = Some(id);
        watch.loading = Some(Transcript::default());
        if let Err(error) = link.send(Request {
            id,
            body: RequestBody::OpenConversation { session },
        }) {
            self.disconnected(error.to_string(), cx);
            return;
        }
        self.sidebar.update(cx, |list, cx| {
            if let Some(ix) = list.delegate().index(session) {
                list.set_selected_index(Some(ix), window, cx);
                list.scroll_to_item(ix, ScrollStrategy::Nearest, window, cx);
            }
        });
        if focus && !self.sessions[&session].archived {
            self.composer.focus_handle(cx).focus(window, cx);
        }
        self.show_settings(window, cx);
        cx.notify();
    }

    pub(super) fn loading(&self) -> bool {
        matches!(&self.daemon, Daemon::Online {watch, ..} if watch.loading.is_some())
    }

    pub(super) fn receive(
        &mut self,
        reply: Response,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> io::Result<()> {
        let Daemon::Online { link, watch, .. } = &mut self.daemon else {
            return Err(io::Error::other("connection retired"));
        };
        let Response { id, body } = reply;
        let mut choose = None;
        if id == HARNESSES {
            let ResponseBody::Harnesses { harnesses } = body else {
                return Err(io::Error::other("expected harnesses"));
            };
            for harness in &harnesses {
                let body = RequestBody::ListModels {
                    harness: harness.id.clone(),
                };
                let harness = harness.name.clone();
                watch.send(link, body, Pending::Models { harness })?;
            }
            watch.harnesses = harnesses;
        } else if id == LIST {
            match body {
                ResponseBody::Session { session } => {
                    if let Some(snapshot) = &mut watch.snapshot {
                        snapshot.insert(session.id, session);
                        return Ok(());
                    }
                    let key = session.id;
                    if watch.started == Some(key) {
                        choose = Some((key, true));
                    }
                    let archived = session.archived;
                    if self
                        .sessions
                        .insert(key, session)
                        .is_none_or(|old| old.archived != archived)
                    {
                        self.group(window, cx);
                    }
                }
                ResponseBody::SnapshotEnd => {
                    self.sessions = watch
                        .snapshot
                        .take()
                        .ok_or_else(|| io::Error::other("unexpected session snapshot"))?;
                    self.group(window, cx);
                    let last = self.selected.filter(|id| self.sessions.contains_key(id));
                    let newest = self.sessions.values().rev().find(|s| !s.archived);
                    if let Some(key) = last.or(newest.map(|s| s.id)) {
                        choose = Some((key, last.is_none()));
                    } else {
                        self.selected = None;
                        self.transcript = Transcript::default();
                    }
                }
                _ => return Err(io::Error::other("expected sessions")),
            }
        } else if Some(id) == watch.open {
            match body {
                ResponseBody::Error { message } => {
                    watch.loading = None;
                    watch.open = None;
                    self.command_notice = Some(format!("Couldn’t open conversation: {message}"));
                }
                ResponseBody::SnapshotEnd => {
                    self.transcript = watch
                        .loading
                        .take()
                        .ok_or_else(|| io::Error::other("unexpected item snapshot"))?;
                    self.transcript.show(cx);
                }
                body => {
                    if let Some(loading) = &mut watch.loading {
                        loading.apply(body, cx)?;
                        return Ok(());
                    }
                    self.transcript.apply(body, cx)?;
                }
            }
        } else if let Some(pending) = watch.pending.remove(&id) {
            choose = self.completed(pending, body, window, cx)?;
        } else {
            return Ok(());
        }
        if let Some((session, focus)) = choose {
            self.select(session, focus, window, cx);
        }
        self.show_settings(window, cx);
        cx.notify();
        Ok(())
    }

    /// Apply the reply to a request, and return the session to select.
    fn completed(
        &mut self,
        pending: Pending,
        body: ResponseBody,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> io::Result<Option<(i64, bool)>> {
        let Daemon::Online { watch, .. } = &mut self.daemon else {
            return Err(io::Error::other("connection retired"));
        };
        match (pending, body) {
            (Pending::Models { harness }, ResponseBody::Models(models)) => {
                watch.models.insert(harness, Ok(models));
            }
            (Pending::Models { harness }, ResponseBody::Error { message }) => {
                watch.models.insert(harness, Err(message));
            }
            (Pending::Action { open, .. }, _) if Some(open) != watch.open => (),
            (Pending::Start { select: false }, _) => (),
            (Pending::Start { .. }, ResponseBody::SessionStarted { session }) => {
                if self.sessions.contains_key(&session) {
                    return Ok(Some((session, true)));
                }
                watch.started = Some(session);
            }
            (Pending::Action { send, .. }, ResponseBody::Accepted) => {
                if send {
                    self.composer
                        .update(cx, |state, cx| state.set_value("", window, cx));
                }
            }
            (_, ResponseBody::Error { message }) => self.command_notice = Some(message),
            _ => return Err(io::Error::other("unexpected command result")),
        }
        Ok(None)
    }
}
