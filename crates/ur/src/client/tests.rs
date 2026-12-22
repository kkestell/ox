//! Production windows and socket workers, private daemon and scripted agent.

#[path = "../../../urd/tests/common/mod.rs"]
pub(super) mod common;
mod live;

use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::net::Shutdown;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::{self, Receiver};
use std::thread;
use std::time::{Duration, Instant};

use super::{Client, RETRY, init, launch_notice, window};
use crate::{BUILD_ID, bin_dir, service};
use common::{Client as Observer, HANG, roots, scripted, until};
use gpui_kit::{
    AnyWindowHandle, App, AppContext, Entity, Focusable, ScrollDelta, TestAppContext,
    VisualTestContext, Window,
    component::{ActiveTheme, Theme, ThemeMode},
    point, px, size,
    test::{TestQueryExt, TestWindowExt},
};
use serde_json::json;
use ur_protocol::{
    Choice, HarnessInfo, Hello, HelloReply, Item, PROTOCOL, Paths, Request, RequestBody, Response,
    ResponseBody, SessionInfo, SessionState, Setting, Stop, Welcome, read_message, write_message,
};

fn request(paths: &Paths, body: RequestBody) -> ResponseBody {
    let mut client = Observer::new(paths);
    client.send(1, body);
    client.reply(1)
}

fn session(paths: &Paths, dir: &Path) -> i64 {
    fs::create_dir_all(dir).unwrap();
    let ResponseBody::SessionStarted { session } = request(
        paths,
        RequestBody::StartSession {
            directory: dir.display().to_string(),
            harness: "fixture".into(),
        },
    ) else {
        panic!("failed to start")
    };
    let mut list = Observer::new(paths);
    list.send(9, RequestBody::WatchSessions);
    loop {
        if let ResponseBody::Session { session: info } = list.reply(9)
            && info.id == session
            && info.state == SessionState::Ready
        {
            return session;
        }
    }
}

fn send(paths: &Paths, session: i64, text: &str) {
    assert_eq!(
        request(
            paths,
            RequestBody::Send {
                session,
                text: text.into()
            }
        ),
        ResponseBody::Accepted
    );
}

fn stop(paths: &Paths, session: i64) {
    assert_eq!(
        request(paths, RequestBody::StopSession { session }),
        ResponseBody::Accepted
    );
}

const PREFIX: &str = "The **reader** keeps its place.\n\n```rust\nlet offset = reader.position();\n```\n\nWaiting for output.";
const SUFFIX: &str = " The answer is complete.";

fn story(dir: &Path, earlier: usize) {
    let update = |update: serde_json::Value| {
        json!({"jsonrpc":"2.0", "method":"session/update",
            "params":{"sessionId":"s", "update":update}})
    };
    let chunk = |kind: &str, text: &str| {
        update(json!({"sessionUpdate":kind, "content":{"type":"text", "text":text}}))
    };
    let call = |id: &str, path: &str| {
        update(
            json!({"sessionUpdate":"tool_call", "toolCallId":id, "title":"read",
            "rawInput":{"path":path}}),
        )
    };
    let result = |id: &str, text: &str| {
        update(
            json!({"sessionUpdate":"tool_call_update", "toolCallId":id, "status":"completed",
            "content":[{"type":"content", "content":{"type":"text", "text":text}}]}),
        )
    };
    let mut events = fs::File::create(dir.join("events")).unwrap();
    let mut emit = |event| writeln!(events, "{event}").unwrap();
    for n in 0..earlier {
        if n % 2 == 0 {
            let content = format!(
                "### File {n}\n\n{}",
                "Read the implementation and its tests. ".repeat(16)
            );
            emit(chunk("agent_message_chunk", &content));
        } else {
            let id = format!("f{n}");
            emit(call(&id, &format!("src/file{n}.rs")));
            emit(result(&id, "fn main() {}"));
        }
    }
    emit(chunk("agent_thought_chunk", "Check the saved position."));
    emit(call("a", "src/reader.rs"));
    emit(call("b", "large.log"));
    let huge = if earlier == 0 {
        "reader: resumed at byte 4096".into()
    } else {
        "🌲\n\t\"\\\u{1}".repeat(140_000)
    };
    emit(result("b", &huge));
    emit(result("a", "fn position(&self) -> u64 { self.offset }"));
    emit(chunk(
        "agent_message_chunk",
        if earlier == 0 {
            "The reader saves its **byte offset** after each complete line.\n\n```rust\nlet offset = reader.position();\n```\n\nThe log shows it resumed at byte 4096."
        } else {
            PREFIX
        },
    ));
    let answer = if earlier == 0 {
        String::new()
    } else {
        format!("{}\n", chunk("agent_message_chunk", SUFFIX))
    };
    fs::write(dir.join("answer"), answer).unwrap();
}

// Forward a single client connection. Dropping it cuts the window off while
// the same daemon, agent and independent observer keep working.
struct Relay {
    window: UnixStream,
    daemon: UnixStream,
    opens: Receiver<Instant>,
    bytes: Arc<AtomicUsize>,
}

impl Drop for Relay {
    fn drop(&mut self) {
        let _ = self.window.shutdown(Shutdown::Both);
        let _ = self.daemon.shutdown(Shutdown::Both);
    }
}

impl Relay {
    fn listen(paths: &Paths, front: &Paths) -> Receiver<Self> {
        fs::create_dir_all(front.state()).unwrap();
        let _ = fs::remove_file(front.socket());
        let listener = UnixListener::bind(front.socket()).unwrap();
        let socket = paths.socket();
        let (tx, rx) = mpsc::channel();
        thread::spawn(move || {
            let (window, _) = listener.accept().unwrap();
            drop(listener);
            let daemon = UnixStream::connect(socket).unwrap();
            let bytes = Arc::new(AtomicUsize::new(0));
            let (open, opens) = mpsc::channel();
            tx.send(Self {
                window: window.try_clone().unwrap(),
                daemon: daemon.try_clone().unwrap(),
                opens,
                bytes: Arc::clone(&bytes),
            })
            .unwrap();
            let upstream = daemon.try_clone().unwrap();
            let client = window.try_clone().unwrap();
            let count = Arc::clone(&bytes);
            thread::spawn(move || {
                for line in BufReader::new(client).lines().map_while(Result::ok) {
                    if line.contains("\"type\":\"open_conversation\"") {
                        bytes.store(0, Ordering::Relaxed);
                        let _ = open.send(Instant::now());
                    }
                    if writeln!(&upstream, "{line}").is_err() {
                        break;
                    }
                }
                let _ = upstream.shutdown(Shutdown::Both);
            });
            let mut input = BufReader::new(daemon);
            while let Ok(bytes) = input.fill_buf() {
                if bytes.is_empty() {
                    break;
                }
                count.fetch_add(bytes.len(), Ordering::Relaxed);
                if (&window).write_all(bytes).is_err() {
                    break;
                }
                let n = bytes.len();
                input.consume(n);
            }
            let _ = window.shutdown(Shutdown::Both);
        });
        rx
    }
}

struct Ui {
    handle: AnyWindowHandle,
    view: Entity<Client>,
}

impl Ui {
    async fn open(cx: &mut TestAppContext, paths: &Paths, notice: Option<String>) -> Self {
        cx.executor().allow_parking();
        cx.update(init);
        cx.update(|cx| Theme::change(ThemeMode::Dark, None, cx));
        let socket = paths.socket();
        let (handle, view) = cx
            .update(|cx| {
                gpui_kit::open_window(window::options(cx), cx, move |window, cx| {
                    cx.new(|cx| Client::new(socket, notice, window, cx))
                })
            })
            .await
            .unwrap();
        cx.update(|cx| assert!(!cx.theme().is_dark(), "ignored the system appearance"));
        VisualTestContext::from_window(handle, cx).simulate_accessibility_activation();
        Self { handle, view }
    }

    fn frame<T>(
        &self,
        cx: &mut TestAppContext,
        check: impl FnOnce(&mut Window, &mut App) -> T,
    ) -> T {
        cx.run_until_parked();
        cx.update_window(self.handle, |_, window, cx| {
            window.render_frame(cx);
            check(window, cx)
        })
        .unwrap()
    }

    fn wait(
        &self,
        cx: &mut TestAppContext,
        what: &str,
        mut probe: impl FnMut(&mut Window, &mut App) -> bool,
    ) {
        let deadline = Instant::now() + HANG;
        while !self.frame(cx, |window, cx| probe(window, cx)) {
            assert!(
                Instant::now() < deadline,
                "test hung: {what}; {:?}",
                self.frame(cx, |window, _| window.elements().clone())
            );
            cx.executor().advance_clock(RETRY);
            thread::sleep(Duration::from_millis(10));
        }
    }

    fn next<T>(&self, cx: &mut TestAppContext, source: &Receiver<T>) -> T {
        let mut received = None;
        self.wait(cx, "socket message", |_, _| {
            received = source.try_recv().ok();
            received.is_some()
        });
        received.unwrap()
    }

    fn ready(&self, cx: &mut TestAppContext, session: i64) {
        self.wait(cx, "ready conversation", |w, cx| {
            let client = self.view.read(cx);
            client.selected == Some(session)
                && client
                    .action_target()
                    .is_some_and(|s| s.state == SessionState::Ready)
                && w.find("harness").label() == Some("Fixture")
                && w.find("setting-model").value() == Some("fixture")
        });
    }

    fn click(&self, cx: &mut TestAppContext, id: &str) {
        self.frame(cx, |w, cx| w.click(id.to_owned(), cx));
    }

    fn press(&self, cx: &mut TestAppContext, key: &str) {
        self.frame(cx, |w, cx| w.press(key, cx));
    }

    fn close(self, cx: &mut TestAppContext) {
        self.press(cx, "cmd-w");
        let view = self.view.downgrade();
        drop(self);
        cx.update(|cx| assert_eq!(cx.windows().len(), 0));
        cx.run_until_parked();
        assert!(view.upgrade().is_none());
    }
}

#[gpui_kit::test]
async fn window_shows_approval_instead_of_a_registration_error(cx: &mut TestAppContext) {
    let (_root, paths) = roots();
    let denied = || Err(anyhow::anyhow!("denied"));
    assert_eq!(launch_notice(Ok(()), service::Status::Enabled), None);
    assert_eq!(
        launch_notice(denied(), service::Status::NotFound).as_deref(),
        Some("Couldn’t register urd: denied")
    );
    let notice = launch_notice(denied(), service::Status::RequiresApproval);
    let ui = Ui::open(cx, &paths, notice).await;
    ui.wait(cx, "failed first connection", |w, _| {
        w.find("connection")
            .label()
            .unwrap()
            .starts_with("Can’t connect")
    });
    ui.frame(cx, |window, _| {
        assert!(
            window
                .debug_a11y_tree_json()
                .unwrap()
                .contains("Allow Ur in System Settings → Login Items & Extensions.")
        );
        assert_eq!(window.find("new").disabled(), Some(true));
    });
    let daemon = scripted(&bin_dir().join("urd"), &paths, &[]);
    ui.wait(cx, "summary watch", |_, cx| ui.view.read(cx).online());
    ui.frame(cx, |window, _| {
        assert!(
            !window
                .debug_a11y_tree_json()
                .unwrap()
                .contains("Allow Ur in System Settings")
        );
        assert!(window.find_by_label(&format!("Ur {BUILD_ID}")).visible());
        assert!(window.find_by_label("urd dev").visible());
    });
    let clients = Observer::new(&paths).list_clients();
    assert_eq!(clients.iter().filter(|c| c.name == "ur").count(), 1);
    assert_eq!(Observer::new(&paths).welcome.pid, daemon.pid());
    VisualTestContext::from_window(ui.handle, cx).deactivate_window();
    cx.update(|cx| {
        assert!(cx.active_window().is_none());
        assert!(cx.is_action_available(&window::Quit));
    });
    ui.close(cx);
}

#[gpui_kit::test]
async fn disconnect_switch_and_reopen_during_output(cx: &mut TestAppContext) {
    const LAST: usize = 44;
    let (root, paths) = roots();
    let daemon = scripted(&bin_dir().join("urd"), &paths, &[]);
    let other = session(&paths, &root.path().join("other/project"));
    let dir = root.path().join("work/project");
    let id = session(&paths, &dir);
    story(&dir, LAST - 4);
    let front = Paths::new(root.path().join("window"), paths.data());
    let listening = Relay::listen(&paths, &front);
    let ui = Ui::open(cx, &front, None).await;
    let relay = ui.next(cx, &listening);
    ui.ready(cx, id);
    let prompt = format!("inspect {}", "🌲".repeat(300));
    send(&paths, id, &prompt);
    inspect_answer(&ui, cx, id, &prompt, &dir);
    drop(relay);
    ui.wait(cx, "disconnected window", |w, _| {
        w.try_find("connection").is_some()
    });
    ui.frame(cx, |w, cx| {
        for id in ["new", "stop", "interrupt"] {
            assert_eq!(w.find(id).disabled(), Some(true));
        }
        w.press("escape", cx);
        assert!(w.find("item-44").visible());
    });
    let listening = Relay::listen(&paths, &front);
    let _relay = ui.next(cx, &listening);
    ui.wait(cx, "reopened unfinished text", |_, cx| {
        let client = ui.view.read(cx);
        client.action_target().is_some_and(|s| s.id == id)
            && matches!(&client.transcript.rows[LAST].item, Item::Text {text, complete:false, ..} if text == PREFIX)
    });
    ui.click(cx, "session-1");
    ui.ready(cx, other);
    ui.frame(cx, |w, cx| w.input("my draft", cx));
    fs::write(dir.join("finish"), []).unwrap();
    ui.wait(cx, "background completion", |_, cx| {
        ui.view.read(cx).sessions[&id].state == SessionState::Ready
    });
    ui.frame(cx, |w, cx| {
        let client = ui.view.read(cx);
        assert_eq!(client.selected, Some(other));
        assert!(client.transcript.rows.is_empty());
        assert!(client.composer.focus_handle(cx).is_focused(w));
        assert_eq!(client.composer.read(cx).value().as_str(), "my draft");
    });
    ui.click(cx, "session-2");
    ui.ready(cx, id);
    let items = |ui: &Ui, cx: &mut TestAppContext| {
        ui.frame(cx, |_, cx| {
            ui.view
                .read(cx)
                .transcript
                .rows
                .iter()
                .map(|r| (r.position, r.item.clone()))
                .collect::<Vec<_>>()
        })
    };
    let before = items(&ui, cx);
    assert!(
        matches!(&before[LAST].1, Item::Text {text, complete:true, ..} if text == &format!("{PREFIX}{SUFFIX}"))
    );
    assert_eq!(before.len(), LAST + 1);
    assert_eq!(Observer::new(&paths).welcome.pid, daemon.pid());
    assert_eq!(
        fs::read_to_string(dir.join("received"))
            .unwrap()
            .lines()
            .count(),
        1
    );
    ui.close(cx);
    stop(&paths, id);
    let fresh = Ui::open(cx, &paths, None).await;
    fresh.wait(cx, "readable stopped history", |w, cx| {
        fresh.view.read(cx).sessions.get(&id).map(|s| &s.state)
            == Some(&SessionState::Stopped(Stop::User))
            && w.try_find("item-44").is_some_and(|e| e.visible())
    });
    fresh.frame(cx, |_, cx| {
        assert!(fresh.view.read(cx).transcript.rows[1].markdown.is_none());
    });
    assert!(
        before == items(&fresh, cx),
        "different conversation after reopening"
    );
    fresh.close(cx);
}

fn inspect_answer(ui: &Ui, cx: &mut TestAppContext, id: i64, prompt: &str, dir: &Path) {
    ui.wait(cx, "parsed Markdown", |w, cx| {
        let client = ui.view.read(cx);
        let rows = &client.transcript.rows;
        rows.get(44)
            .and_then(|r| r.markdown.as_ref())
            .is_some_and(|(state, _)| {
                state
                    .read(cx)
                    .rendered_text()
                    .as_str()
                    .contains("let offset = reader.position();")
            })
            && w.find("item-44").visible()
    });
    ui.frame(cx, |w, cx| {
        let client = ui.view.read(cx);
        assert_eq!(
            client.sessions[&id].title,
            prompt.chars().take(80).collect::<String>()
        );
        assert_eq!(client.transcript.rows[0].item, Item::User(prompt.into()));
        let Item::Tool { result, .. } = &client.transcript.rows[43].item else {
            panic!("missing tool")
        };
        assert_eq!(result[0]["text"], "🌲\n\t\"\\\u{1}".repeat(140_000));
        assert!(
            w.find_by_label(dir.canonicalize().unwrap().to_str().unwrap())
                .visible()
        );
        assert!(w.find_by_label("Thinking").visible());
        assert!(w.find_by_label("read · Succeeded  src/reader.rs").visible());
        let bounds = w.find("item-44").bounds();
        let begin = bounds.origin + point(px(18.), px(14.));
        w.drag(begin, begin + point(px(188.), px(0.)), cx);
        w.press("secondary-c", cx);
        assert!(
            cx.read_from_clipboard()
                .and_then(|item| item.text())
                .is_some_and(|s| s.contains("reader"))
        );
        w.within("item-41").click("disclosure", cx);
    });
    ui.wait(cx, "expanded thought", |_, cx| {
        ui.view.read(cx).transcript.rows[41]
            .markdown
            .as_ref()
            .is_some_and(|(state, _)| {
                state
                    .read(cx)
                    .rendered_text()
                    .as_str()
                    .contains("Check the saved position.")
            })
    });
}

struct Peer {
    stream: UnixStream,
    requests: Receiver<Request>,
}

impl Peer {
    fn listen(paths: &Paths) -> Receiver<Self> {
        fs::create_dir_all(paths.state()).unwrap();
        let _ = fs::remove_file(paths.socket());
        let listener = UnixListener::bind(paths.socket()).unwrap();
        let (tx, rx) = mpsc::channel();
        thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            drop(listener);
            let mut input = BufReader::new(stream.try_clone().unwrap());
            read_message::<Hello>(&mut input).unwrap().unwrap();
            write_message(
                &stream,
                &HelloReply::Welcome(Welcome {
                    protocol: PROTOCOL,
                    build: "test".into(),
                    pid: 1,
                }),
            )
            .unwrap();
            let (out, requests) = mpsc::channel();
            tx.send(Self { stream, requests }).unwrap();
            while let Ok(Some(request)) = read_message(&mut input) {
                if out.send(request).is_err() {
                    break;
                }
            }
        });
        rx
    }

    fn reply(&self, id: u64, body: ResponseBody) {
        write_message(&self.stream, &Response { id, body }).unwrap();
    }

    fn expect(&self, ui: &Ui, cx: &mut TestAppContext, body: &RequestBody) -> u64 {
        let got = ui.next(cx, &self.requests);
        assert_eq!(&got.body, body);
        got.id
    }

    fn open(&self, ui: &Ui, cx: &mut TestAppContext) -> u64 {
        let harnesses = self.expect(ui, cx, &RequestBody::ListHarnesses);
        let harness = HarnessInfo {
            id: "fixture".into(),
            name: "Fixture".into(),
        };
        self.reply(
            harnesses,
            ResponseBody::Harnesses {
                harnesses: vec![harness],
            },
        );
        let list = self.expect(ui, cx, &RequestBody::WatchSessions);
        for id in [1, 2] {
            self.reply(list, ResponseBody::Session { session: info(id) });
        }
        self.reply(list, ResponseBody::SnapshotEnd);
        let open = self.expect(ui, cx, &RequestBody::OpenConversation { session: 2 });
        self.reply(open, ResponseBody::SnapshotEnd);
        ui.ready(cx, 2);
        open
    }

    fn closed(&self) {
        match self.requests.recv_timeout(HANG) {
            Err(mpsc::RecvTimeoutError::Disconnected) => (),
            Err(mpsc::RecvTimeoutError::Timeout) => panic!("test hung: closing connection"),
            Ok(request) => panic!("unexpected command: {request:?}"),
        }
    }
}

/// The scripted agent's settings, with Reflect's efforts once it is the model.
fn settings(model: &str, effort: &str) -> Vec<Setting> {
    let choices = |choices: &[(&str, &str)]| {
        (choices.iter())
            .map(|&(value, name)| Choice {
                value: value.into(),
                name: name.into(),
            })
            .collect()
    };
    let efforts: &[_] = if model == "reflect" {
        &[("off", "Off"), ("low", "Low")]
    } else {
        &[("off", "Off")]
    };
    vec![
        Setting {
            id: "model".into(),
            name: "Model".into(),
            value: model.into(),
            choices: choices(&[("fixture", "fixture"), ("reflect", "Reflect")]),
        },
        Setting {
            id: "effort".into(),
            name: "Effort".into(),
            value: effort.into(),
            choices: choices(efforts),
        },
    ]
}

fn info(id: i64) -> SessionInfo {
    SessionInfo {
        id,
        directory: "/project".into(),
        harness: "Fixture".into(),
        title: format!("Prompt {id}"),
        settings: settings("fixture", "off"),
        archived: false,
        state: SessionState::Ready,
    }
}

#[gpui_kit::test]
async fn sidebar_menu_stops_a_session_that_is_not_open(cx: &mut TestAppContext) {
    let (_dir, paths) = roots();
    let listening = Peer::listen(&paths);
    let ui = Ui::open(cx, &paths, None).await;
    let peer = ui.next(cx, &listening);
    peer.open(&ui, cx);
    ui.frame(cx, |w, cx| w.right_click("session-1", cx));
    ui.frame(cx, |w, cx| w.within("popup-menu").click(0usize, cx));
    peer.expect(&ui, cx, &RequestBody::StopSession { session: 1 });
    ui.close(cx);
    peer.closed();
}

#[gpui_kit::test]
async fn refused_settings_return_to_those_in_use(cx: &mut TestAppContext) {
    let (_dir, paths) = roots();
    let listening = Peer::listen(&paths);
    let ui = Ui::open(cx, &paths, None).await;
    let peer = ui.next(cx, &listening);
    peer.open(&ui, cx);
    let choose_next = |cx: &mut TestAppContext, select: &str| {
        ui.frame(cx, |w, cx| {
            w.click(select.to_owned(), cx);
            w.press("down", cx);
            w.press("enter", cx);
        });
    };
    let reflect = RequestBody::Configure {
        session: 2,
        setting: "model".into(),
        value: "reflect".into(),
    };
    choose_next(cx, "setting-model");
    let refused = peer.expect(&ui, cx, &reflect);
    ui.frame(cx, |w, _| {
        assert_eq!(w.find("setting-model").value(), Some("Reflect"));
        for id in ["setting-model", "send"] {
            assert_eq!(w.find(id).disabled(), Some(true), "{id} while applying");
        }
    });
    let message = "Model refused";
    peer.reply(
        refused,
        ResponseBody::Error {
            message: message.into(),
        },
    );
    ui.wait(cx, "previous model", |w, _| {
        w.find("setting-model").value() == Some("fixture")
            && w.debug_a11y_tree_json().unwrap().contains(message)
    });
    choose_next(cx, "setting-model");
    let accepted = peer.expect(&ui, cx, &reflect);
    let applied = SessionInfo {
        settings: settings("reflect", "off"),
        ..info(2)
    };
    peer.reply(
        super::watch::LIST,
        ResponseBody::Session { session: applied },
    );
    peer.reply(accepted, ResponseBody::Accepted);
    ui.wait(cx, "applied model", |w, _| {
        w.find("setting-model").value() == Some("Reflect")
            && w.find("setting-effort").value() == Some("Off")
            && w.find("setting-model").disabled() != Some(true)
    });
    choose_next(cx, "setting-effort");
    peer.expect(
        &ui,
        cx,
        &RequestBody::Configure {
            session: 2,
            setting: "effort".into(),
            value: "low".into(),
        },
    );
    ui.close(cx);
    peer.closed();
}

#[gpui_kit::test]
async fn old_streams_and_commands_cannot_overwrite_a_new_selection(cx: &mut TestAppContext) {
    let (_dir, paths) = roots();
    let listening = Peer::listen(&paths);
    let ui = Ui::open(cx, &paths, None).await;
    let peer = ui.next(cx, &listening);
    let old = peer.open(&ui, cx);
    ui.frame(cx, |w, cx| {
        w.input("one", cx);
        w.press("shift-enter", cx);
        w.input("two", cx);
        w.press("enter", cx);
    });
    let sent = peer.expect(
        &ui,
        cx,
        &RequestBody::Send {
            session: 2,
            text: "one\ntwo".into(),
        },
    );
    ui.click(cx, "session-1");
    let middle = peer.expect(&ui, cx, &RequestBody::OpenConversation { session: 1 });
    peer.reply(
        middle,
        ResponseBody::Item {
            position: 0,
            item: Item::User("stale".into()),
        },
    );
    ui.click(cx, "session-2");
    let current = peer.expect(&ui, cx, &RequestBody::OpenConversation { session: 2 });
    peer.reply(
        old,
        ResponseBody::Item {
            position: 0,
            item: Item::User("wrong".into()),
        },
    );
    peer.reply(
        middle,
        ResponseBody::Error {
            message: "wrong session".into(),
        },
    );
    peer.reply(current, ResponseBody::SnapshotEnd);
    peer.reply(
        sent,
        ResponseBody::Error {
            message: "old command".into(),
        },
    );
    ui.ready(cx, 2);
    ui.frame(cx, |w, cx| {
        let tree = w.debug_a11y_tree_json().unwrap();
        assert!(!tree.contains("wrong session") && !tree.contains("old command"));
        assert!(ui.view.read(cx).transcript.rows.is_empty());
        w.input("new", cx);
        w.click("send", cx);
    });
    let retry = RequestBody::Send {
        session: 2,
        text: "new".into(),
    };
    let refused = peer.expect(&ui, cx, &retry);
    peer.reply(
        refused,
        ResponseBody::Error {
            message: "try again".into(),
        },
    );
    ui.wait(cx, "refusal", |w, _| {
        w.debug_a11y_tree_json().unwrap().contains("try again")
    });
    ui.click(cx, "send");
    peer.expect(&ui, cx, &retry);
    peer.stream.shutdown(Shutdown::Write).unwrap();
    ui.wait(cx, "unknown outcome", |w, _| {
        w.debug_a11y_tree_json()
            .unwrap()
            .contains("outcome unknown")
    });
    peer.closed();
    let next = Peer::listen(&paths);
    let next = ui.next(cx, &next);
    next.open(&ui, cx);
    ui.frame(cx, |w, _| {
        assert!(
            w.debug_a11y_tree_json()
                .unwrap()
                .contains("outcome unknown")
        );
    });
    ui.close(cx);
    next.closed();
}

#[gpui_kit::test]
async fn steer_working_session_and_show_it_until_taken(cx: &mut TestAppContext) {
    let (_dir, paths) = roots();
    let listening = Peer::listen(&paths);
    let ui = Ui::open(cx, &paths, None).await;
    let peer = ui.next(cx, &listening);
    let open = peer.open(&ui, cx);
    let working = SessionInfo {
        state: SessionState::Working { work: 1 },
        ..info(2)
    };
    peer.reply(
        super::watch::LIST,
        ResponseBody::Session { session: working },
    );
    ui.wait(cx, "Steer", |w, _| w.find("send").label() == Some("Steer"));
    ui.frame(cx, |w, cx| {
        w.input("Skip the tests", cx);
        w.press("enter", cx);
    });
    let steer = RequestBody::Send {
        session: 2,
        text: "Skip the tests".into(),
    };
    let sent = peer.expect(&ui, cx, &steer);
    peer.reply(sent, ResponseBody::Accepted);
    peer.reply(
        open,
        ResponseBody::Queued {
            texts: vec!["Skip the tests".into()],
        },
    );
    ui.wait(cx, "queued steer", |w, cx| {
        ui.view.read(cx).composer.read(cx).value().is_empty()
            && w.try_find("queued-0")
                .is_some_and(|e| e.label() == Some("Skip the tests"))
    });
    ui.frame(cx, |w, _| assert!(w.find_by_label("Queued").visible()));
    peer.reply(open, ResponseBody::Queued { texts: Vec::new() });
    ui.wait(cx, "taken steer", |w, _| w.try_find("queued").is_none());
    ui.close(cx);
    peer.closed();
}

#[gpui_kit::test]
async fn scrolling_up_stops_following_the_answer(cx: &mut TestAppContext) {
    let (_dir, paths) = roots();
    let listening = Peer::listen(&paths);
    let ui = Ui::open(cx, &paths, None).await;
    let peer = ui.next(cx, &listening);
    let open = peer.open(&ui, cx);
    for position in 0..60 {
        peer.reply(
            open,
            ResponseBody::Item {
                position,
                item: Item::User(format!("Row {position}")),
            },
        );
    }
    ui.wait(cx, "following appended rows", |w, _| {
        w.try_find("item-59").is_some_and(|e| e.visible())
    });
    for (scale, mode) in [(1., ThemeMode::Light), (2., ThemeMode::Dark)] {
        cx.simulate_window_resize(ui.handle, size(px(720.), px(440.)));
        cx.simulate_window_scale_factor_change(ui.handle, scale);
        cx.update(|cx| Theme::change(mode, None, cx));
        cx.update(|cx| Theme::update(cx, |theme| theme.font_size = px(18.)));
        ui.frame(cx, |w, _| {
            assert_eq!(
                w.find("title").bounds().left(),
                w.find("harness").bounds().left()
            );
            assert_eq!(
                w.find("send").bounds().right(),
                w.find("archive").bounds().right()
            );
            assert!(w.find("item-59").bounds().bottom() <= w.find("send").bounds().top());
        });
    }
    ui.frame(cx, |w, cx| {
        w.scroll("item-59", ScrollDelta::Pixels(point(px(0.), px(480.))), cx);
    });
    ui.wait(cx, "scrolled up", |w, _| {
        w.try_find("item-59").is_none_or(|e| !e.visible())
    });
    peer.reply(
        open,
        ResponseBody::Item {
            position: 60,
            item: Item::User("another row".into()),
        },
    );
    ui.wait(cx, "background append", |_, cx| {
        ui.view.read(cx).transcript.rows.len() == 61
    });
    ui.frame(cx, |w, cx| {
        assert!(w.try_find("item-60").is_none_or(|e| !e.visible()));
        assert!(
            ui.view
                .read(cx)
                .transcript
                .scroll
                .as_ref()
                .unwrap()
                .read(cx)
                .is_scrolled_up()
        );
    });
    ui.close(cx);
    peer.closed();
}

#[gpui_kit::test]
async fn start_inspect_interrupt_stop_and_archive(cx: &mut TestAppContext) {
    let (_root, paths) = roots();
    let _daemon = scripted(&bin_dir().join("urd"), &paths, &[]);
    let dir = paths.state().join("a checkout");
    fs::create_dir(&dir).unwrap();
    let ui = Ui::open(cx, &paths, None).await;
    ui.wait(cx, "list", |_, cx| ui.view.read(cx).online());
    ui.press(cx, "cmd-n");
    cx.simulate_path_prompt_response(|opts| {
        assert!(opts.directories && !opts.files && !opts.multiple);
        None
    });
    ui.click(cx, "new");
    // The scripted agent follows Pi and Claude Code.
    ui.frame(cx, |w, cx| w.within("popup-menu").click(2usize, cx));
    assert!(cx.did_prompt_for_paths());
    cx.simulate_path_prompt_response(|_| Some(vec![dir.clone()]));
    ui.ready(cx, 1);
    ui.frame(cx, |w, cx| {
        assert_eq!(ui.view.read(cx).sessions.len(), 1);
        assert!(ui.view.read(cx).composer.focus_handle(cx).is_focused(w));
        assert_eq!(w.find("send").disabled(), Some(true));
        w.input("wait here", cx);
        w.press("enter", cx);
    });
    ui.wait(cx, "two tools and enabled Stop", |w, _| {
        w.find_all("disclosure").len() == 2 && w.find("stop").disabled() != Some(true)
    });
    ui.frame(cx, |w, cx| {
        assert_eq!(w.find("title").label(), Some("wait here"));
        assert_eq!(w.find("send").disabled(), Some(true));
        assert!(w.try_find("tool-details").is_none());
        let button = w.within("item-1").find("disclosure");
        assert_eq!(button.expanded(), Some(false));
        assert_eq!(button.bounds().left(), w.find("title").bounds().left());
        assert_eq!(button.bounds().right(), w.find("archive").bounds().right());
        w.within("item-1").click("disclosure", cx);
        assert_eq!(w.within("item-1").find("disclosure").expanded(), Some(true));
        assert!(w.within("item-1").find("tool-details").visible());
        assert!(w.within("item-2").try_find("tool-details").is_none());
        assert!(w.find("interrupt").visible());
        assert_ne!(w.find("interrupt").disabled(), Some(true));
    });
    ui.press(cx, "escape");
    ui.ready(cx, 1);
    ui.wait(cx, "work outcome", |w, _| {
        w.try_find("outcome").is_some_and(|e| e.visible())
    });
    ui.frame(cx, |w, _| {
        assert!(w.find_by_label("Interrupted").visible());
        assert!(
            w.find_by_label("read · Outcome unknown  second.txt")
                .visible()
        );
    });
    ui.click(cx, "stop");
    ui.wait(cx, "stopped", |_, cx| {
        ui.view.read(cx).action_target().map(|s| &s.state)
            == Some(&SessionState::Stopped(Stop::User))
    });
    ui.frame(cx, |w, cx| {
        assert!(w.try_find("stop").is_none());
        assert_eq!(w.find("send").disabled(), Some(true));
        w.click("input-state", cx);
        w.input("wait more", cx);
        assert_ne!(w.find("send").disabled(), Some(true));
        w.click("send", cx);
    });
    ui.wait(cx, "resumed and working", |w, cx| {
        ui.view
            .read(cx)
            .transcript
            .rows
            .iter()
            .any(|r| r.item == Item::User("wait more".into()))
            && w.try_find("interrupt")
                .is_some_and(|e| e.disabled() != Some(true))
    });
    ui.click(cx, "interrupt");
    ui.ready(cx, 1);
    ui.click(cx, "archive");
    ui.wait(cx, "archived and stopped", |w, _| {
        w.try_find("unarchive")
            .is_some_and(|e| e.disabled() != Some(true))
    });
    ui.frame(cx, |w, _| {
        assert!(w.try_find("session-1").is_none());
        assert!(w.try_find("input-state").is_none());
    });
    ui.click(cx, "archived");
    ui.frame(cx, |w, _| {
        assert!(w.find("session-1").visible());
        assert_eq!(w.find("archived").checked(), Some(true));
    });
    ui.click(cx, "unarchive");
    ui.wait(cx, "unarchived", |w, _| w.try_find("input-state").is_some());
    ui.close(cx);
}
