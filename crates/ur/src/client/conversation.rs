use std::io;

use gpui_kit::base::SelectableText;
use gpui_kit::component::{
    ActiveTheme, Icon, IconName, Sizable,
    bubble::{Bubble, BubbleVariant},
    button::{Button, ButtonVariants},
    collapsible::Collapsible,
    h_flex,
    message_scroller::{MessageScroller, MessageScrollerState},
    text::{TextView, TextViewState},
    v_flex,
};
use gpui_kit::{
    AnyElement, AppContext, Context, Entity, InteractiveElement, IntoElement, ParentElement, Role,
    SharedString, StatefulInteractiveElement, Styled, Subscription, TestSupportExt, div, rems,
};
use ur_protocol::{Item, Outcome, ResponseBody, ToolStatus};

use super::Client;

pub(super) const MAX_WIDTH: gpui_kit::Rems = rems(56.);

#[derive(Default)]
pub(super) struct Transcript {
    pub rows: Vec<Row>,
    pub scroll: Option<Entity<MessageScrollerState>>,
    /// Steers the agent has not taken, oldest first.
    pub queued: Vec<String>,
}

pub(super) struct Row {
    pub position: usize,
    pub item: Item,
    expanded: bool,
    pub markdown: Option<(Entity<TextViewState>, Subscription)>,
    details: Option<SharedString>,
}

impl Transcript {
    pub fn show(&mut self, cx: &mut Context<Client>) {
        self.scroll = Some(cx.new(|cx| MessageScrollerState::new(self.rows.len(), cx)));
    }

    pub fn apply(&mut self, body: ResponseBody, cx: &mut Context<Client>) -> io::Result<()> {
        if let ResponseBody::Queued { texts } = body {
            self.queued = texts;
            return Ok(());
        }
        let (ResponseBody::Item { position, .. } | ResponseBody::Append { position, .. }) = body
        else {
            return Err(io::Error::other("expected an item"));
        };
        let ix = self.rows.partition_point(|row| row.position < position);
        match body {
            ResponseBody::Item {
                item: Item::Outcome(Outcome::Completed),
                ..
            } => return Ok(()),
            ResponseBody::Item { item, .. } if ix == self.rows.len() => {
                self.rows.push(Row {
                    position,
                    item,
                    expanded: false,
                    markdown: None,
                    details: None,
                });
                if let Some(scroll) = &self.scroll {
                    scroll.update(cx, |state, cx| state.append(1, cx));
                }
                return Ok(());
            }
            ResponseBody::Item { item, .. } if self.rows[ix].position == position => {
                let row = &mut self.rows[ix];
                if let (Some((state, _)), Item::Text { text, .. }) = (&row.markdown, &item) {
                    state.update(cx, |state, cx| state.set_text(text, cx));
                }
                row.item = item;
                row.details = None;
            }
            ResponseBody::Append { text, complete, .. } => {
                let Some(row) = self.rows.get_mut(ix).filter(|r| r.position == position) else {
                    return Err(io::Error::other("missing text item"));
                };
                let Item::Text {
                    text: content,
                    complete: done,
                    ..
                } = &mut row.item
                else {
                    return Err(io::Error::other("expected text"));
                };
                content.push_str(&text);
                *done = complete;
                if let Some((state, _)) = &row.markdown {
                    state.update(cx, |state, cx| state.push_str(&text, cx));
                }
            }
            _ => return Err(io::Error::other("items out of order")),
        }
        self.remeasure(ix, cx);
        Ok(())
    }

    fn remeasure(&self, ix: usize, cx: &mut Context<Client>) {
        if let Some(scroll) = &self.scroll {
            scroll.update(cx, |state, cx| state.remeasure_items(ix..ix + 1, cx));
        }
    }
}

impl Client {
    pub(super) fn messages(&self, session: i64, cx: &Context<Self>) -> AnyElement {
        let Some(scroll) = &self.transcript.scroll else {
            return div().flex_1().into_any_element();
        };
        let this = cx.weak_entity();
        MessageScroller::new(
            format!("conversation-{session}"),
            scroll.clone(),
            move |ix, _, cx| {
                this.update(cx, |this, cx| this.message(ix, cx))
                    .unwrap_or_else(|_| div().into_any_element())
            },
        )
        .with_row_style(gpui_kit::StyleRefinement::default().px_0().pb_0())
        .flex_1()
        .min_h_0()
        .into_any_element()
    }

    fn message(&mut self, ix: usize, cx: &mut Context<Self>) -> AnyElement {
        let row = &mut self.transcript.rows[ix];
        let id = row.position;
        let line = v_flex()
            .id(format!("item-{id}"))
            .role(Role::ListItem)
            .test_support()
            .w_full()
            .max_w(MAX_WIDTH)
            .mx_auto()
            .px_4()
            .py_1();
        let disclosure = match &row.item {
            Item::Text { thinking: true, .. } => Some("Thinking".to_owned()),
            Item::Tool {
                name,
                arguments,
                status,
                ..
            } => {
                let argument = arguments["path"]
                    .as_str()
                    .or_else(|| arguments["command"].as_str())
                    .unwrap_or_default();
                let status = match status {
                    ToolStatus::Pending => "Pending",
                    ToolStatus::Running => "Running",
                    ToolStatus::Succeeded => "Succeeded",
                    ToolStatus::Failed => "Failed",
                    ToolStatus::NotRun => "Not run",
                    ToolStatus::Unknown => "Outcome unknown",
                };
                Some(format!(
                    "{name} · {status}  {}",
                    argument
                        .lines()
                        .next()
                        .unwrap_or_default()
                        .chars()
                        .take(80)
                        .collect::<String>()
                ))
            }
            _ => None,
        };
        let Some(label) = disclosure else {
            return line.child(row.body(ix, cx)).into_any_element();
        };
        let chevron = if row.expanded {
            IconName::ChevronDown
        } else {
            IconName::ChevronRight
        };
        let trigger = Button::new("disclosure")
            .text()
            .small()
            .h_6()
            .w_full()
            .aria_expanded(row.expanded)
            .accessibility_label(label.clone())
            .child(
                h_flex()
                    .w_full()
                    .min_w_0()
                    .gap_2()
                    .child(div().flex_1().min_w_0().truncate().child(label))
                    .child(
                        Icon::new(chevron)
                            .small()
                            .text_color(cx.theme().muted_foreground),
                    ),
            )
            .on_click(cx.listener(move |this, _, _, cx| {
                let row = &mut this.transcript.rows[ix];
                row.expanded = !row.expanded;
                this.transcript.remeasure(ix, cx);
                cx.notify();
            }));
        let mut section = Collapsible::new().open(row.expanded).gap_2().child(trigger);
        if row.expanded {
            section = section.content(row.body(ix, cx));
        }
        line.child(section).into_any_element()
    }
}

impl Row {
    fn body(&mut self, ix: usize, cx: &mut Context<Client>) -> AnyElement {
        match &self.item {
            Item::User(text) => Bubble::new()
                .with_variant(BubbleVariant::Secondary)
                .max_w_full()
                .child(SelectableText::new("prompt", text.clone()))
                .into_any_element(),
            Item::Text { text, .. } => {
                let (state, _) = self.markdown.get_or_insert_with(|| {
                    let state = cx.new(|cx| TextViewState::markdown(text, cx).selectable(true));
                    let layout =
                        cx.observe(&state, move |this, _, cx| this.transcript.remeasure(ix, cx));
                    (state, layout)
                });
                TextView::new(state)
                    .selectable(true)
                    .scrollable(false)
                    .into_any_element()
            }
            Item::Tool {
                arguments, result, ..
            } => {
                let details = self.details.get_or_insert_with(|| {
                    let mut text = serde_json::to_string_pretty(arguments).unwrap();
                    for value in result {
                        text.push_str("\n\n");
                        if let Some(body) = value["text"].as_str() {
                            text.push_str(body);
                        } else {
                            text.push_str(&value.to_string());
                        }
                    }
                    text.into()
                });
                div()
                    .id("tool-details")
                    .test_support()
                    .text_sm()
                    .font_family(cx.theme().mono_font_family.clone())
                    .child(SelectableText::new("content", details.clone()))
                    .into_any_element()
            }
            Item::Outcome(outcome) => {
                let text = match outcome {
                    Outcome::Completed => unreachable!(),
                    Outcome::Interrupted => "Interrupted",
                    Outcome::Truncated => "Output limit reached",
                    Outcome::Failed(error) => error,
                };
                let color = if matches!(outcome, Outcome::Failed(_)) {
                    cx.theme().danger
                } else {
                    cx.theme().muted_foreground
                };
                div()
                    .id("outcome")
                    .role(Role::Status)
                    .test_support()
                    .aria_label(text.to_owned())
                    .text_sm()
                    .text_color(color)
                    .child(text.to_owned())
                    .into_any_element()
            }
        }
    }
}
