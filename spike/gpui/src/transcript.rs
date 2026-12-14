use std::{collections::HashMap, sync::Arc};

use gpui_kit::{
    component::{
        ActiveTheme, IconName, Sizable,
        bubble::{Bubble, BubbleVariant},
        button::{Button, ButtonVariants},
        collapsible::Collapsible,
        h_flex,
        message::{Message, MessageAlignment, MessageContent},
        message_scroller::{MessageScroller, MessageScrollerState},
        scroll::ScrollableElement,
        text::TextView,
        v_flex,
    },
    prelude::*,
    *,
};

use crate::rpc::Update;

#[cfg(feature = "measure")]
#[path = "measure.rs"]
pub mod measure;

enum Content {
    User(SharedString),
    Assistant(String),
    Disclosure { details: Details, open: bool },
    Error(SharedString),
}

#[derive(Clone)]
enum Details {
    Reasoning(String),
    Tool {
        name: SharedString,
        summary: SharedString,
        input: SharedString,
        result: Option<(SharedString, bool)>,
    },
}

impl Details {
    fn summary(input: &serde_json::Value) -> SharedString {
        let Some(args) = input.as_object() else {
            return SharedString::default();
        };
        ["file_path", "path", "command", "cmd"]
            .into_iter()
            .filter_map(|key| args.get(key))
            .chain(args.values())
            .find_map(|v| v.as_str())
            .unwrap_or_default()
            .lines()
            .next()
            .unwrap_or_default()
            .chars()
            .take(200)
            .collect::<String>()
            .into()
    }

    fn output(
        row: &SharedString,
        text: SharedString,
        window: &mut Window,
        cx: &mut App,
    ) -> AnyElement {
        if text.len() <= 2048 && text.lines().count() <= 12 {
            return div().child(text).into_any_element();
        }
        // Keep the result intact. Only materialize the lines in the viewport.
        let state = window.use_keyed_state(row.clone(), cx, |window, _| {
            let mut offsets = vec![0];
            offsets.extend(text.match_indices('\n').map(|(ix, _)| ix + 1));
            if offsets.last() != Some(&text.len()) {
                offsets.push(text.len());
            }
            let state = ListState::new(
                offsets.len() - 1,
                ListAlignment::Top,
                window.rem_size() * 2.,
            )
            .with_uniform_item_height(window.rem_size() * 1.25);
            (Arc::new(offsets), state)
        });
        let (offsets, state) = state.read(cx).clone();
        let lines = list(state.clone(), move |ix, _, _| {
            let value = text[offsets[ix]..offsets[ix + 1]].trim_end_matches(['\n', '\r']);
            let line = div().min_h_5().child(value.to_owned());
            #[cfg(feature = "measure")]
            let line = line.when(ix == 0, |line| {
                line.child(measure::output_marker(text.len()))
            });
            line.into_any_element()
        })
        .size_full();
        div()
            .id("tool-output")
            .role(Role::Group)
            .test_support()
            .aria_label("Tool output")
            .relative()
            .w_full()
            .h_56()
            .child(lines)
            .vertical_scrollbar(&state)
            .into_any_element()
    }

    fn panel(&self, row: &SharedString, window: &mut Window, cx: &mut App) -> AnyElement {
        let panel = v_flex()
            .p_3()
            .gap_2()
            .min_w_0()
            .bg(cx.theme().muted)
            .rounded(cx.theme().radius)
            .text_sm();
        match self {
            Self::Reasoning(text) => panel.child(text.clone()).into_any_element(),
            Self::Tool { input, result, .. } => {
                let output = result
                    .clone()
                    .map(|(text, error)| (Self::output(row, text, window, cx), error));
                let label = |text: &'static str| {
                    div()
                        .text_xs()
                        .text_color(cx.theme().muted_foreground)
                        .child(text)
                };
                let section = || v_flex().min_w_0().gap_1();
                let code = || {
                    div()
                        .font_family(cx.theme().mono_font_family.clone())
                        .text_size(cx.theme().mono_font_size)
                };
                let panel = panel.child(
                    section()
                        .child(label("Input"))
                        .child(code().child(input.clone())),
                );
                panel
                    .when_some(output, |panel, (body, error)| {
                        let heading = if error {
                            label("Tool failed").text_color(cx.theme().danger)
                        } else {
                            label("Output")
                        };
                        panel.child(section().child(heading).child(code().child(body)))
                    })
                    .into_any_element()
            }
        }
    }
}

struct Row {
    id: SharedString,
    content: Content,
}

#[derive(Default)]
struct History {
    rows: Vec<Row>,
    sequence: usize,
    // A harness-initiated turn has no prompt ID. Use the empty key for that stream.
    streaming: Option<String>,
    calls: HashMap<String, usize>,
}

impl History {
    // Append-only: the first contributing event identifies a row for its lifetime.
    fn apply(&mut self, update: Update) -> Option<usize> {
        self.sequence += 1;
        let ix = self.rows.len();
        let content = match update {
            Update::TextDelta { text, message_id } => {
                let message_id = message_id.unwrap_or_default();
                if self.streaming.as_ref() == Some(&message_id)
                    && let Some(Row {
                        content: Content::Assistant(body),
                        ..
                    }) = self.rows.last_mut()
                {
                    body.push_str(&text);
                    return Some(ix - 1);
                }
                self.streaming = Some(message_id);
                Content::Assistant(text)
            }
            Update::ReasoningDelta { text, message_id } => {
                let message_id = message_id.unwrap_or_default();
                if self.streaming.as_ref() == Some(&message_id)
                    && let Some(Row {
                        content:
                            Content::Disclosure {
                                details: Details::Reasoning(input),
                                open,
                            },
                        ..
                    }) = self.rows.last_mut()
                {
                    input.push_str(&text);
                    return open.then_some(ix - 1);
                }
                self.streaming = Some(message_id);
                Content::Disclosure {
                    details: Details::Reasoning(text),
                    open: false,
                }
            }
            Update::Prompt { text, from } => {
                self.streaming = None;
                if from.is_some() || text.is_empty() {
                    return None;
                }
                Content::User(text.into())
            }
            Update::ToolUse {
                tool_use_id,
                tool_name,
                input,
            } => {
                self.calls.insert(tool_use_id, ix);
                self.streaming = None;
                Content::Disclosure {
                    details: Details::Tool {
                        name: tool_name.into(),
                        summary: Details::summary(&input),
                        input: input.to_string().into(),
                        result: None,
                    },
                    open: false,
                }
            }
            Update::ToolResult {
                tool_use_id,
                result,
            } => {
                let ix = self.calls.remove(&tool_use_id)?;
                if let Content::Disclosure {
                    details: Details::Tool { result: slot, .. },
                    ..
                } = &mut self.rows[ix].content
                {
                    *slot = Some((result.text.into(), result.is_error));
                }
                return Some(ix);
            }
            Update::Result { result } => {
                self.end_turn();
                // Success text duplicates the stream, including in session/get.
                if !result.is_error {
                    return None;
                }
                Content::Error(result.text.into())
            }
            Update::Exited { error } => {
                self.end_turn();
                Content::Error(error.into())
            }
            Update::Parked => {
                self.end_turn();
                return None;
            }
            Update::PromptCancelled { error: Some(error) } => Content::Error(error.into()),
            _ => return None,
        };
        self.rows.push(Row {
            id: format!("event-{}", self.sequence).into(),
            content,
        });
        Some(ix)
    }

    fn end_turn(&mut self) {
        self.calls.clear();
        self.streaming = None;
    }
}

pub struct Transcript {
    history: History,
    scroller: Entity<MessageScrollerState>,
    _scroll: Subscription,
}

impl Transcript {
    pub fn new(updates: Vec<Update>, cx: &mut Context<Self>) -> Self {
        let mut history = History::default();
        for update in updates {
            history.apply(update);
        }
        let scroller = cx.new(|cx| MessageScrollerState::new(history.rows.len(), cx));
        let scroll = cx.observe(&scroller, |_, _, cx| cx.notify());
        Self {
            history,
            scroller,
            _scroll: scroll,
        }
    }

    pub fn apply(&mut self, update: Update, cx: &mut Context<Self>) {
        if let Some(ix) = self.history.apply(update) {
            self.changed(ix, cx);
        }
    }

    fn changed(&self, ix: usize, cx: &mut Context<Self>) {
        self.scroller.update(cx, |state, cx| {
            if ix == state.item_count() {
                state.append(1, cx);
            } else {
                state.remeasure_items(ix..ix + 1, cx);
            }
        });
    }

    fn toggle(&mut self, ix: usize, cx: &mut Context<Self>) {
        if let Content::Disclosure { open, .. } = &mut self.history.rows[ix].content {
            *open = !*open;
            self.changed(ix, cx);
        }
    }

    fn row(
        view: &Entity<Self>,
        ix: usize,
        window: &mut Window,
        cx: &mut App,
    ) -> impl IntoElement + use<> {
        let row = &view.read(cx).history.rows[ix];
        let mut message = Message::new();
        let mut wrapper = div()
            .id(row.id.clone())
            .role(Role::ListItem)
            .test_support()
            .min_w_0();
        #[cfg(feature = "measure")]
        let mut markdown = None;
        let bubble = match &row.content {
            Content::User(text) => {
                wrapper = wrapper.aria_label(text.clone());
                message = message.alignment(MessageAlignment::End);
                Bubble::new()
                    .with_variant(BubbleVariant::Secondary)
                    .child(text.clone())
            }
            Content::Assistant(text) => {
                let body = SharedString::from(text);
                wrapper = wrapper.aria_label(body.clone());
                let state = window.use_keyed_state(row.id.clone(), cx, |_, cx| {
                    gpui_kit::component::text::TextViewState::markdown(&body, cx)
                });
                state.update(cx, |state, cx| state.set_text(&body, cx));
                #[cfg(feature = "measure")]
                {
                    markdown = Some(state.clone());
                }
                Bubble::new().with_variant(BubbleVariant::Ghost).child(
                    TextView::new(&state)
                        .image_source(|_| ImageSource::Custom(Arc::new(|_, _| None))),
                )
            }
            Content::Error(text) => {
                wrapper = wrapper.aria_label(format!("Error: {text}"));
                Bubble::new()
                    .with_variant(BubbleVariant::Destructive)
                    .child(text.clone())
            }
            Content::Disclosure { details, open } => {
                let (name, summary) = match details {
                    Details::Reasoning(_) => ("Reasoning".into(), None),
                    Details::Tool { name, summary, .. } => (name.clone(), Some(summary.clone())),
                };
                let button = Button::new("tool")
                    .small()
                    .ghost()
                    .flex_none()
                    .label(name)
                    .icon(if *open {
                        IconName::ChevronDown
                    } else {
                        IconName::ChevronRight
                    })
                    .aria_expanded(*open)
                    .on_click(window.listener_for(view, move |this, _, _, cx| {
                        this.toggle(ix, cx);
                    }));
                let heading =
                    h_flex()
                        .min_w_0()
                        .gap_2()
                        .child(button)
                        .when_some(summary, |line, text| {
                            line.child(
                                div()
                                    .min_w_0()
                                    .flex_1()
                                    .truncate()
                                    .text_sm()
                                    .text_color(cx.theme().muted_foreground)
                                    .child(text),
                            )
                        });
                let disclosure = Collapsible::new().gap_2().open(*open).child(heading);
                let disclosure = if *open {
                    let id = row.id.clone();
                    let details = details.clone();
                    disclosure.content(details.panel(&id, window, cx))
                } else {
                    disclosure
                };
                Bubble::new()
                    .with_variant(BubbleVariant::Ghost)
                    .child(disclosure)
            }
        };
        let wrapper = wrapper.child(message.content(MessageContent::new().bubble(bubble)));
        #[cfg(feature = "measure")]
        let wrapper = wrapper.child(measure::marker(ix, markdown));
        wrapper
    }
}

impl Render for Transcript {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let view = cx.entity();
        MessageScroller::new(
            ("transcript", cx.entity_id()),
            self.scroller.clone(),
            move |ix, window, cx| Self::row(&view, ix, window, cx),
        )
        .with_row_style(StyleRefinement::default().px_4().pb_4())
        .flex_1()
        .min_h_0()
        .w_full()
    }
}
