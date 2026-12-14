//! macOS-only release experiment. The paint marker records parsed, not queued, text.
use super::*;
use crate::{Client, Event, Selection, Snapshot};
use gpui_kit::component::text::TextViewState;
use std::time::{Duration, Instant};

unsafe extern "C" {
    fn ox_measure();
    fn ox_begin(phase: usize, step: usize);
    fn ox_row(row: usize, bytes: usize, visible: usize);
    fn ox_output(bytes: usize);
}

pub(super) fn output_marker(bytes: usize) -> impl IntoElement {
    canvas(
        |_, _, _| (),
        move |bounds, _, window, _| {
            if bounds.intersects(&window.content_mask().bounds) {
                unsafe { ox_output(bytes) };
            }
        },
    )
    .absolute()
    .top_0()
    .left_0()
    .size_full()
}

pub(super) fn marker(ix: usize, markdown: Option<Entity<TextViewState>>) -> impl IntoElement {
    canvas(
        |_, _, _| (),
        move |bounds, _, window, cx| {
            if bounds.intersects(&window.content_mask().bounds) {
                let (bytes, visible) = markdown.as_ref().map_or((0, 0), |view| {
                    let parsed = view.read(cx).rendered_text();
                    (parsed.source().len(), parsed.len())
                });
                unsafe { ox_row(ix + 1, bytes, visible) };
            }
        },
    )
    .absolute()
    .top_0()
    .left_0()
    .size_full()
}

fn heavy() -> String {
    use std::fmt::Write;
    let mut text = String::new();
    for block in 0..10 {
        writeln!(text, "## Report {block}\n\n- Timings\n  - Warm cache\n  - Cold cache\n\n| File | Time |\n| --- | ---: |\n| lib.rs | 42 |\n| mod.rs | 16 |\n\n```rust").unwrap();
        for line in 0..72 {
            writeln!(
                text,
                "pub fn sample_{block}_{line:02}(n: usize) -> usize {{ n * {line:02} + {block} }}"
            )
            .unwrap();
        }
        text.push_str("```\n\n");
    }
    text.push_str("**End of report.**");
    text
}

pub fn run(name: String, window: &mut Window, cx: &mut Context<Client>) {
    cx.activate(true);
    unsafe { ox_measure() };

    let data = match name.as_str() {
        "stream" => Vec::new(),
        "tool" => {
            let mut output =
                "src/engine.rs: cached artifact, checksum verified and ready for reuse\n"
                    .repeat(16_000);
            output.truncate(1 << 20);
            serde_json::to_vec(&serde_json::json!({"state":"idle", "history":[
                {"type":"tool_use","tool_use_id":"a","tool_name":"Shell","input":{"command":"cargo build"}},
                {"type":"tool_result","tool_use_id":"a","result":{"is_error":false,"text":output}}
            ]})).unwrap()
        }
        _ => std::fs::read(name).unwrap(),
    };
    let run = Run {
        client: cx.entity(),
        data,
        tick: 0,
        tool: None,
        rows: 0,
        stream: None,
    };
    run.schedule(window);
}

struct Run {
    client: Entity<Client>,
    data: Vec<u8>,
    tick: usize,
    tool: Option<usize>,
    rows: usize,
    stream: Option<(Instant, String, usize)>,
}

impl Run {
    fn schedule(mut self, window: &mut Window) {
        window.on_next_frame(move |window, cx| {
            self.tick += 1;

            if self.tick >= 10 && !self.advance(window, cx) {
                cx.quit();
                return;
            }
            self.schedule(window);
        });
    }

    fn advance(&mut self, window: &mut Window, cx: &mut App) -> bool {
        let tick = self.tick - 10;
        if self.data.is_empty() {
            if self.stream.is_none() {
                self.stream(window, cx);
            }
            let (start, text, ix) = self.stream.as_mut().unwrap();
            // A fixed input clock, not one fragment per rendered frame. Deliver
            // all overdue deltas, so a slow frame cannot slow the source down.
            let elapsed = start.elapsed();
            let count = text.len().div_ceil(100);
            while *ix < count && elapsed >= Duration::from_millis(*ix as u64 * 20) {
                let chunk = text[*ix * 100..((*ix + 1) * 100).min(text.len())].to_string();
                unsafe { ox_begin(4, *ix) };
                self.client.update(cx, |client, cx| {
                    client.receive(
                        Event::Update(
                            "Compiler-0".into(),
                            Update::TextDelta {
                                text: chunk,
                                message_id: None,
                            },
                        ),
                        window,
                        cx,
                    )
                });
                *ix += 1;
            }
            return elapsed < Duration::from_millis(count as u64 * 20 + 2000);
        }
        if tick < 120 {
            if tick.is_multiple_of(10) {
                unsafe { ox_begin(1, tick / 10) };
                let snapshot: Snapshot = serde_json::from_slice(&self.data).unwrap();
                self.client.update(cx, |client, cx| {
                    client.install("Compiler-0".into(), snapshot, window, cx)
                });
            } else if tick % 10 == 8 && tick < 110 {
                self.client.update(cx, |client, cx| {
                    client.selection = Selection::Empty;
                    cx.notify();
                });
            }
            return true;
        }
        let Selection::Open { transcript, .. } = &self.client.read(cx).selection else {
            unreachable!()
        };
        let transcript = transcript.clone();
        let state = transcript.read(cx);
        let scroller = state.scroller.clone();
        if tick == 120 {
            self.rows = state.history.rows.len();
            self.tool = state.history.rows.iter().position(|row| matches!(&row.content, Content::Disclosure {details: Details::Tool {result: Some((result, _)), ..}, ..} if result.len() >= 36_000));
            eprintln!(
                "rows {} tool {:?} viewport {:?} scale {}",
                self.rows,
                self.tool,
                window.viewport_size(),
                window.scale_factor()
            );
        }
        let Some(tool) = self.tool else {
            return tick < 130;
        };
        let scroll_ticks = if self.rows > 1 {
            self.rows.div_ceil(4) + 1
        } else {
            0
        };
        let tick = tick - 120;
        if tick < scroll_ticks {
            unsafe { ox_begin(2, tick) };
            scroller.update(cx, |s, cx| {
                if tick * 4 < self.rows {
                    s.scroll_to_item(tick * 4, cx);
                } else {
                    s.scroll_to_end(cx);
                }
            });
            return true;
        }
        let tick = tick - scroll_ticks;
        if tick == 5 {
            unsafe { ox_begin(0, 0) };
            scroller.update(cx, |s, cx| s.scroll_to_item(tool, cx));
        }
        if (10..130).contains(&tick) && tick.is_multiple_of(5) {
            unsafe { ox_begin(if tick.is_multiple_of(10) { 3 } else { 0 }, tick / 10) };
            transcript.update(cx, |t, cx| {
                t.toggle(tool, cx);
                cx.notify();
            });
            scroller.update(cx, |s, cx| s.scroll_to_item(tool, cx));
        }
        tick < 140
    }

    fn stream(&mut self, window: &mut Window, cx: &mut App) {
        let text = heavy();
        let count = text.len().div_ceil(100);
        eprintln!("bytes {} fragments {count}", text.len());
        self.client.update(cx, |client, cx| {
            client.install(
                "Compiler-0".into(),
                Snapshot {
                    state: "running".into(),
                    history: vec![],
                },
                window,
                cx,
            );
        });
        self.stream = Some((Instant::now(), text, 0));
    }
}
