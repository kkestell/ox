//! Offline scenes. Never connect to or send a prompt to the daemon.
use super::*;
use crate::rpc::Outcome;
use std::time::Duration;

pub enum Scene {
    Empty,
    Session,
    Stream,
    Sidebar,
    Fixture(Snapshot),
    #[cfg(feature = "measure")]
    Measure(String),
}

impl Scene {
    pub fn demo(name: &str) -> io::Result<Self> {
        Ok(match name {
            "empty" => Self::Empty,
            "session" => Self::Session,
            "stream" => Self::Stream,
            "sidebar" => Self::Sidebar,
            _ => {
                return Err(io::Error::other(
                    "expected empty, session, stream or sidebar",
                ));
            }
        })
    }

    pub fn show(self, window: &mut Window, cx: &mut Context<Client>) -> Client {
        let mut client = Client::local(window, cx);
        let fixture = matches!(self, Self::Fixture(_));
        let mut labels = if fixture {
            vec!["Saved session"]
        } else {
            vec![
                "Compare build times",
                "Update release notes",
                "Review cache keys",
            ]
        };
        if matches!(self, Self::Sidebar) {
            labels.extend([
                "Investigate intermittent test failures on macOS",
                "Profile the parser",
                "Check the changelog",
                "Review logging",
                "Check dependencies",
                "Test offline mode",
                "Measure startup",
                "Fix a typo",
                "Prepare beta build",
                "Refresh fixtures",
                "Document the API",
            ]);
        }
        let groups = if matches!(self, Self::Sidebar) {
            vec!["Compiler", "Workbench", "Documentation", "Website"]
        } else {
            vec![if fixture { "Local file" } else { "Compiler" }]
        };
        client.workspaces = groups
            .into_iter()
            .map(|group| Workspace {
                path: group.into(),
                name: None,
                sessions: labels
                    .iter()
                    .enumerate()
                    .map(|(ix, label)| Session {
                        session_id: format!("{group}-{ix}"),
                        label: (*label).into(),
                        state: if ix == 1 { "parked" } else { "idle" }.into(),
                    })
                    .collect(),
            })
            .collect();
        let snapshot = match self {
            Self::Empty => return client,
            #[cfg(feature = "measure")]
            Self::Measure(name) => {
                crate::transcript::measure::run(name, window, cx);
                return client;
            }
            Self::Fixture(snapshot) => snapshot,
            Self::Stream => {
                client._reader = Some(cx.spawn_in(window, async move |this, cx| {
                    for word in "The warm build takes half as long. Both runs used the same compiler. The saved artifacts cut the time spent rebuilding dependencies. Check the timings again after the next dependency update.".split_inclusive(' ') {
                        cx.background_executor().timer(Duration::from_millis(150)).await;
                        if this.update_in(cx, |client, window, cx| client.receive(Event::Update("Compiler-0".into(), delta(word)), window, cx)).is_err() { return; }
                    }
                    let _ = this.update_in(cx, |client, _, cx| { client.session_mut("Compiler-0").unwrap().state = "idle".into(); cx.notify(); });
                }));
                Snapshot {
                    state: "running".into(),
                    history: vec![prompt(), delta(REPLY)],
                }
            }
            _ => Snapshot {
                state: "idle".into(),
                history: vec![
                    prompt(),
                    Update::ReasoningDelta {
                        text: "Compare two runs on the same machine.".into(),
                        message_id: None,
                    },
                    Update::ToolUse {
                        tool_use_id: "read".into(),
                        tool_name: "Read".into(),
                        input: json!({"path":"build.log"}),
                    },
                    Update::ToolResult {
                        tool_use_id: "read".into(),
                        result: Outcome {
                            text: "Cold: 12 s\nWarm: 6 s".into(),
                            is_error: false,
                        },
                    },
                    Update::ToolUse {
                        tool_use_id: "run".into(),
                        tool_name: "Shell".into(),
                        input: json!({"command":"cargo test"}),
                    },
                    Update::ToolResult {
                        tool_use_id: "run".into(),
                        result: Outcome {
                            text: "18 tests passed".into(),
                            is_error: false,
                        },
                    },
                    delta(REPLY),
                    Update::Exited {
                        error: "Connection lost. Restart to reconnect.".into(),
                    },
                ],
            },
        };
        let id = client.workspaces[0].sessions[0].session_id.clone();
        client.install(id, snapshot, window, cx);
        client
    }
}

const REPLY: &str = "**Build times**\n\n```rust\nlet saved = cold - warm;\n```\n\n| Build | Time |\n| --- | ---: |\n| Cold | 12 s |\n| Warm | 6 s |\n\n";
fn prompt() -> Update {
    Update::Prompt {
        text: "Compare the two builds.".into(),
        from: None,
    }
}
fn delta(text: &str) -> Update {
    Update::TextDelta {
        text: text.into(),
        message_id: None,
    }
}
