use std::collections::{BTreeMap, HashMap};
use std::path::Path;

use gpui_kit::component::{
    ActiveTheme, Disableable, IndexPath, Sizable, WindowExt,
    alert::Alert,
    button::{Button, ButtonVariant, ButtonVariants},
    empty::Empty,
    h_flex,
    input::Textarea,
    label::Label,
    list::{List, ListDelegate, ListItem, ListState},
    tooltip::Tooltip,
    v_flex,
};
use gpui_kit::prelude::FluentBuilder;
use gpui_kit::{
    App, Bounds, Context, InteractiveElement, IntoElement, KeyBinding, Menu, MenuItem,
    ParentElement, PathPromptOptions, Render, Role, SharedString, StatefulInteractiveElement,
    Styled, TestSupportExt, WeakEntity, Window, WindowBounds, WindowOptions, actions, div, px,
    rems, size,
};
use ur_protocol::{ChildExit, End, RequestBody, SessionInfo, SessionState};

use super::{Client, Daemon};
use crate::BUILD_ID;

actions!(ur, [Quit, CloseWindow, NewSession, Interrupt]);

pub(super) fn bind_keys(cx: &mut App) {
    cx.bind_keys([
        KeyBinding::new("cmd-q", Quit, None),
        KeyBinding::new("cmd-w", CloseWindow, None),
        KeyBinding::new("cmd-n", NewSession, Some("Sessions")),
        KeyBinding::new("escape", Interrupt, Some("Sessions")),
    ]);
    // Global, because a minimized window is not there to handle the menu item.
    cx.on_action(|_: &Quit, cx| cx.quit());
    cx.set_menus([
        Menu::new("Ur").items([MenuItem::action("Quit Ur", Quit)]),
        Menu::new("Window").items([
            MenuItem::action("New Session…", NewSession),
            MenuItem::action("Close Window", CloseWindow),
        ]),
    ]);
}

pub(super) fn options(cx: &App) -> WindowOptions {
    // Platform window bounds use logical pixels.
    WindowOptions {
        window_bounds: Some(WindowBounds::Windowed(Bounds::centered(
            None,
            size(px(1000.), px(720.)),
            cx,
        ))),
        window_min_size: Some(size(px(720.), px(440.))),
        ..Default::default()
    }
}

pub(super) struct Folders {
    pub client: WeakEntity<Client>,
    pub sections: Vec<(String, Vec<i64>)>,
}

impl Folders {
    pub fn index(&self, id: i64) -> Option<IndexPath> {
        self.sections
            .iter()
            .enumerate()
            .find_map(|(section, (_, ids))| {
                ids.iter()
                    .position(|key| *key == id)
                    .map(|row| IndexPath::new(row).section(section))
            })
    }
}

impl ListDelegate for Folders {
    type Item = ListItem;

    fn sections_count(&self, _: &App) -> usize {
        self.sections.len()
    }

    fn items_count(&self, section: usize, _: &App) -> usize {
        self.sections.get(section).map_or(0, |(_, ids)| ids.len())
    }

    fn render_section_header(
        &mut self,
        section: usize,
        _: &mut Window,
        cx: &mut Context<ListState<Self>>,
    ) -> Option<impl IntoElement> {
        let (name, _) = self.sections.get(section)?;
        Some(
            label(format!("folder-{name}"), name.clone())
                .h_8()
                .px_3()
                .py_1()
                .text_sm()
                .text_color(cx.theme().muted_foreground),
        )
    }

    fn item_accessibility_label(&self, ix: IndexPath, cx: &App) -> Option<SharedString> {
        let id = self.sections[ix.section].1[ix.row];
        let client = self.client.upgrade()?;
        let info = &client.read(cx).sessions[&id];
        Some(format!("{} · {}", title(info), status(&info.state)).into())
    }

    fn render_item(
        &mut self,
        ix: IndexPath,
        _: &mut Window,
        cx: &mut Context<ListState<Self>>,
    ) -> Option<ListItem> {
        let id = self.sections[ix.section].1[ix.row];
        let client = self.client.upgrade()?;
        let client = client.read(cx);
        let info = &client.sessions[&id];
        Some(
            ListItem::new(format!("session-{id}"))
                .h_8()
                .text_sm()
                .disabled(!client.online())
                .child(
                    h_flex()
                        .w_full()
                        .min_w_0()
                        .gap_2()
                        .child(div().min_w_0().flex_1().truncate().child(title(info)))
                        .child(div().flex_none().text_xs().child(status(&info.state))),
                ),
        )
    }

    fn set_selected_index(
        &mut self,
        _: Option<IndexPath>,
        _: &mut Window,
        _: &mut Context<ListState<Self>>,
    ) {
    }
}

fn label(
    id: impl Into<gpui_kit::ElementId>,
    text: impl Into<SharedString>,
) -> impl Styled + StatefulInteractiveElement + IntoElement {
    let text = text.into();
    div()
        .id(id)
        .role(Role::Status)
        .test_support()
        .aria_label(text.clone())
        .truncate()
        .child(text.clone())
        .tooltip(move |window, cx| Tooltip::new(text.clone()).build(window, cx))
}

fn title(info: &SessionInfo) -> String {
    if info.title.is_empty() {
        format!("Session {}", info.id)
    } else {
        info.title.clone()
    }
}

fn status(state: &SessionState) -> &'static str {
    match state {
        SessionState::Starting => "Starting",
        SessionState::Ready => "Ready",
        SessionState::Working { .. } => "Working",
        SessionState::Interrupting(_) => "Interrupting",
        SessionState::Ending => "Ending",
        SessionState::Ended(_) => "Ended",
    }
}

impl Client {
    pub(super) fn group(&self, window: &mut Window, cx: &mut Context<Self>) {
        let mut folders = BTreeMap::new();
        let mut names = HashMap::new();
        for info in self.sessions.values().rev() {
            let dir = &info.directory;
            let name = Path::new(dir)
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or(dir);
            let ids = folders.entry((name, dir)).or_insert_with(Vec::new);
            if ids.is_empty() {
                *names.entry(name).or_insert(0) += 1;
            }
            ids.push(info.id);
        }
        self.sidebar.update(cx, |list, cx| {
            list.delegate_mut().sections = folders
                .into_iter()
                .map(|((name, dir), ids)| {
                    let label = if names[name] > 1 {
                        dir.clone()
                    } else {
                        name.into()
                    };
                    (label, ids)
                })
                .collect();
            list.set_selectable(true, cx);
            let ix = self.selected.and_then(|id| list.delegate().index(id));
            list.set_selected_index(ix, window, cx);
        });
    }

    fn new_session(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if !self.can_start() || window.has_active_dialog(cx) {
            return;
        }
        let paths = cx.prompt_for_paths(PathPromptOptions {
            files: false,
            directories: true,
            multiple: false,
            prompt: None,
        });
        cx.spawn_in(window, async move |this, cx| {
            let Ok(Ok(Some(paths))) = paths.await else {
                return;
            };
            let Some(path) = paths.first() else { return };
            let _ = this.update_in(cx, |this, window, cx| {
                if !this.can_start() {
                    return;
                }
                let Some(directory) = path.to_str().map(str::to_owned) else {
                    this.command_notice = Some("Choose a folder with a UTF-8 path.".into());
                    cx.notify();
                    return;
                };
                let view = cx.weak_entity();
                window.open_alert_dialog(cx, move |alert, _, _| {
                    let view = view.clone();
                    let directory = directory.clone();
                    let warning = format!(
                        "{directory}\n\nOnly start Pi in a trusted folder. Pi can run commands \
                         and change files as you without asking. This folder is not a sandbox."
                    );
                    alert
                        .confirm()
                        .title("Start Pi in this folder?")
                        .description(
                            div()
                                .id("trust")
                                .role(Role::Alert)
                                .test_support()
                                .aria_label(warning.clone())
                                .child(warning),
                        )
                        .ok_text("Start")
                        .cancel_text("Cancel")
                        .on_ok(move |_, _, cx| {
                            let _ = view.update(cx, |this, cx| {
                                if this.can_start() {
                                    this.command(
                                        RequestBody::StartSession {
                                            directory: directory.clone(),
                                        },
                                        cx,
                                    );
                                }
                            });
                            true
                        })
                });
            });
        })
        .detach();
    }

    fn confirm_end(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(info) = self.action_target() else {
            return;
        };
        let session = info.id;
        let name = title(info);
        let view = cx.weak_entity();
        window.open_alert_dialog(cx, move |alert, _, _| {
            let view = view.clone();
            alert
                .confirm()
                .title(format!("End “{name}”?"))
                .description("Pi will stop. You can read this conversation but cannot resume it.")
                .ok_text("End")
                .ok_variant(ButtonVariant::Danger)
                .cancel_text("Cancel")
                .on_ok(move |_, _, cx| {
                    let _ = view.update(cx, |this, cx| {
                        if this.action_target().is_some_and(|s| {
                            s.id == session
                                && !matches!(s.state, SessionState::Ending | SessionState::Ended(_))
                        }) {
                            this.command(RequestBody::EndSession { session }, cx);
                        }
                    });
                    true
                })
        });
    }

    fn sidebar(&self, cx: &Context<Self>) -> impl IntoElement + use<> {
        let sidebar = v_flex()
            .w(rems(16.))
            .flex_none()
            .bg(cx.theme().tokens.sidebar)
            .text_color(cx.theme().sidebar_foreground)
            .border_r_1()
            .border_color(cx.theme().border)
            .child(
                div().p_3().child(
                    Button::new("new")
                        .label("New session…")
                        .w_full()
                        .disabled(!self.can_start())
                        .on_click(cx.listener(|this, _, window, cx| this.new_session(window, cx))),
                ),
            )
            .child(
                div()
                    .flex_1()
                    .min_h_0()
                    .when(!self.sessions.is_empty(), |view| {
                        view.child(List::new(&self.sidebar))
                    }),
            );
        let mut footer = v_flex()
            .p_3()
            .text_xs()
            .text_color(cx.theme().muted_foreground)
            .child(label("client-build", format!("Ur {BUILD_ID}")));
        if let Daemon::Online { welcome, .. } = &self.daemon {
            footer = footer.child(label("daemon-build", format!("urd {}", welcome.build)));
        }
        sidebar.child(footer)
    }

    fn header(&self, info: &SessionInfo, cx: &Context<Self>) -> impl IntoElement + use<> {
        let model = info.model.as_ref().map(|(provider, model, level)| {
            let thinking = if level.is_empty() {
                "not reported"
            } else {
                level
            };
            format!("{provider} · {model} · Thinking: {thinking}")
        });
        h_flex()
            .px_4()
            .py_3()
            .gap_3()
            .border_b_1()
            .border_color(cx.theme().border)
            .child(
                v_flex()
                    .flex_1()
                    .min_w_0()
                    .gap_1()
                    .child(label("title", title(info)))
                    .when_some(model, |header, text| {
                        header.child(
                            label("model", text)
                                .text_sm()
                                .text_color(cx.theme().muted_foreground),
                        )
                    }),
            )
            .child(
                Label::new(status(&info.state))
                    .id("state")
                    .flex_none()
                    .text_sm(),
            )
            .when(!matches!(info.state, SessionState::Ended(_)), |header| {
                header.child(
                    Button::new("end")
                        .label("End…")
                        .disabled(
                            self.action_target().is_none() || info.state == SessionState::Ending,
                        )
                        .on_click(cx.listener(|this, _, window, cx| this.confirm_end(window, cx))),
                )
            })
    }

    fn detail(&self, info: &SessionInfo, cx: &Context<Self>) -> impl IntoElement + use<> {
        let mut body = v_flex()
            .flex_1()
            .min_w_0()
            .child(self.header(info, cx))
            .when(self.loading(), |body| {
                body.child(
                    Label::new("Loading conversation")
                        .id("loading")
                        .px_4()
                        .text_sm(),
                )
            })
            .child(self.messages(info.id, cx));
        if let SessionState::Ended(end) = &info.state {
            let reason = match end {
                End::User => "You ended this session.".into(),
                End::Lost => "Lost contact with Pi. It may still be running.".into(),
                End::Interrupted => "The daemon stopped. This session was interrupted.".into(),
                End::Failed(message) => format!("Session failed: {message}"),
                End::Exited(ChildExit::Code(code)) => format!("Pi exited with code {code}."),
                End::Exited(ChildExit::Signal(signal)) => format!("Pi exited on signal {signal}."),
            };
            body = body.child(label("ended", reason).p_4().text_sm());
        } else {
            let action = if let SessionState::Working {
                work,
                interruptible,
            } = info.state
            {
                let session = info.id;
                Button::new("interrupt")
                    .label("Interrupt")
                    .disabled(!interruptible || self.action_target().is_none())
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.interrupt(Some((session, work)), cx);
                    }))
            } else {
                Button::new("send")
                    .primary()
                    .label("Send")
                    .disabled(!self.can_send(cx))
                    .on_click(cx.listener(|this, _, _, cx| this.submit(cx)))
            };
            body = body.child(
                h_flex()
                    .items_end()
                    .w_full()
                    .max_w(rems(48.))
                    .mx_auto()
                    .p_4()
                    .gap_2()
                    .child(
                        div().flex_1().min_w_0().child(
                            Textarea::new(&self.composer)
                                .aria_label("Message Pi")
                                .readonly(
                                    self.action_target().is_none()
                                        || info.state != SessionState::Ready,
                                ),
                        ),
                    )
                    .child(action),
            );
        }
        body
    }
}

impl Render for Client {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let connection = match &self.daemon {
            Daemon::Connecting => Some("Connecting to urd"),
            Daemon::Retrying(reason) => Some(reason.as_str()),
            Daemon::Online { .. } if !self.online() => Some("Loading sessions"),
            Daemon::Online { .. } => None,
        };
        let mut body = h_flex()
            .items_stretch()
            .flex_1()
            .min_h_0()
            .child(self.sidebar(cx));
        if let Some(info) = self.selected.and_then(|id| self.sessions.get(&id)) {
            body = body.child(self.detail(info, cx));
        } else if self.online() {
            body = body.child(
                Empty::new()
                    .text_color(cx.theme().muted_foreground)
                    .child("Start a new session to talk to Pi."),
            );
        }
        v_flex()
            .size_full()
            .bg(cx.theme().background)
            .text_color(cx.theme().foreground)
            .key_context("Sessions")
            .track_focus(&self.focus)
            .on_action(|_: &CloseWindow, window, _| window.remove_window())
            .on_action(cx.listener(|this, _: &NewSession, window, cx| this.new_session(window, cx)))
            .on_action(cx.listener(|this, _: &Interrupt, window, cx| {
                if !window.has_active_dialog(cx) {
                    this.interrupt(None, cx);
                }
            }))
            .when_some(connection, |view, text| {
                view.child(
                    label("connection", text.to_owned())
                        .px_4()
                        .py_2()
                        .text_sm()
                        .bg(cx.theme().muted),
                )
            })
            .when_some(
                self.launch_notice.as_ref().or(self.command_notice.as_ref()),
                |view, text| view.child(Alert::warning("notice", text.clone()).banner().small()),
            )
            .child(body)
    }
}
