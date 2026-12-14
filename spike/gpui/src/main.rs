mod rpc;
mod sample;
#[cfg(test)]
mod tests;
mod transcript;

use std::{env, io, path::Path};

use gpui_kit::{
    assets::AllAssets as AppAssets,
    component::{
        ActiveTheme, Disableable, Icon, IconName, Sizable, WindowExt,
        button::{Button, ButtonVariants},
        h_flex,
        input::{InputEvent, Textarea, TextareaState},
        notification::Notification,
        resizable::{h_resizable, resizable_panel},
        sidebar::{Sidebar, SidebarGroup, SidebarMenu, SidebarMenuItem, SidebarToggleButton},
        spinner::Spinner,
        v_flex,
    },
    prelude::*,
    *,
};
use serde_json::json;

use rpc::{Event, Reply, Rpc, Session, Snapshot, Update, Workspace};
use transcript::Transcript;

const STOP_ICON: gpui_kit::assets::IconName = gpui_kit::assets::IconName::CircleStop;

fn main() -> io::Result<()> {
    let args = env::args().skip(1).collect::<Vec<_>>();
    let local = match args.as_slice() {
        [] => None,
        [flag, path] if flag == "--fixture" => Some(sample::Scene::Fixture(
            serde_json::from_slice(&std::fs::read(path)?)?,
        )),
        [flag, name] if flag == "--demo" => Some(sample::Scene::demo(name)?),
        #[cfg(feature = "measure")]
        [flag, name] if flag == "--measure" => Some(sample::Scene::Measure(name.clone())),
        _ => {
            return Err(io::Error::other(
                "usage: ox-spike [--fixture FILE | --demo empty|session|stream|sidebar]",
            ));
        }
    };
    let connection = if local.is_none() {
        let path = env::var_os("OX_DEV_SOCKET").ok_or_else(|| {
            io::Error::other("set OX_DEV_SOCKET to this checkout's .state/oxd.sock")
        })?;
        Some(Rpc::connect(Path::new(&path))?)
    } else {
        None
    };
    gpui_kit::application()
        .with_assets(AppAssets)
        .run(move |cx| {
            gpui_kit::init(cx);
            cx.on_window_closed(|cx, _| cx.quit()).detach();
            let options = WindowOptions {
                // Platform window bounds are in logical pixels, not rems.
                window_min_size: Some(size(px(640.), px(400.))),
                window_bounds: Some(WindowBounds::Windowed(Bounds::centered(
                    None,
                    size(px(1100.), px(780.)),
                    cx,
                ))),
                ..Default::default()
            };
            gpui_kit::open_window(options, cx, move |window, cx| {
                window.set_window_title("Ox · Development");
                cx.new(|cx| {
                    if let Some((rpc, events)) = connection {
                        Client::new(rpc, events, window, cx)
                    } else {
                        local.unwrap().show(window, cx)
                    }
                })
            })
            .detach_and_log_err(cx);
        });
    Ok(())
}

enum Selection {
    Empty,
    Loading {
        session_id: String,
        request: u64,
    },
    Open {
        session_id: String,
        transcript: Entity<Transcript>,
        pending: Option<Pending>,
    },
}

impl Selection {
    fn id(&self) -> Option<&str> {
        match self {
            Self::Empty => None,
            Self::Loading { session_id, .. } | Self::Open { session_id, .. } => Some(session_id),
        }
    }
}

enum Pending {
    Send(u64),
    Stop(u64),
}

struct Client {
    rpc: Option<Rpc>,
    list_request: Option<u64>,
    workspaces: Vec<Workspace>,
    selection: Selection,
    composer: Entity<TextareaState>,
    offline: bool,
    collapsed: bool,
    _input: Subscription,
    _reader: Option<Task<()>>,
}

impl Client {
    fn local(window: &mut Window, cx: &mut Context<Self>) -> Self {
        let composer = cx.new(|cx| {
            TextareaState::new(window, cx)
                .auto_grow(2, 7)
                .submit_on_enter(true)
                .placeholder("Message")
        });
        let input = cx.subscribe_in(&composer, window, |this, _, event, _, cx| match event {
            InputEvent::PressEnter { shift: false, .. } => this.send(cx),
            InputEvent::Change => cx.notify(),
            _ => {}
        });
        Self {
            rpc: None,
            list_request: None,
            workspaces: vec![],
            selection: Selection::Empty,
            composer,
            offline: false,
            collapsed: false,
            _input: input,
            _reader: None,
        }
    }

    fn new(
        mut rpc: Rpc,
        events: async_channel::Receiver<io::Result<Event>>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let mut client = Self::local(window, cx);
        client.list_request = Some(rpc.request("workspace/list", json!({})));
        client.rpc = Some(rpc);
        client._reader = Some(cx.spawn_in(window, async move |this, cx| {
            let error = loop {
                let event = match events.recv().await {
                    Ok(Ok(event)) => event,
                    Ok(Err(error)) => break error.to_string(),
                    Err(_) => break "Daemon disconnected".to_owned(),
                };
                if this
                    .update_in(cx, |client, window, cx| client.receive(event, window, cx))
                    .is_err()
                {
                    return;
                }
            };
            let _ = this.update_in(cx, |client, window, cx| {
                client.offline = true;
                window.push_notification(Notification::error(error).autohide(false), cx);
                cx.notify();
            });
        }));
        client
    }

    fn install(
        &mut self,
        session_id: String,
        snapshot: Snapshot,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if let Some(session) = self.session_mut(&session_id) {
            session.state = snapshot.state;
        }
        self.selection = Selection::Open {
            session_id,
            transcript: cx.new(|cx| Transcript::new(snapshot.history, cx)),
            pending: None,
        };
        self.composer
            .update(cx, |state, cx| state.focus(window, cx));
        cx.notify();
    }

    fn receive(&mut self, event: Event, window: &mut Window, cx: &mut Context<Self>) {
        match event {
            Event::Reply(id, reply) => {
                if let Reply::Error(error) = &reply {
                    window.push_notification(Notification::error(error.clone()), cx);
                }
                if self.list_request == Some(id) {
                    self.list_request = None;
                    if let Reply::Workspaces(workspaces) = reply {
                        self.workspaces = workspaces;
                    }
                } else if let Selection::Loading {
                    session_id,
                    request,
                } = &self.selection
                    && *request == id
                {
                    let session_id = session_id.clone();
                    self.selection = Selection::Empty;
                    if let Reply::Session(snapshot) = reply {
                        self.install(session_id, snapshot, window, cx);
                    }
                } else if let Selection::Open { pending, .. } = &mut self.selection {
                    match pending {
                        Some(Pending::Send(request)) if *request == id => {
                            *pending = None;
                            if matches!(reply, Reply::Accepted) {
                                self.composer
                                    .update(cx, |state, cx| state.set_value("", window, cx));
                            }
                        }
                        Some(Pending::Stop(request)) if *request == id => *pending = None,
                        _ => return, // A superseded selection's response.
                    }
                }
            }
            Event::Label(id, label) => {
                if let Some(session) = self.session_mut(&id) {
                    session.label = label;
                }
            }
            Event::Update(id, update) => {
                // Sidebar state follows workspace/list independently. Only an installed
                // snapshot accepts transcript deltas, in the socket's arrival order.
                let state = match &update {
                    Update::State { state } => Some(state.as_str()),
                    Update::Parked => Some("parked"),
                    _ => None,
                };
                if let Some(state) = state
                    && let Some(session) = self.session_mut(&id)
                {
                    session.state = state.to_owned();
                    cx.notify();
                }
                if let Selection::Open {
                    session_id,
                    transcript,
                    ..
                } = &self.selection
                    && *session_id == id
                {
                    transcript.update(cx, |t, cx| t.apply(update, cx));
                }
                return;
            }
        }
        cx.notify();
    }

    fn session_mut(&mut self, id: &str) -> Option<&mut Session> {
        self.workspaces
            .iter_mut()
            .flat_map(|w| &mut w.sessions)
            .find(|s| s.session_id == id)
    }

    fn session(&self, id: &str) -> Option<&Session> {
        self.workspaces
            .iter()
            .flat_map(|w| &w.sessions)
            .find(|s| s.session_id == id)
    }

    fn open(&mut self, id: &str, window: &mut Window, cx: &mut Context<Self>) {
        if self.offline || self.selection.id() == Some(id) {
            return;
        }
        let Some(rpc) = &mut self.rpc else {
            return;
        };
        self.composer
            .update(cx, |state, cx| state.set_value("", window, cx));
        self.selection = Selection::Loading {
            session_id: id.to_owned(),
            request: rpc.request("session/get", json!({"session_id": id})),
        };
        cx.notify();
    }

    fn send(&mut self, cx: &mut Context<Self>) {
        if self
            .selection
            .id()
            .and_then(|id| self.session(id))
            .is_some_and(|session| session.state == "running")
        {
            return;
        }
        let Selection::Open {
            session_id,
            pending,
            ..
        } = &mut self.selection
        else {
            return;
        };
        let text = self.composer.read(cx).value();
        if self.offline || pending.is_some() || text.trim().is_empty() {
            return;
        }
        let Some(rpc) = &mut self.rpc else {
            return;
        };
        let id = rpc.request(
            "session/send",
            json!({"session_id":session_id, "text":text.as_ref()}),
        );
        *pending = Some(Pending::Send(id));
        cx.notify();
    }

    fn stop(&mut self, cx: &mut Context<Self>) {
        if let Selection::Open {
            session_id,
            pending,
            ..
        } = &mut self.selection
            && pending.is_none()
            && !self.offline
        {
            if let Some(rpc) = &mut self.rpc {
                *pending = Some(Pending::Stop(
                    rpc.request("session/interrupt", json!({"session_id":session_id})),
                ));
            } else {
                self._reader = None;
                let id = session_id.clone();
                self.session_mut(&id).unwrap().state = "idle".into();
            }
            cx.notify();
        }
    }

    fn sidebar(&self, cx: &Context<Self>) -> impl IntoElement + use<> {
        Sidebar::new("workspaces")
            .w_full()
            .children(self.workspaces.iter().map(|workspace| {
                let name = workspace.name.as_deref().unwrap_or_else(|| {
                    workspace.path.rsplit('/').next().unwrap_or(&workspace.path)
                });
                SidebarGroup::new(name.to_owned()).child(SidebarMenu::new().children(
                    workspace.sessions.iter().map(|session| {
                        let id = session.session_id.clone();
                        let state = SharedString::from(&session.state);
                        SidebarMenuItem::new(session.label.clone())
                            .id(id.clone())
                            .active(self.selection.id() == Some(&id))
                            .disable(self.offline)
                            .accessibility_label(format!("{}, {}", session.label, state))
                            .when(state.as_str() != "idle", |item| {
                                item.suffix(move |_, cx| match state.as_str() {
                                    "running" => Spinner::new().small().into_any_element(),
                                    "requires_action" => Icon::new(IconName::TriangleAlert)
                                        .small()
                                        .text_color(cx.theme().warning)
                                        .into_any_element(),
                                    _ => div()
                                        .text_xs()
                                        .text_color(cx.theme().muted_foreground)
                                        .child(state.clone())
                                        .into_any_element(),
                                })
                            })
                            .on_click(
                                cx.listener(move |this, _, window, cx| this.open(&id, window, cx)),
                            )
                    }),
                ))
            }))
    }

    fn controls(
        &self,
        running: bool,
        pending: Option<&Pending>,
        cx: &Context<Self>,
    ) -> impl IntoElement + use<> {
        let busy = self.offline || pending.is_some();
        h_flex()
            .flex_none()
            .p_4()
            .gap_2()
            .items_end()
            .child(
                div().flex_1().min_w_0().child(
                    Textarea::new(&self.composer)
                        .aria_label("Message")
                        .readonly(self.offline || matches!(pending, Some(Pending::Send(_)))),
                ),
            )
            .child(if running && !self.offline {
                Button::new("stop")
                    .icon(STOP_ICON)
                    .accessibility_label("Stop")
                    .tooltip("Stop")
                    .disabled(busy)
                    .on_click(cx.listener(|this, _, _, cx| this.stop(cx)))
            } else {
                Button::new("send")
                    .primary()
                    .label("Send")
                    .disabled(
                        busy || self.rpc.is_none()
                            || self.composer.read(cx).value().trim().is_empty(),
                    )
                    .on_click(cx.listener(|this, _, _, cx| this.send(cx)))
            })
    }
}

impl Render for Client {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let title = self.selection.id().and_then(|id| self.session(id));
        let header = h_flex()
            .flex_none()
            .gap_2()
            .px_4()
            .py_2()
            .border_b_1()
            .border_color(cx.theme().border)
            .child(
                SidebarToggleButton::new()
                    .collapsed(self.collapsed)
                    .accessibility_label(if self.collapsed {
                        "Show sidebar"
                    } else {
                        "Hide sidebar"
                    })
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.collapsed = !this.collapsed;
                        cx.notify();
                    })),
            )
            .when_some(title, |bar, session| {
                bar.child(
                    div()
                        .min_w_0()
                        .truncate()
                        .font_weight(FontWeight::MEDIUM)
                        .child(session.label.clone()),
                )
            });
        let area = v_flex().flex_1().min_w_0().min_h_0();
        let detail = match &self.selection {
            Selection::Open {
                transcript,
                pending,
                ..
            } => {
                let running = !self.offline && title.is_some_and(|s| s.state == "running");
                area.child(transcript.clone())
                    .when(running, |area| {
                        area.child(
                            h_flex()
                                .px_4()
                                .gap_2()
                                .text_sm()
                                .text_color(cx.theme().muted_foreground)
                                .child(Spinner::new().small())
                                .child("Running"),
                        )
                    })
                    .child(self.controls(running, pending.as_ref(), cx))
            }
            _ if self.offline => area.items_center().justify_center().child("Offline"),
            Selection::Empty if self.list_request.is_none() => area
                .items_center()
                .justify_center()
                .text_color(cx.theme().muted_foreground)
                .child("Select a session"),
            _ => area.items_center().justify_center().child(Spinner::new()),
        };
        let rem = window.rem_size();
        let width = (window.viewport_size().width * 0.30).clamp(rem * 12., rem * 17.);
        h_resizable("workspace-split")
            .child(
                resizable_panel()
                    .size(width)
                    .size_range(rem * 10. ..rem * 22.)
                    .fixed()
                    .flex_none()
                    .visible(!self.collapsed)
                    .child(self.sidebar(cx)),
            )
            .child(
                resizable_panel()
                    .size_range(rem * 18. ..Pixels::MAX)
                    .child(v_flex().size_full().min_w_0().child(header).child(detail)),
            )
    }
}
