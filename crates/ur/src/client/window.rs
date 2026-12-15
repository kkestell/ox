//! Fixed controls above a virtualized list. Each holder reserves five line
//! slots, so output cannot move another holder or its Stop button.

use gpui_kit::component::{
    ActiveTheme, Disableable,
    button::Button,
    h_flex,
    scroll::{ScrollableElement, ScrollbarHandle},
    tooltip::Tooltip,
    v_flex,
};
use gpui_kit::prelude::FluentBuilder;
use gpui_kit::{
    App, Bounds, Context, FontWeight, InteractiveElement, IntoElement, KeyBinding, Menu, MenuItem,
    ParentElement, Pixels, Render, Role, ScrollStrategy, SharedString, StatefulInteractiveElement,
    Styled, TestSupportExt, Window, WindowBounds, WindowOptions, actions, div, px, rems, size,
    uniform_list,
};
use ur_protocol::{ChildExit, HolderStatus};

use super::{Client, Daemon, Failure, tail::TAIL_LINES};
use crate::BUILD_ID;

actions!(
    ur,
    [Quit, CloseWindow, FirstHolder, LastHolder, PageUp, PageDown]
);

pub(super) fn bind_keys(cx: &mut App) {
    cx.bind_keys([
        KeyBinding::new("cmd-q", Quit, None),
        KeyBinding::new("cmd-w", CloseWindow, None),
        KeyBinding::new("home", FirstHolder, Some("Holders")),
        KeyBinding::new("end", LastHolder, Some("Holders")),
        KeyBinding::new("pageup", PageUp, Some("Holders")),
        KeyBinding::new("pagedown", PageDown, Some("Holders")),
    ]);
    // Global, because a minimized window is not there to handle the menu item.
    cx.on_action(|_: &Quit, cx| cx.quit());
    cx.set_menus([
        Menu::new("Ur").items([MenuItem::action("Quit Ur", Quit)]),
        Menu::new("Window").items([MenuItem::action("Close Window", CloseWindow)]),
    ]);
}

pub(super) fn options(cx: &App) -> WindowOptions {
    // Platform window bounds use logical pixels.
    WindowOptions {
        window_bounds: Some(WindowBounds::Windowed(Bounds::centered(
            None,
            size(px(900.), px(720.)),
            cx,
        ))),
        window_min_size: Some(size(px(640.), px(400.))),
        ..Default::default()
    }
}

fn label(
    id: &'static str,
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

fn metadata(id: &'static str, text: String) -> impl Styled + IntoElement {
    let text = SharedString::from(text);
    label(id, text.clone()).tooltip(move |window, cx| Tooltip::new(text.clone()).build(window, cx))
}

impl Client {
    fn header(&self, cx: &Context<Self>) -> impl IntoElement + use<> {
        let watch = self.watch();
        let header = v_flex()
            .flex_none()
            .px_4()
            .py_3()
            .gap_1()
            .border_b_1()
            .border_color(cx.theme().border)
            .text_sm()
            .text_color(cx.theme().muted_foreground)
            .child(
                h_flex()
                    .justify_between()
                    .text_color(cx.theme().foreground)
                    .child(
                        div()
                            .text_lg()
                            .font_weight(FontWeight::SEMIBOLD)
                            .child("Holders"),
                    )
                    .child(
                        Button::new("start")
                            .label("Start holder")
                            .disabled(watch.is_none_or(super::Watch::is_starting))
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.command(|watch, _| watch.start(), cx);
                            })),
                    ),
            )
            .child(metadata("client-build", format!("Ur {BUILD_ID}")));
        let header = match &self.daemon {
            Daemon::Connecting => header.child(label("connection", "Connecting to urd")),
            Daemon::Retrying(reason) => {
                let (message, detail) = match reason {
                    Failure::Connect(error) => ("Can’t connect to urd. Retrying.", Some(error)),
                    Failure::Stream(error) => ("Reconnecting to urd", Some(error)),
                    Failure::Disconnected => ("Reconnecting to urd", None),
                };
                header.child(
                    label("connection", message)
                        .text_color(cx.theme().warning)
                        .when_some(detail.cloned(), |line, error| {
                            line.tooltip(move |window, cx| {
                                Tooltip::new(error.clone()).build(window, cx)
                            })
                        }),
                )
            }
            Daemon::Online { welcome, watch, .. } => header
                .child(metadata("daemon-build", format!("urd {}", welcome.build)))
                .when(watch.is_none(), |header| {
                    header.child(label("connection", "Loading holders"))
                }),
        };
        header
            .when(watch.is_none() && !self.rows.is_empty(), |header| {
                header.child(label("retained", "Showing last known status and output."))
            })
            .when_some(
                self.launch_notice.as_ref().or(self.command_notice.as_ref()),
                |header, notice| {
                    header.child(metadata("notice", notice.clone()).text_color(cx.theme().danger))
                },
            )
    }

    fn row(&self, ix: usize, cx: &Context<Self>) -> impl IntoElement + use<> {
        let row = &self.rows[ix];
        let id = row.info.id.clone();
        let stopping = row.running() && self.watch().is_some_and(|watch| watch.is_stopping(ix));
        let status = match row.info.status {
            HolderStatus::Running if stopping => "Stopping".to_owned(),
            HolderStatus::Running => "Running".to_owned(),
            HolderStatus::Lost => "Lost".to_owned(),
            HolderStatus::Exited { exit } => match exit.exit {
                ChildExit::Code(code) => format!("Exited · code {code}"),
                ChildExit::Signal(signal) => format!("Exited · signal {signal}"),
            },
        };
        let mono = &cx.theme().mono_font_family;
        let summary = h_flex()
            .gap_3()
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .font_family(mono.clone())
                    .child(id.clone()),
            )
            .child(
                label("status", status)
                    .w(rems(11.))
                    .when(row.info.status == HolderStatus::Lost, |line| {
                        line.text_color(cx.theme().danger)
                    }),
            )
            .child(
                Button::new("stop")
                    .label("Stop")
                    .accessibility_label(format!("Stop holder {id}"))
                    .disabled(self.watch().is_none() || !row.running() || stopping)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.command(|watch, rows| watch.stop(rows, &id), cx);
                    })),
            );
        let lines = row
            .tail
            .lines()
            .map(|line| line.text.as_str())
            .collect::<Vec<_>>();
        let line_height = rems(1.25);
        let tail = v_flex()
            .id("tail")
            .role(Role::Log)
            .test_support()
            .aria_label("Output")
            .aria_value(lines.join("\n"))
            .text_sm()
            .line_height(line_height)
            .h(line_height * f32::from(TAIL_LINES))
            .when(lines.is_empty(), |tail| {
                tail.text_color(cx.theme().muted_foreground)
                    .child(if row.finished() {
                        "No complete lines"
                    } else {
                        "Waiting for output"
                    })
            })
            .children(row.tail.lines().map(|line| {
                let text = SharedString::from(line.text.clone());
                div()
                    .id(line.end)
                    .test_support()
                    .h(line_height)
                    .font_family(mono.clone())
                    .truncate()
                    .child(text.clone())
                    .tooltip(move |window, cx| Tooltip::new(text.clone()).build(window, cx))
            }));
        v_flex()
            .id(format!("holder-{}", row.info.id))
            .role(Role::ListItem)
            .test_support()
            .aria_label(format!("Holder {}", row.info.id))
            .w_full()
            .px_4()
            .py_3()
            .gap_2()
            .border_b_1()
            .border_color(cx.theme().border)
            .child(summary)
            .child(tail)
    }

    fn page(&self, direction: f32, cx: &mut Context<Self>) {
        let mut offset = self.scroll.offset();
        let height = self.scroll.viewport_bounds().size.height;
        // Leave a quarter-page overlap for a Stop straddling a page boundary.
        offset.y = (offset.y + height * (0.75 * direction)).clamp(
            (height - self.scroll.content_size().height).min(Pixels::ZERO),
            Pixels::ZERO,
        );
        self.scroll.set_offset(offset);
        cx.notify();
    }
}

impl Render for Client {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let body = v_flex()
            .size_full()
            .bg(cx.theme().background)
            .text_color(cx.theme().foreground)
            .key_context("Holders")
            .track_focus(&self.focus)
            .on_action(|_: &CloseWindow, window, _| window.remove_window())
            .on_action(cx.listener(|this, _: &FirstHolder, _, cx| {
                this.scroll.scroll_to_item(0, ScrollStrategy::Top);
                cx.notify();
            }))
            .on_action(cx.listener(|this, _: &LastHolder, _, cx| {
                this.scroll
                    .scroll_to_item(this.rows.len().saturating_sub(1), ScrollStrategy::Bottom);
                cx.notify();
            }))
            .on_action(cx.listener(|this, _: &PageUp, _, cx| this.page(1., cx)))
            .on_action(cx.listener(|this, _: &PageDown, _, cx| this.page(-1., cx)))
            .child(self.header(cx));
        if self.rows.is_empty() {
            return body.when(self.watch().is_some(), |body| {
                body.child(
                    label("empty", "No holders. Start a holder to see its output.")
                        .p_4()
                        .text_color(cx.theme().muted_foreground),
                )
            });
        }
        let list = uniform_list(
            "holders",
            self.rows.len(),
            cx.processor(|this, range: std::ops::Range<usize>, _, cx| {
                range.map(|ix| this.row(ix, cx)).collect::<Vec<_>>()
            }),
        )
        .size_full()
        .track_scroll(&self.scroll);
        body.child(
            div()
                .relative()
                .flex_1()
                .min_h_0()
                .min_w_0()
                .child(list)
                .vertical_scrollbar(&self.scroll),
        )
    }
}
