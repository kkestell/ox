use std::collections::{BTreeMap, HashMap};
use std::path::Path;

use gpui_kit::component::{
    ActiveTheme, Disableable, IndexPath, Selectable, Sizable, WindowExt,
    alert::Alert,
    button::{Button, ButtonVariants},
    empty::Empty,
    h_flex,
    input::Textarea,
    label::Label,
    list::{List, ListDelegate, ListItem, ListState},
    menu::DropdownMenu,
    searchable_list::{SearchableGroup, SearchableListDelegate, SearchableVec},
    select::{Select, SelectItem},
    v_flex,
};
use gpui_kit::prelude::FluentBuilder;
use gpui_kit::{
    Action, AnyElement, App, Bounds, Context, InteractiveElement, IntoElement, KeyBinding, Menu,
    MenuItem, ParentElement, PathPromptOptions, Pixels, Rems, Render, Role, SharedString,
    StatefulInteractiveElement, Styled, Task, TestSupportExt, TextStyle, WeakEntity, Window,
    WindowBounds, WindowOptions, actions, div, px, rems, size,
};
use ur_protocol::{
    ChildExit, HarnessInfo, Models, RequestBody, SessionInfo, SessionState, Settings, Stop,
};

use super::{Client, Daemon, conversation, watch};
use crate::BUILD_ID;

actions!(ur, [Quit, CloseWindow, Interrupt]);

/// Choose a folder for a new session with this harness, or with urd's default.
#[derive(Clone, PartialEq, Action)]
#[action(namespace = ur, no_json)]
struct NewSession {
    harness: Option<String>,
}

pub(super) fn bind_keys(cx: &mut App) {
    cx.bind_keys([
        KeyBinding::new("cmd-q", Quit, None),
        KeyBinding::new("cmd-w", CloseWindow, None),
        KeyBinding::new("cmd-n", NewSession { harness: None }, Some("Sessions")),
        KeyBinding::new("escape", Interrupt, Some("Sessions")),
    ]);
    // Global, because a minimized window is not there to handle the menu item.
    cx.on_action(|_: &Quit, cx| cx.quit());
    cx.set_menus([
        Menu::new("Ur").items([MenuItem::action("Quit Ur", Quit)]),
        Menu::new("Window").items([
            MenuItem::action("New Session…", NewSession { harness: None }),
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

/// An option of the effort select.
#[derive(Clone, PartialEq)]
pub(super) struct Choice {
    value: String,
    title: SharedString,
}

impl SelectItem for Choice {
    type Value = String;

    fn title(&self) -> SharedString {
        self.title.clone()
    }

    fn value(&self) -> &String {
        &self.value
    }
}

pub(super) type Choices = Vec<Choice>;

/// Width of the model select.
const MODEL: Rems = rems(20.);

/// Room in the model menu beside a name, for the menu's padding and check mark.
const MENU_ROOM: Rems = rems(3.);

/// An option of the model select, listed by name under its provider and shown with it
/// once chosen.
#[derive(Clone, PartialEq)]
pub(super) struct ModelChoice {
    id: String,
    provider: SharedString,
    name: SharedString,
}

impl SelectItem for ModelChoice {
    type Value = String;

    fn title(&self) -> SharedString {
        if self.provider.is_empty() {
            self.name.clone()
        } else {
            format!("{} · {}", self.name, self.provider).into()
        }
    }

    fn render(&self, _: &mut Window, _: &mut App) -> impl IntoElement {
        self.name.clone()
    }

    fn value(&self) -> &String {
        &self.id
    }
}

/// The models to choose from, grouped by provider in the order the harness lists them.
pub(super) struct Offered(SearchableVec<SearchableGroup<ModelChoice>>);

impl Offered {
    pub fn new(models: Vec<ModelChoice>) -> Self {
        let mut groups: Vec<SearchableGroup<ModelChoice>> = Vec::new();
        for model in models {
            match groups
                .iter_mut()
                .find(|group| group.title == model.provider)
            {
                Some(group) => group.items.push(model),
                None => groups.push(SearchableGroup::new(model.provider.clone()).item(model)),
            }
        }
        Self(SearchableVec::new(groups))
    }
}

impl SearchableListDelegate for Offered {
    type Item = ModelChoice;

    fn sections_count(&self, cx: &App) -> usize {
        self.0.sections_count(cx)
    }

    /// The provider, or no header for models without one.
    fn section(&self, section: usize) -> Option<AnyElement> {
        let first = self.0.item(IndexPath::default().section(section))?;
        (!first.provider.is_empty()).then(|| first.provider.clone().into_any_element())
    }

    fn items_count(&self, section: usize) -> usize {
        self.0.items_count(section)
    }

    fn item(&self, ix: IndexPath) -> Option<&ModelChoice> {
        self.0.item(ix)
    }

    fn position<V>(&self, value: &V) -> Option<IndexPath>
    where
        ModelChoice: SelectItem<Value = V>,
        V: PartialEq,
    {
        self.0.position(value)
    }

    fn perform_search(&mut self, query: &str, window: &mut Window, cx: &mut App) -> Task<()> {
        self.0.perform_search(query, window, cx)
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
        Some(format!("{} · {}", title(info), status(info)).into())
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
                        .child(div().flex_none().text_xs().child(status(info))),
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
        .child(text)
}

fn title(info: &SessionInfo) -> String {
    if info.title.is_empty() {
        format!("Session {}", info.id)
    } else {
        info.title.clone()
    }
}

fn status(info: &SessionInfo) -> &'static str {
    if info.archived {
        return "Archived";
    }
    match info.state {
        SessionState::Starting => "Starting",
        SessionState::Ready => "Ready",
        SessionState::Working { .. } => "Working",
        SessionState::Interrupting(_) => "Interrupting",
        SessionState::Stopping => "Stopping",
        SessionState::Stopped(Stop::Parked) => "Parked",
        SessionState::Stopped(_) => "Stopped",
    }
}

impl Client {
    pub(super) fn group(&self, window: &mut Window, cx: &mut Context<Self>) {
        let mut folders = BTreeMap::new();
        let mut names = HashMap::new();
        for info in self.sessions.values().rev() {
            if info.archived != self.show_archived {
                continue;
            }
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

    fn harnesses(&self) -> &[HarnessInfo] {
        match &self.daemon {
            Daemon::Online { watch, .. } => &watch.harnesses,
            _ => &[],
        }
    }

    fn new_session(
        &mut self,
        harness: Option<String>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let default = self.harnesses().first().map(|h| h.id.clone());
        let Some(harness) = harness.or(default) else {
            return;
        };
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
            let _ = this.update(cx, |this, cx| {
                if !this.can_start() {
                    return;
                }
                let Some(directory) = path.to_str().map(str::to_owned) else {
                    this.command_notice = Some("Choose a folder with a UTF-8 path.".into());
                    cx.notify();
                    return;
                };
                this.command(RequestBody::StartSession { directory, harness }, cx);
            });
        })
        .detach();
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
                h_flex()
                    .p_3()
                    .gap_2()
                    .child(
                        Button::new("new")
                            .label("New session")
                            .dropdown_caret(true)
                            .flex_1()
                            .disabled(!self.can_start())
                            .dropdown_menu({
                                let root = self.focus.clone();
                                let harnesses = self.harnesses().to_vec();
                                move |menu, window, cx| {
                                    // Dismissal returns focus here, so a draft keeps it.
                                    let focused = window.focused(cx);
                                    let menu = menu
                                        .action_context(focused.unwrap_or_else(|| root.clone()));
                                    harnesses.iter().fold(menu, |menu, harness| {
                                        let harness_id = Some(harness.id.clone());
                                        menu.menu(
                                            format!("{}…", harness.name),
                                            Box::new(NewSession {
                                                harness: harness_id,
                                            }),
                                        )
                                    })
                                }
                            }),
                    )
                    .child(
                        Button::new("archived")
                            .ghost()
                            .label("Archived")
                            .selected(self.show_archived)
                            .toggled(self.show_archived)
                            .on_click(cx.listener(|this, _, window, cx| {
                                this.show_archived = !this.show_archived;
                                this.group(window, cx);
                            })),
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

    /// The models and efforts to offer for `info`, and the settings to show.
    fn choices(&self, info: &SessionInfo) -> (Vec<ModelChoice>, Choices, Option<Settings>) {
        let settings = self.settings(info);
        let offered = match self.models(info) {
            Some(Ok(models)) => &*models.models,
            _ => &[],
        };
        let mut models: Vec<ModelChoice> = offered
            .iter()
            .map(|model| ModelChoice {
                id: model.id.clone(),
                provider: model.provider.clone().into(),
                name: model.name.clone().into(),
            })
            .collect();
        let mut efforts = Vec::new();
        if let Some(settings) = &settings {
            if let Some(model) = offered.iter().find(|model| model.id == settings.model) {
                efforts.clone_from(&model.efforts);
            } else {
                // Settings in use before urd lists the models, or that it doesn't list.
                models.insert(
                    0,
                    ModelChoice {
                        id: settings.model.clone(),
                        provider: SharedString::default(),
                        name: settings.model.clone().into(),
                    },
                );
                efforts.extend(Some(settings.effort.clone()).filter(|e| !e.is_empty()));
            }
        }
        let efforts = efforts
            .into_iter()
            .map(|effort| {
                let mut chars = effort.chars();
                let title = chars.next().map_or_else(String::new, |first| {
                    first.to_uppercase().chain(chars).collect()
                });
                Choice {
                    value: effort,
                    title: title.into(),
                }
            })
            .collect();
        (models, efforts, settings)
    }

    /// Set the selects to the selected session's choices, when those changed.
    pub(super) fn show_settings(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let shown = (self.selected)
            .and_then(|id| self.sessions.get(&id))
            .map(|info| self.choices(info));
        if shown == self.shown {
            return;
        }
        let (models, efforts, settings) = shown.clone().unwrap_or_default();
        // As wide as its longest name, like a native popup menu, and no narrower than the select.
        let rem = window.rem_size();
        // The menu's small text.
        let size = rems(0.875).to_pixels(rem);
        let text = TextStyle {
            font_family: cx.theme().font_family.clone(),
            ..TextStyle::default()
        };
        let widest = models
            .iter()
            .map(|model| {
                let run = text.to_run(model.name.len());
                let line = window
                    .text_system()
                    .shape_line(model.name.clone(), size, &[run], None);
                line.width
            })
            .fold(px(0.), Pixels::max);
        self.model_menu = (widest + MENU_ROOM.to_pixels(rem)).max(MODEL.to_pixels(rem));
        self.model.update(cx, |state, cx| {
            state.set_items(Offered::new(models), window, cx);
            match &settings {
                Some(settings) => state.set_selected_value(&settings.model, window, cx),
                None => state.set_selected_index(None, window, cx),
            }
        });
        self.effort.update(cx, |state, cx| {
            state.set_items(efforts, window, cx);
            match &settings {
                Some(settings) => state.set_selected_value(&settings.effort, window, cx),
                None => state.set_selected_index(None, window, cx),
            }
        });
        self.shown = shown;
    }

    pub(super) fn choose_model(
        &mut self,
        model: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.configure(
            |models, shown| {
                let efforts = &models.models.iter().find(|m| m.id == model)?.efforts;
                Some(Settings {
                    model: model.into(),
                    // Keep the effort where the new model takes it.
                    effort: if efforts.contains(&shown.effort) {
                        shown.effort
                    } else {
                        efforts.first().cloned().unwrap_or_default()
                    },
                })
            },
            window,
            cx,
        );
    }

    pub(super) fn choose_effort(
        &mut self,
        effort: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.configure(
            |_, shown| {
                Some(Settings {
                    effort: effort.into(),
                    ..shown
                })
            },
            window,
            cx,
        );
    }

    /// Ask urd for the settings `choose` makes of those shown, or show those again.
    fn configure(
        &mut self,
        choose: impl FnOnce(&Models, Settings) -> Option<Settings>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let request = self.action_target().and_then(|info| {
            let shown = self.settings(info)?;
            let settings = choose(self.models(info)?.as_ref().ok()?, shown.clone())?;
            (settings != shown).then_some(RequestBody::Configure {
                session: info.id,
                settings,
            })
        });
        if let Some(body) = request {
            self.command(body, cx);
        }
        // The select shows the choice already, which urd has yet to accept.
        self.shown = None;
        self.show_settings(window, cx);
    }

    /// The message composer and the session's settings beneath it.
    fn composer(&self, info: &SessionInfo, cx: &Context<Self>) -> impl IntoElement + use<> {
        let session = info.id;
        let interrupt = match info.state {
            SessionState::Working {
                work,
                interruptible,
            } => Some(
                Button::new("interrupt")
                    .label("Interrupt")
                    .disabled(!interruptible || self.action_target().is_none())
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.interrupt(Some((session, work)), cx);
                    })),
            ),
            _ => None,
        };
        let send = if interrupt.is_some() { "Steer" } else { "Send" };
        let unlisted = match self.models(info) {
            Some(Err(message)) => Some(message.clone()),
            _ => None,
        };
        let fixed = self.action_target().is_none()
            || matches!(info.state, SessionState::Starting | SessionState::Stopping)
            || !matches!(self.models(info), Some(Ok(_)));
        let effort = (self.shown.as_ref()).is_some_and(|(_, efforts, _)| !efforts.is_empty());
        let composer = h_flex()
            .items_end()
            .gap_2()
            .child(
                div().flex_1().min_w_0().child(
                    Textarea::new(&self.composer)
                        .aria_label("Message")
                        .readonly(
                            self.action_target().is_none() || !watch::accepts_send(&info.state),
                        ),
                ),
            )
            .children(interrupt)
            .child(
                Button::new("send")
                    .primary()
                    .label(send)
                    .disabled(!self.can_send(cx))
                    .on_click(cx.listener(|this, _, _, cx| this.submit(cx))),
            );
        let settings = h_flex()
            .gap_2()
            .child(
                // A select fills its parent.
                div().w(MODEL).child(
                    Select::new(&self.model)
                        .id("model")
                        .small()
                        .accessibility_label("Model")
                        .placeholder("Model")
                        .search_placeholder("Search models")
                        .menu_width(self.model_menu)
                        .disabled(fixed),
                ),
            )
            .when(effort, |row| {
                row.child(
                    div().w(rems(8.)).child(
                        Select::new(&self.effort)
                            .id("effort")
                            .small()
                            .accessibility_label("Effort")
                            .disabled(fixed),
                    ),
                )
            })
            .when_some(unlisted, |row, message| {
                row.child(
                    label("unlisted", message)
                        .min_w_0()
                        .text_sm()
                        .text_color(cx.theme().muted_foreground),
                )
            });
        v_flex()
            .w_full()
            .max_w(conversation::MAX_WIDTH)
            .mx_auto()
            .p_4()
            .gap_2()
            .child(composer)
            .child(settings)
    }

    fn header(&self, info: &SessionInfo, cx: &Context<Self>) -> impl IntoElement + use<> {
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
                    .child(
                        label("harness", info.harness.clone())
                            .text_sm()
                            .text_color(cx.theme().muted_foreground),
                    ),
            )
            .child(Label::new(status(info)).id("state").flex_none().text_sm())
            .when(!matches!(info.state, SessionState::Stopped(_)), |header| {
                let session = info.id;
                header.child(
                    Button::new("stop")
                        .label("Stop")
                        .disabled(
                            self.action_target().is_none() || info.state == SessionState::Stopping,
                        )
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.command(RequestBody::StopSession { session }, cx);
                        })),
                )
            })
            .child({
                let (session, archived) = (info.id, !info.archived);
                let button = if info.archived {
                    Button::new("unarchive").label("Unarchive")
                } else {
                    Button::new("archive").label("Archive")
                };
                button
                    .disabled(
                        self.action_target().is_none()
                            || !matches!(info.state, SessionState::Stopped(_))
                                && (info.archived || info.state != SessionState::Ready),
                    )
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.command(RequestBody::ArchiveSession { session, archived }, cx);
                    }))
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
        let queued = &self.transcript.queued;
        if !queued.is_empty() {
            body = body.child(
                v_flex()
                    .w_full()
                    .max_w(conversation::MAX_WIDTH)
                    .mx_auto()
                    .px_4()
                    .gap_1()
                    .text_sm()
                    .text_color(cx.theme().muted_foreground)
                    .child(label("queued", "Queued"))
                    .children(
                        queued
                            .iter()
                            .enumerate()
                            .map(|(ix, text)| label(format!("queued-{ix}"), text.clone())),
                    ),
            );
        }
        if let SessionState::Stopped(stop) = &info.state {
            let reason = match stop {
                Stop::User | Stop::Parked => None,
                Stop::Interrupted => Some("Ur restarted and stopped the agent.".into()),
                Stop::Failed(message) => Some(format!("The agent failed: {message}")),
                Stop::Exited(ChildExit::Code(code)) => {
                    Some(format!("The agent exited with code {code}."))
                }
                Stop::Exited(ChildExit::Signal(signal)) => {
                    Some(format!("The agent exited on signal {signal}."))
                }
            };
            body = body.when_some(reason, |body, reason| {
                body.child(
                    label("stopped", reason)
                        .px_4()
                        .text_sm()
                        .text_color(cx.theme().muted_foreground),
                )
            });
        }
        if !info.archived {
            body = body.child(self.composer(info, cx));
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
                    .child("Start a new session."),
            );
        }
        v_flex()
            .size_full()
            .bg(cx.theme().background)
            .text_color(cx.theme().foreground)
            .key_context("Sessions")
            .track_focus(&self.focus)
            .on_action(|_: &CloseWindow, window, _| window.remove_window())
            .on_action(cx.listener(|this, action: &NewSession, window, cx| {
                this.new_session(action.harness.clone(), window, cx);
            }))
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
