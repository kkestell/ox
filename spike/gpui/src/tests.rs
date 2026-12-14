use std::time::{Duration, Instant};

use gpui_kit::{
    AppContext, Bounds, ClipboardItem, ElementInputHandler, TestAppContext, WindowBounds,
    WindowOptions, px, size,
    test::{TestAppContextExt, TestInput, TestQueryExt, TestWindowExt},
};

use crate::{
    Client,
    rpc::{Event, Reply, Rpc, Session, Snapshot, Update, Workspace},
    transcript::Transcript,
};

#[test]
fn stop_icon_loads_from_the_application_bundle() {
    use gpui_kit::{AssetSource, SvgRenderer};
    let assets = std::sync::Arc::new(crate::AppAssets);
    let path = crate::STOP_ICON.path();
    let bytes = assets.load(&path).unwrap().expect("missing Stop SVG");
    SvgRenderer::new(assets).parse_svg(&bytes).unwrap();
}

fn window_options() -> WindowOptions {
    WindowOptions {
        window_bounds: Some(WindowBounds::Windowed(Bounds::new(
            Default::default(),
            size(px(1100.), px(780.)),
        ))),
        ..Default::default()
    }
}

fn delta(text: &str) -> Update {
    Update::TextDelta {
        text: text.into(),
        message_id: Some("prompt".into()),
    }
}

#[gpui_kit::test]
async fn open_and_compose(cx: &mut TestAppContext) {
    cx.update(gpui_kit::init);
    let (rpc, requests) = Rpc::channel();
    let (events, incoming) = async_channel::unbounded();
    let (handle, view) = cx
        .update(|cx| {
            gpui_kit::open_window(window_options(), cx, move |window, cx| {
                cx.new(|cx| Client::new(rpc, incoming, window, cx))
            })
        })
        .await
        .unwrap();
    let post = |event| events.try_send(Ok(event)).unwrap();
    let list = requests.try_recv().unwrap();
    assert_eq!(list["method"], "workspace/list");
    post(Event::Reply(
        list["id"].as_u64().unwrap(),
        Reply::Workspaces(vec![Workspace {
            path: "/tmp/demo".into(),
            name: None,
            sessions: vec![Session {
                session_id: "a".into(),
                label: "Demo".into(),
                state: "idle".into(),
            }],
        }]),
    ));
    cx.run_until_parked();
    cx.update_window(handle, |_, window, cx| {
        window.render_frame(cx);
        window.click("sidebar-item", cx);
    })
    .unwrap();
    let get = requests.try_recv().unwrap();
    assert_eq!(get["method"], "session/get");
    post(Event::Update("a".into(), delta("**One")));
    post(Event::Reply(
        get["id"].as_u64().unwrap(),
        Reply::Session(Snapshot {
            state: "idle".into(),
            history: vec![delta("**One")],
        }),
    ));
    post(Event::Update("a".into(), delta(" reply**")));
    cx.run_until_parked();
    cx.update_window(handle, |_, window, cx| {
        window.render_frame(cx);
        assert!(window.find_by_label("**One reply**").visible());
        let field = view.read(cx).composer.clone();
        let bounds = window.find_by_label("Message").bounds();
        let mut ime = TestInput::new(ElementInputHandler::new(bounds, field.clone()), window);
        ime.compose_text(None, "に", Some(1..1), cx);
        assert_eq!(ime.marked_text_range(cx), Some(0..1));
        ime.commit_text("日本語", cx);
        assert_eq!(ime.marked_text_range(cx), None);
        drop(ime);
        assert_eq!(field.read(cx).value(), "日本語");
        window.press("secondary-z", cx);
        assert_eq!(field.read(cx).value(), "");
        cx.write_to_clipboard(ClipboardItem::new_string("one\ntwo".into()));
        window.press("secondary-v", cx);
        window.press("shift-enter", cx);
        window.input("三", cx);
        assert_eq!(field.read(cx).value(), "one\ntwo\n三");
    })
    .unwrap();
    cx.run_until_parked();
    assert!(requests.try_recv().is_err());
    cx.update_window(handle, |_, window, cx| window.press("enter", cx))
        .unwrap();
    cx.run_until_parked();
    let send = requests.try_recv().unwrap();
    assert_eq!(send["method"], "session/send");
    assert_eq!(send["params"]["session_id"], "a");
    assert_eq!(send["params"]["text"], "one\ntwo\n三");
    post(Event::Reply(
        send["id"].as_u64().unwrap(),
        Reply::Error("session is busy".into()),
    ));
    post(Event::Update("a".into(), Update::Parked));
    cx.wait_for(handle, Duration::from_secs(1), |window, _| {
        window
            .try_find("notification")
            .is_some_and(|note| note.visible())
    })
    .await;
    cx.update_window(handle, |_, window, _| {
        assert!(window.find_by_label("Demo, parked").visible());
        assert_eq!(
            window.find_by_label("Message").value(),
            Some("one\ntwo\n三")
        );
    })
    .unwrap();
}

#[gpui_kit::test]
async fn disclosures_in_a_local_snapshot(cx: &mut TestAppContext) {
    cx.update(gpui_kit::init);
    let snapshot: Snapshot = serde_json::from_value(serde_json::json!({"state":"idle", "history":[
        {"type":"reasoning_delta", "text":"First"},
        {"type":"reasoning_delta", "text":" thought"},
        {"type":"tool_use", "tool_name":"Shell", "tool_use_id":"a", "input":{"command":"cargo test"}},
        {"type":"tool_result", "tool_use_id":"a", "result":{"is_error":false, "text":"line\n".repeat(20_000)}}
    ]})).unwrap();
    let (handle, _) = cx
        .update(|cx| {
            gpui_kit::open_window(window_options(), cx, move |window, cx| {
                cx.new(|cx| crate::sample::Scene::Fixture(snapshot).show(window, cx))
            })
        })
        .await
        .unwrap();
    cx.update_window(handle, |_, window, cx| {
        window.render_frame(cx);
        assert_eq!(window.find_by_label("Reasoning").expanded(), Some(false));
        assert_eq!(window.find_by_label("Shell").expanded(), Some(false));
        assert!(window.try_find_by_label("Tool output").is_none());
        window.within("event-1").click("tool", cx);
        assert_eq!(window.find_by_label("Reasoning").expanded(), Some(true));
        window.within("event-3").click("tool", cx);
        assert!(window.find_by_label("Tool output").visible());
        assert!(window.find_by_label("Shell").visible());
        window.within("event-3").click("tool", cx);
        assert!(window.try_find_by_label("Tool output").is_none());
    })
    .unwrap();
}

#[gpui_kit::test]
async fn follows_markdown_at_the_tail_of_a_long_history(cx: &mut TestAppContext) {
    cx.update(gpui_kit::init);
    let updates = (0..2500)
        .flat_map(|n| {
            [
                Update::Prompt {
                    text: format!("Question {n}"),
                    from: None,
                },
                delta("**Answer** with `code` and a short explanation."),
            ]
        })
        .collect();
    let start = Instant::now();
    let (handle, transcript) = cx
        .update(|cx| {
            gpui_kit::open_window(window_options(), cx, move |_, cx| {
                cx.new(|cx| Transcript::new(updates, cx))
            })
        })
        .await
        .unwrap();
    cx.update_window(handle, |_, window, cx| {
        window.render_frame(cx);
        assert!(window.find_by_label("Question 2499").visible());
        eprintln!("5,000 updates through first frame: {:?}", start.elapsed());
        let mut samples = vec![];
        let mut expected = String::new();
        for fragment in ["- **Item", "**: `code`", " and text", "\n"]
            .into_iter()
            .cycle()
            .take(120)
        {
            let start = Instant::now();
            transcript.update(cx, |t, cx| {
                t.apply(
                    Update::TextDelta {
                        text: fragment.into(),
                        message_id: Some("live".into()),
                    },
                    cx,
                )
            });
            window.render_frame(cx);
            samples.push(start.elapsed());
            expected.push_str(fragment);
            assert!(window.find_by_label(&expected).visible());
        }
        samples.sort();
        eprintln!(
            "120 update + headless frame samples: median {:?}, p95 {:?}, max {:?}",
            samples[59], samples[113], samples[119]
        );
    })
    .unwrap();
}
